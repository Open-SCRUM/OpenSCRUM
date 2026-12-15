import type { EmailTemplates } from './index.ts';

/**
 * The emails in German, addressing people formally ("Sie"). A first draft that
 * a native speaker has yet to review.
 */
export const de: EmailTemplates = {
  confirmAddress: (name) => ({
    subject: 'Bestätigen Sie Ihre E-Mail-Adresse für OpenSCRUM',
    greeting: `Hallo ${name},`,
    lines: [
      'Bestätigen Sie, dass dies Ihre E-Mail-Adresse ist, um die Einrichtung Ihres OpenSCRUM-Kontos abzuschließen.',
    ],
    linkLabel: 'E-Mail-Adresse bestätigen',
    footer:
      'Der Link ist eine Stunde lang gültig. Wenn Sie kein OpenSCRUM-Konto erstellt haben, ignorieren Sie diese E-Mail.',
  }),

  resetPassword: (name) => ({
    subject: 'Setzen Sie Ihr OpenSCRUM-Passwort zurück',
    greeting: `Hallo ${name},`,
    lines: ['Jemand hat darum gebeten, das Passwort für Ihr OpenSCRUM-Konto zurückzusetzen.'],
    linkLabel: 'Neues Passwort festlegen',
    footer:
      'Der Link ist eine Stunde lang gültig. Wenn Sie das nicht angefordert haben, ignorieren Sie diese E-Mail; Ihr Passwort bleibt unverändert.',
  }),

  invitation: ({ inviter, organisation }) => ({
    subject: `Einladung zu ${organisation} auf OpenSCRUM`,
    greeting: 'Hallo,',
    lines: [
      `${inviter} hat Sie eingeladen, ${organisation} auf OpenSCRUM beizutreten, wo das Team seine Planungsrunden durchführt.`,
    ],
    linkLabel: 'Einladung annehmen',
    footer:
      'Die Einladung läuft nach 48 Stunden ab. Wenn Sie sie nicht erwartet haben, ignorieren Sie diese E-Mail.',
  }),

  reminder: ({ person, meeting, kind, hours, endsAt, progress }) => {
    const heading = {
      planning: 'Die asynchrone Planning-Poker-Runde',
      retrospective: 'Die asynchrone Retrospektive',
      health_check: 'Der asynchrone Health-Check',
      refinement: 'Die asynchrone Refinement-Vorbereitung',
    }[kind];
    const endTime = new Intl.DateTimeFormat('de', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(endsAt);
    const progressLine =
      progress.kind === 'voted'
        ? `Sie haben bei ${progress.done} von ${progress.total} ${progress.total === 1 ? 'Story' : 'Stories'} abgestimmt.`
        : progress.kind === 'written'
          ? progress.done === 0
            ? 'Sie haben noch keine Karten geschrieben.'
            : `Sie haben ${progress.done} ${progress.done === 1 ? 'Karte' : 'Karten'} geschrieben. Wählen Sie „Ich bin fertig“, wenn Sie nichts mehr hinzufügen möchten.`
          : progress.kind === 'rated'
            ? progress.done === 0
              ? 'Sie haben noch keine Bereiche bewertet.'
              : `Sie haben ${progress.done} von ${progress.total} ${progress.total === 1 ? 'Bereich' : 'Bereichen'} bewertet.`
            : progress.done === 0
              ? 'Sie haben noch keine Stories geprüft.'
              : `Sie haben ${progress.done} von ${progress.total} ${progress.total === 1 ? 'Story' : 'Stories'} geprüft.`;
    return {
      subject: `${meeting} endet in etwa ${hours} Stunden`,
      greeting: `Hallo ${person},`,
      lines: [`${heading} „${meeting}“ endet am ${endTime} UTC.`, progressLine],
      linkLabel: 'Öffnen',
      footer: 'Sie erhalten diese E-Mail nur einmal und nur, wenn Sie noch nicht fertig sind.',
    };
  },

  actionsDue: ({ person, team, items }) => ({
    subject:
      items.length === 1
        ? `Heute fällig: ${items[0]!.title}`
        : `${items.length} Ihrer Aktionspunkte sind heute fällig`,
    greeting: `Hallo ${person},`,
    lines: [
      team
        ? `${items.length === 1 ? 'Dieser Aktionspunkt' : 'Diese Aktionspunkte'} von ${team} ${items.length === 1 ? 'gehört' : 'gehören'} Ihnen und ${items.length === 1 ? 'ist' : 'sind'} heute fällig:`
        : `${items.length === 1 ? 'Dieser Aktionspunkt gehört' : 'Diese Aktionspunkte gehören'} Ihnen und ${items.length === 1 ? 'ist' : 'sind'} heute fällig:`,
      ...items.map((item) => `• ${item.title} (aus „${item.meeting}“)`),
    ],
    linkLabel: 'Aktionsliste öffnen',
    footer:
      'Sie erhalten diese E-Mail einmal für jeden Tag, an dem ein Aktionspunkt fällig ist. Sie können sie in der Aktionsliste abschalten.',
  }),

  errorAlert: ({ site, total, server, browser, windowMinutes, topErrors }) => {
    const period = windowMinutes === 1 ? 'in der letzten Minute' : `in den letzten ${windowMinutes} Minuten`;
    return {
      subject: `OpenSCRUM auf ${site}: ${total} Fehler ${period}`,
      greeting: 'Hallo,',
      lines: [
        `OpenSCRUM auf ${site} hat ${period} ${total} Fehler erfasst: ${server} auf dem Server und ${browser} in Browsern.`,
        'Am häufigsten:',
        ...topErrors.map(
          ({ source, message, count }) => `${count} × ${source === 'server' ? 'Server' : 'Browser'}: ${message}`,
        ),
      ],
      linkLabel: 'Betreiber-Dashboard öffnen',
      footer: 'Sie erhalten diese E-Mail als Administrator dieser Instanz. Eine Stunde lang folgt keine weitere Warnung.',
    };
  },

  test: {
    subject: 'OpenSCRUM-Test-E-Mail',
    text: 'Dies ist eine Test-E-Mail von OpenSCRUM. Wenn Sie sie lesen können, ist der E-Mail-Versand eingerichtet.',
  },
};
