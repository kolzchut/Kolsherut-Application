import {sendEmail} from "../services/email/emailService";
import vars from "../vars";
import logger from "../services/logger/logger";
import {buildDigestHtml, buildDigestSubject, buildDigestText, DigestErrorType, israelHour, routeOf} from "./digestEmail";

const DIGEST_HOURS = vars.email.EMAIL_DIGEST_HOURS;
const MAX_ERROR_TYPE_LENGTH = 200;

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

const sendDigest = async () => {
    if (isSending) return;
    if (!notifications.length && !errorTypes.size) {
        resetWindow();
        return;
    }
    isSending = true;
    const data = {
        environment: vars.serverSetups.environment,
        windowStart,
        windowEnd: Date.now(),
        errors: [...errorTypes.values()].sort((a, b) => b.count - a.count),
        errorsByHour: [...errorsByHour],
        ssrDurationsMs,
        ssrFailures,
        notifications,
    };

    try {
        await sendEmail({
            subject: buildDigestSubject(data),
            body: buildDigestText(data),
            html: buildDigestHtml(data),
        });
        resetWindow();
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
