import {sendEmail} from "../services/email/emailService";
import vars from "../vars";
import logger from "../services/logger/logger";

const DIGEST_HOURS = vars.email.EMAIL_DIGEST_HOURS;
const MAX_ERROR_TYPE_LENGTH = 200;

// Everything below is mailed together once per digest window, then cleared.
// It lives in memory, so a pod restart drops the counts collected so far.
const notifications: Array<string> = [];
// Route errors counted by "<name>: <message>", with the first URL that hit each one
const errorCounts = new Map<string, { count: number, exampleUrl: string }>();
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
 * Errors with the same name and message are grouped into one line.
 */
const addErrorToDigest = (err: unknown, url?: string) => {
    const errorType = String(err).slice(0, MAX_ERROR_TYPE_LENGTH);
    const entry = errorCounts.get(errorType);
    if (entry) entry.count++;
    else errorCounts.set(errorType, {count: 1, exampleUrl: url || ''});
}

const buildDigestBody = (errors: Array<[string, { count: number, exampleUrl: string }]>) => {
    const sections: Array<string> = [];
    if (errors.length) {
        const lines = errors.map(([errorType, {count, exampleUrl}]) =>
            `${count} x ${errorType}\n    first URL: ${exampleUrl}`);
        sections.push(`Errors in the last ${DIGEST_HOURS} hours, by type:\n${lines.join("\n")}`);
    }
    if (notifications.length) {
        const lines = notifications.map((item, index) => `${index + 1}. ${item}`);
        sections.push(`Notifications:\n${lines.join("\n")}`);
    }
    return sections.join("\n\n");
}

const sendDigest = async () => {
    if (isSending || (!notifications.length && !errorCounts.size)) return;
    isSending = true;
    const errors = [...errorCounts.entries()].sort((a, b) => b[1].count - a[1].count);
    const errorTotal = errors.reduce((sum, [, {count}]) => sum + count, 0);
    const notificationTotal = notifications.length;

    try {
        await sendEmail({
            subject: `Kolsherut ${vars.serverSetups.environment} - Digest: ${errorTotal} error${errorTotal === 1 ? '' : 's'}, ${notificationTotal} notification${notificationTotal === 1 ? '' : 's'}`,
            body: buildDigestBody(errors)
        });
        errorCounts.clear();
        notifications.length = 0;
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

export {sendEmailWhenNoResults, addErrorToDigest}
