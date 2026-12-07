import nodemailer, { Transporter } from 'nodemailer';
import logger from "../logger/logger";
import vars from "../../vars";

let transporter: Transporter | null = null;

export function initEmailService() {
    if(!vars.email.EMAIL_NOTIFIER_SENDER_EMAIL || !vars.email.EMAIL_NOTIFIER_PASSWORD || !vars.email.EMAIL_NOTIFIER_RECIPIENT_LIST.length) {
        logger.log({ service: "Email Service", message: 'Email service not initialized due to missing configuration.' });
        return;
    }
    if (!transporter) {
        transporter = nodemailer.createTransport({
            host: vars.email.SMTP_SERVER,
            port: vars.email.SMTP_PORT,
            secure: false,
            auth: {
                user: vars.email.EMAIL_NOTIFIER_SENDER_EMAIL,
                pass: vars.email.EMAIL_NOTIFIER_PASSWORD,
            },
        });
        logger.log({ service: "Email Service", message: 'Email service initialized.' });
    }
}

/**
 * Sends an email to the notifier list. Never throws: resolves to false when the
 * SMTP send failed, so callers can keep what they meant to report. Without email
 * configuration nothing is sent and it resolves to true.
 */
export async function sendEmail({subject, body, html, additionalRecipientList}:{
    subject: string,
    body: string,
    // Optional HTML version; mail clients that can't show HTML fall back to body
    html?: string,
    additionalRecipientList?: string[]}
): Promise<boolean> {
    try {
        if (!transporter) return true;

        const recipients = additionalRecipientList
            ? [...additionalRecipientList, vars.email.EMAIL_NOTIFIER_SENDER_EMAIL]
            : vars.email.EMAIL_NOTIFIER_RECIPIENT_LIST.concat(vars.email.EMAIL_NOTIFIER_SENDER_EMAIL || "");

        await transporter.sendMail({
            from: vars.email.EMAIL_NOTIFIER_SENDER_EMAIL,
            to: recipients.join(', '),
            subject,
            text: body,
            html,
        });
        logger.log({service:"Email Service", message:`Email sent`,payload: subject});
        return true;
    } catch (err) {
        logger.error({service:"Email Service", message:`Failed to send email` ,payload: `origin error: ${body} current error: ${err}`});
        return false;
    }
}
