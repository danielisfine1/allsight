// Outgoing email (invitations; later alerts and reports). Pluggable: SMTP
// through nodemailer when SMTP_URL is set in .env, otherwise none, and the
// UI shows the invitation link to copy instead. Sending is a provider call,
// so it runs in the worker (the mail.invite job), never in a request and
// never inside a database transaction. Tests swap in their own mailer with
// setMailer().

import { createTransport } from "nodemailer";
import { log } from "./log.ts";

export type Mail = { to: string; subject: string; text: string; html?: string };

export type Mailer = {
  /** false: nothing is sent, and the UI offers the link to copy. */
  configured: boolean;
  send(mail: Mail): Promise<void>;
};

let override: Mailer | undefined;
let smtp: { url: string; mailer: Mailer } | undefined;

/** Tests: a mailer that records what it would send; undefined goes back to .env's. */
export function setMailer(mailer: Mailer | undefined) {
  override = mailer;
}

const none: Mailer = {
  configured: false,
  async send() {
    throw new Error("No mailer is configured: set SMTP_URL in .env.");
  },
};

/** The mailer .env configures: SMTP_URL (smtp:// or smtps://, user and password in the URL) and SMTP_FROM. */
export function mailer(): Mailer {
  if (override) return override;
  const url = process.env.SMTP_URL;
  if (!url) return none;
  if (smtp?.url !== url) {
    const transport = createTransport(url);
    const from = process.env.SMTP_FROM || "AllSight <no-reply@allsight.io>";
    smtp = {
      url,
      mailer: {
        configured: true,
        async send(mail) {
          const info = await transport.sendMail({ from, ...mail });
          // The message id only: never the address or the body.
          log.info(`mail sent: ${info.messageId}`);
        },
      },
    };
  }
  return smtp.mailer;
}
