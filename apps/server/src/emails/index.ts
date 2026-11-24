import { DEFAULT_LOCALE, LOCALES, type Locale } from '@openscrum/shared';
import { de } from './de.ts';
import { enGB } from './en-GB.ts';

// The words of every email OpenSCRUM sends, one file per language. A language
// that is missing a template does not compile, so none can be left in English
// by mistake. To add a language, see docs/contributing-translations.md.

/** What an email with one link says, apart from the link itself. */
export type LinkEmailText = {
  subject: string;
  greeting: string;
  lines: string[];
  linkLabel: string;
  footer: string;
};

/** How far someone has got in an async meeting, which the reminder tells them. */
export type ReminderProgress =
  | { kind: 'voted'; done: number; total: number }
  | { kind: 'written'; done: number };

export type EmailTemplates = {
  confirmAddress: (name: string) => LinkEmailText;
  resetPassword: (name: string) => LinkEmailText;
  invitation: (invitation: { inviter: string; organisation: string }) => LinkEmailText;
  reminder: (reminder: {
    person: string;
    meeting: string;
    kind: 'planning' | 'retrospective';
    hours: number;
    endsAt: Date;
    progress: ReminderProgress;
  }) => LinkEmailText;
  /** The test email from the instance settings, which has no link. */
  test: { subject: string; text: string };
};

const templates: Record<Locale, EmailTemplates> = { 'en-GB': enGB, de };

/** The language to write to someone in, given the one saved on their account, if any. */
export const emailLocale = (saved: string | null | undefined): Locale =>
  LOCALES.find((locale) => locale === saved) ?? DEFAULT_LOCALE;

/** The email templates for a person's saved language, in British English if they have none we know. */
export const emailTemplates = (saved: string | null | undefined): EmailTemplates =>
  templates[emailLocale(saved)];
