import { sql } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import { Resend } from 'resend';
import { db } from './db/client.ts';
import { users } from './db/schema.ts';
import { emailTemplates } from './emails/index.ts';
import { instanceSetting } from './instance-settings.ts';

export type Email = { to: string; subject: string; text: string; html: string };

/** Delivers an email, or throws if the provider refuses it. */
export type SendEmail = (email: Email) => Promise<void>;

/**
 * Sends through Resend or an SMTP server, whichever the instance's settings
 * have (see `instance-settings.ts`), or returns undefined when neither is: a
 * self-hosted install works without email. It reads the settings as they are
 * now, so call it again after they change.
 */
export function createSendEmail(): SendEmail | undefined {
  const from = instanceSetting('EMAIL_FROM');
  const resendApiKey = instanceSetting('RESEND_API_KEY');
  const smtpUrl = instanceSetting('SMTP_URL');
  if (!from) return undefined;

  if (resendApiKey) {
    const resend = new Resend(resendApiKey);
    return async (email) => {
      const { error } = await resend.emails.send({ from, ...email });
      if (error) throw new Error(`Resend did not send the email: ${error.message}`);
    };
  }

  if (smtpUrl) {
    const transport = nodemailer.createTransport(smtpUrl);
    return async (email) => {
      await transport.sendMail({ from, ...email });
    };
  }

  return undefined;
}

/** What went wrong with sending an email, in plain words, for whoever is setting email up. */
export function describeEmailFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown }).code;
  switch (code) {
    case 'EAUTH':
      return `The mail server did not accept the username or password: ${message}`;
    case 'ECONNREFUSED':
      return `The mail server refused the connection. Check its address and port: ${message}`;
    case 'ENOTFOUND':
    case 'EDNS':
      return `The mail server's address could not be found: ${message}`;
    case 'ETIMEDOUT':
    case 'ESOCKET':
    case 'ECONNECTION':
      return `Could not connect to the mail server. Check its address and port: ${message}`;
    case 'EENVELOPE':
      return `The mail server did not accept the sender or the recipient: ${message}`;
  }
  return message;
}

/**
 * The language saved on the account with this address, or undefined if there
 * is no such account or it has not chosen one. Emails to someone without an
 * account are written in the language of whoever is writing to them instead.
 */
export async function savedLocaleOf(address: string) {
  const [user] = await db
    .select({ locale: users.locale })
    .from(users)
    .where(sql`lower(${users.email}) = ${address.toLowerCase()}`);
  return user?.locale ?? undefined;
}

/** Sends a short email to `to` with the settings as they are now, to show that they work. */
export async function sendTestEmail(to: string) {
  const sendEmail = createSendEmail();
  if (!sendEmail) throw new Error('Email is not set up yet. Save a sender and a provider first.');
  const { subject, text } = emailTemplates(await savedLocaleOf(to)).test;
  await sendEmail({
    to,
    subject,
    text,
    html: `<p style="font-family:system-ui,sans-serif">${text}</p>`,
  });
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** A short email whose purpose is one link, in plain text and HTML. */
export function linkEmail({
  to,
  subject,
  greeting,
  lines,
  linkLabel,
  url,
  footer,
}: {
  to: string;
  subject: string;
  greeting: string;
  lines: string[];
  linkLabel: string;
  url: string;
  footer: string;
}): Email {
  const text = [greeting, '', ...lines, '', `${linkLabel}: ${url}`, '', footer].join('\n');
  const paragraph = (content: string) => `<p style="margin:0 0 16px">${content}</p>`;
  const html = [
    '<div style="font-family:system-ui,-apple-system,sans-serif;font-size:15px;line-height:1.55;color:#14161d;max-width:480px;border-top:3px solid #6366f1;padding-top:20px">',
    '<p style="margin:0 0 20px;font-size:15px;font-weight:600;letter-spacing:-0.02em;color:#14161d">OpenSCRUM</p>',
    paragraph(escapeHtml(greeting)),
    ...lines.map((line) => paragraph(escapeHtml(line))),
    paragraph(
      `<a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600">${escapeHtml(linkLabel)}</a>`,
    ),
    `<p style="margin:0;font-size:13px;color:#666b7a">${escapeHtml(footer)}</p>`,
    '</div>',
  ].join('');
  return { to, subject, text, html };
}
