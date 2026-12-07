import {sendEmail} from "../services/email/emailService";
import vars from "../vars";
import logger from "../services/logger/logger";
import {buildDigestHtml, buildDigestSubject, buildDigestText, DigestErrorType, israelHour, routeOf} from "./digestEmail";
import {collectCardsSummary, CardsSummary} from "./cardsSummary";

const DIGEST_HOURS = vars.email.EMAIL_DIGEST_HOURS;
const MAX_ERROR_TYPE_LENGTH = 200;
const BURST_THRESHOLD = vars.email.EMAIL_BURST_THRESHOLD;
const BURST_WINDOW_MS = vars.email.EMAIL_BURST_MINUTES * 60 * 1000;
// After a burst email the next one waits an hour, so an outage sends one email and not one per window
const BURST_COOLDOWN_MS = 60 * 60 * 1000;

// Everything below is mailed together once per digest window, then cleared.
// It lives in memory, so a pod restart drops the counts collected so far.
const notifications: Array<string> = [];
// Route errors grouped by "<name>: <message>"
const errorTypes = new Map<string, DigestErrorType>();
const errorsByHour: Array<number> = new Array(24).fill(0);
const ssrDurationsMs: Array<number> = [];
let ssrFailures = 0;
let windowStart = Date.now();
let isSending = false;
// Time and type of each route error in the last burst window, for the immediate alert
const recentErrors: Array<{at: number, errorType: string}> = [];
let lastBurstEmailAt = 0;

const sendEmailWhenNoResults = ({fixedSearchQuery, responseId, situationId, by}: {
    fixedSearchQuery: string,
    responseId?: string,
    situationId?: string,
    by?: string
}) => {
    return notifications.push(`No results for searchQuery: "${fixedSearchQuery}"\nresponseId: "${responseId || ''}"\nsituationId: "${situationId || ''}"\nby: "${by || ''}"`);
}

/**
 * Counts a route error for the next digest instead of emailing it right away.
 * Errors with the same name and message are grouped into one row.
 */
const addErrorToDigest = (err: unknown, url?: string) => {
    const now = Date.now();
    const errorType = String(err).slice(0, MAX_ERROR_TYPE_LENGTH);
    const entry = errorTypes.get(errorType) || {errorType, count: 0, firstAt: now, lastAt: now, paths: new Map<string, number>()};
    entry.count++;
    entry.lastAt = now;
    const route = routeOf(url);
    entry.paths.set(route, (entry.paths.get(route) || 0) + 1);
    errorTypes.set(errorType, entry);
    errorsByHour[israelHour(now)]++;
    trackBurst(now, errorType);
}

/**
 * Emails right away when EMAIL_BURST_THRESHOLD route errors arrive within
 * EMAIL_BURST_MINUTES, at most once an hour. On a normal day errors stay well
 * below the threshold, so this fires only when something is down.
 */
const trackBurst = (now: number, errorType: string) => {
    recentErrors.push({at: now, errorType});
    while (recentErrors.length && recentErrors[0].at < now - BURST_WINDOW_MS) recentErrors.shift();
    if (recentErrors.length < BURST_THRESHOLD || now - lastBurstEmailAt < BURST_COOLDOWN_MS) return;
    lastBurstEmailAt = now;

    const counts = new Map<string, number>();
    recentErrors.forEach(({errorType}) => counts.set(errorType, (counts.get(errorType) || 0) + 1));
    const lines = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([type, count]) => `${count} x ${type}`);
    const minutes = vars.email.EMAIL_BURST_MINUTES;
    sendEmail({
        subject: `Kolsherut ${vars.serverSetups.environment} - Error burst: ${recentErrors.length} errors in ${minutes} minutes`,
        body: `${recentErrors.length} unhandled route errors in the last ${minutes} minutes (alert threshold: ${BURST_THRESHOLD}).\n`
            + `No further burst email will be sent for an hour; the daily digest still counts every error.\n\n`
            + lines.join('\n'),
    }).catch(e => logger.error({service: "sendTimedEmails", message: "Failed to send error burst email", payload: e}));
}

/** Records how long one bot page (SSR) took, for the digest's SSR table. */
const recordSsrRender = (durationMs: number, succeeded: boolean) => {
    if (succeeded) ssrDurationsMs.push(durationMs);
    else ssrFailures++;
}

const resetWindow = () => {
    errorTypes.clear();
    errorsByHour.fill(0);
    ssrDurationsMs.length = 0;
    ssrFailures = 0;
    notifications.length = 0;
    windowStart = Date.now();
}

// Sent even with nothing to report, so a missing email means the mailer is broken, not a quiet day
const sendDigest = async () => {
    if (isSending) return;
    isSending = true;
    let cards: CardsSummary | null = null;
    try {
        cards = await collectCardsSummary();
    } catch (e) {
        logger.error({service: "sendTimedEmails", message: "Failed to count cards for the digest", payload: String(e)});
    }
    const data = {
        environment: vars.serverSetups.environment,
        windowStart,
        windowEnd: Date.now(),
        errors: [...errorTypes.values()].sort((a, b) => b.count - a.count),
        errorsByHour: [...errorsByHour],
        ssrDurationsMs,
        ssrFailures,
        notifications,
        cards,
    };

    try {
        const sent = await sendEmail({
            subject: buildDigestSubject(data),
            body: buildDigestText(data),
            html: buildDigestHtml(data),
        });
        // On a failed send keep the counts, so the next digest still reports them
        if (sent) resetWindow();
    } catch (e) {
        logger.error({service: "sendTimedEmails", message: "Failed to send digest email", payload: e});
    } finally {
        isSending = false;
    }
}

setInterval(() => {
    sendDigest().catch(e =>
        logger.error({service: "sendTimedEmails", message: "Digest email failed", payload: e})
    );
}, DIGEST_HOURS * 60 * 60 * 1000);

export {sendEmailWhenNoResults, addErrorToDigest, recordSsrRender}
