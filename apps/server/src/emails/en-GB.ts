import type { EmailTemplates } from './index.ts';

/** The emails in British English, the language the others are translated from. */
export const enGB: EmailTemplates = {
  confirmAddress: (name) => ({
    subject: 'Confirm your email address for OpenSCRUM',
    greeting: `Hello ${name},`,
    lines: ['Confirm this is your email address to finish setting up your OpenSCRUM account.'],
    linkLabel: 'Confirm email address',
    footer: 'The link works for one hour. If you did not create an OpenSCRUM account, ignore this email.',
  }),

  resetPassword: (name) => ({
    subject: 'Reset your OpenSCRUM password',
    greeting: `Hello ${name},`,
    lines: ['Someone asked to reset the password for your OpenSCRUM account.'],
    linkLabel: 'Choose a new password',
    footer:
      'The link works for one hour. If you did not ask for this, ignore this email and your password stays the same.',
  }),

  invitation: ({ inviter, organisation }) => ({
    subject: `Join ${organisation} on OpenSCRUM`,
    greeting: 'Hello,',
    lines: [
      `${inviter} has invited you to join ${organisation} on OpenSCRUM, where the team runs its planning sessions.`,
    ],
    linkLabel: 'Accept the invitation',
    footer: 'The invitation expires after 48 hours. If you were not expecting it, ignore this email.',
  }),

  reminder: ({ person, meeting, kind, hours, endsAt, progress }) => {
    const what = kind === 'planning' ? 'planning poker session' : 'retrospective';
    const endTime = new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(endsAt);
    return {
      subject: `${meeting} ends in about ${hours} hours`,
      greeting: `Hi ${person},`,
      lines: [
        `The async ${what} “${meeting}” ends at ${endTime} UTC.`,
        progress.kind === 'voted'
          ? `You have voted on ${progress.done} of ${progress.total} ${progress.total === 1 ? 'story' : 'stories'}.`
          : progress.done === 0
            ? 'You have not written any cards yet.'
            : `You have written ${progress.done} ${progress.done === 1 ? 'card' : 'cards'}. Choose “I’ve finished” when you have no more to add.`,
      ],
      linkLabel: 'Open it',
      footer: 'You are sent this once, and only if you have not finished.',
    };
  },

  actionsDue: ({ person, team, items }) => ({
    subject:
      items.length === 1 ? `Due today: ${items[0]!.title}` : `${items.length} of your action items are due today`,
    greeting: `Hi ${person},`,
    lines: [
      team
        ? `${items.length === 1 ? 'This action item' : 'These action items'} of ${team} ${items.length === 1 ? 'is' : 'are'} yours and due today:`
        : `${items.length === 1 ? 'This action item is' : 'These action items are'} yours and due today:`,
      ...items.map((item) => `• ${item.title} (from “${item.meeting}”)`),
    ],
    linkLabel: 'Open the action list',
    footer: 'You are sent this once for each day an item is due. You can turn it off on the action list.',
  }),

  errorAlert: ({ site, total, server, browser, windowMinutes, topErrors }) => {
    const errors = `${total} ${total === 1 ? 'error' : 'errors'}`;
    const period = windowMinutes === 1 ? 'in the last minute' : `in the last ${windowMinutes} minutes`;
    return {
      subject: `OpenSCRUM at ${site}: ${errors} ${period}`,
      greeting: 'Hello,',
      lines: [
        `OpenSCRUM at ${site} recorded ${errors} ${period}: ${server} on the server and ${browser} in browsers.`,
        'The most frequent:',
        ...topErrors.map(
          ({ source, message, count }) => `${count} × ${source === 'server' ? 'Server' : 'Browser'}: ${message}`,
        ),
      ],
      linkLabel: 'Open the operator dashboard',
      footer: 'You are sent this as an administrator of this instance. No other alert follows for an hour.',
    };
  },

  test: {
    subject: 'OpenSCRUM test email',
    text: 'This is a test email from OpenSCRUM. If you can read it, email is set up.',
  },
};
