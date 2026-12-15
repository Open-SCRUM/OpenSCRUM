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
  | { kind: 'written'; done: number }
  | { kind: 'rated'; done: number; total: number }
  | { kind: 'checked'; done: number; total: number };

export type EmailTemplates = {
  confirmAddress: (name: string) => LinkEmailText;
  resetPassword: (name: string) => LinkEmailText;
  invitation: (invitation: { inviter: string; organisation: string }) => LinkEmailText;
  reminder: (reminder: {
    person: string;
    meeting: string;
    kind: 'planning' | 'retrospective' | 'health_check' | 'refinement';
    hours: number;
    endsAt: Date;
    progress: ReminderProgress;
  }) => LinkEmailText;
  /** Tells someone, on the day, which of their action items are due, with a link to their team's list. */
  actionsDue: (due: {
    person: string;
    /** The team's name; null for the organisation-wide list. */
    team: string | null;
    items: { title: string; meeting: string }[];
  }) => LinkEmailText;
  /** Tells an instance administrator that errors are spiking, with a link to the operator dashboard. */
  errorAlert: (alert: {
    /** The instance's host name, for an operator who runs more than one. */
    site: string;
    total: number;
    server: number;
    browser: number;
    windowMinutes: number;
    topErrors: { source: 'server' | 'browser'; message: string; count: number }[];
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
