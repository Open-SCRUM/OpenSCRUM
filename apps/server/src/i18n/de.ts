import type { SummaryTemplates } from './index.ts';

const plural = (count: number, one: string, other: string) => `${count} ${count === 1 ? one : other}`;

const decimal = new Intl.NumberFormat('de', { maximumFractionDigits: 1, useGrouping: false });

/**
 * The summaries and exports in German. The built-in names are the ones the web
 * app shows (apps/web/src/locales/de). A first draft that a native speaker has
 * yet to review.
 */
export const de: SummaryTemplates = {
  intlLocale: 'de',
  number: (value) => decimal.format(value),

  builtIn: {
    retroColumns: {
      'went-well': 'Lief gut',
      'to-improve': 'Zu verbessern',
      ideas: 'Ideen',
      start: 'Starten',
      stop: 'Stoppen',
      continue: 'Weitermachen',
      mad: 'Wütend',
      sad: 'Traurig',
      glad: 'Froh',
      liked: 'Gefallen',
      learned: 'Gelernt',
      lacked: 'Gefehlt',
      'longed-for': 'Gewünscht',
      wind: 'Wind',
      anchors: 'Anker',
      rocks: 'Felsen',
      island: 'Insel',
    },
    healthAreas: {
      deliveringValue: 'Wert liefern',
      easyToRelease: 'Einfach zu veröffentlichen',
      fun: 'Spaß',
      codebase: 'Zustand der Codebasis',
      learning: 'Lernen',
      mission: 'Mission',
      pawnsOrPlayers: 'Spielfiguren oder Spieler',
      speed: 'Geschwindigkeit',
      suitableProcess: 'Passender Prozess',
      support: 'Unterstützung',
      teamwork: 'Teamarbeit',
    },
    standupQuestions: ['Gestern', 'Heute', 'Blocker'],
  },

  planning: {
    title: (name) => `${name} – Schätzungen`,
    noEstimate: 'keine Schätzung',
    everyone: (vote) => `alle ${vote}`,
    votes: (lowest, highest) => `Stimmen ${lowest}–${highest}`,
    rounds: (count) => plural(count, 'Runde', 'Runden'),
    estimated: (estimated, stories) => `${estimated} von ${plural(stories, 'Story', 'Stories')} geschätzt`,
    total: (total) => `Summe: ${total}`,
    stillOpen: (titles) => `Noch ohne Schätzung: ${titles}`,
    csvHeader: ['Titel', 'Tracker', 'Schlüssel', 'URL', 'Schätzung', 'Runden', 'Stimmen'],
  },

  refinement: {
    title: (name) => `${name} – Refinement`,
    outcomes: { ready: 'Bereit', 'needs-work': 'Überarbeitung nötig', split: 'Aufgeteilt' },
    notDecided: 'Nicht entschieden',
    splitInto: (titles) => `Aufgeteilt in: ${titles}`,
    notes: (notes) => `Notizen: ${notes}`,
    criteria: 'Akzeptanzkriterien:',
    decided: ({ decided, stories, ready, needsWork, split }) =>
      `${decided} von ${plural(stories, 'Story', 'Stories')} entschieden: ` +
      `${ready} bereit, ${needsWork} mit Überarbeitungsbedarf, ${split} aufgeteilt`,
    csvHeader: [
      'Titel',
      'Tracker',
      'Schlüssel',
      'URL',
      'Ergebnis',
      'Aufgeteilt in',
      'Notizen',
      'Akzeptanzkriterien',
    ],
  },

  retrospective: {
    title: (name) => (/retrospe[ck]tive\s*$/i.test(name) ? name : `${name} – Retrospektive`),
    group: (number) => `Gruppe ${number}`,
    votes: (count) => plural(count, 'Stimme', 'Stimmen'),
    open: 'offen',
    done: 'erledigt',
    sentTo: (status, tracker, key) => `${status}, an ${tracker} gesendet als ${key}`,
    noCards: '(keine Karten)',
    noCardsMarkdown: '_Keine Karten._',
    actionItems: 'Aktionspunkte',
    none: '(keine)',
    noneMarkdown: '_Keine._',
  },

  healthCheck: {
    title: (name) => `${name} – Team-Health-Check`,
    ratings: { green: 'Grün', amber: 'Gelb', red: 'Rot' },
    trends: { better: 'wird besser', same: 'bleibt gleich', worse: 'wird schlechter' },
    resultLine: ({ green, amber, red }) => `${green} grün, ${amber} gelb, ${red} rot`,
    noVotes: 'Keine Stimmen',
    lastTime: (result) => `Letztes Mal: ${result}`,
    notes: (notes) => `Notizen: ${notes}`,
    actionItems: 'Aktionspunkte:',
    none: '(keine)',
    done: 'erledigt',
    notDone: 'nicht erledigt',
    tableHeader: ['Bereich', 'Ergebnis', 'Letztes Mal'],
    notesHeading: 'Notizen',
    actionItemsHeading: 'Aktionspunkte',
    noneMarkdown: '_Keine._',
  },

  standup: {
    title: (name, day) => `${name} – Stand-up, ${day}`,
    day: ({ weekday, day, month, year }) => `${weekday}, ${day}. ${month} ${year}`,
    noUpdate: 'Kein Update.',
    blockers: 'Blocker:',
    actionItems: 'Aktionspunkte:',
    none: '(keine)',
    done: 'erledigt',
    notDone: 'nicht erledigt',
  },

  chat: {
    meetingTypes: {
      planning: 'Planning Poker',
      retrospective: 'Retrospektive',
      refinement: 'Refinement',
      health_check: 'Health Check',
    },
    started: (type, name) => `${type} gestartet: ${name}`,
    join: 'Teilnehmen',
    closingSoon: (type, name) => `${type} endet bald: ${name}`,
    closesAt: (time) => `Es endet um ${time} UTC. Noch ist Zeit, mitzumachen.`,
    takePart: 'Mitmachen',
    revealed: (type, name) => `${type} beendet und aufgedeckt: ${name}`,
    archived: (type, name) => `${type} beendet: ${name}`,
    openMeeting: 'Ergebnis ansehen',
    retrospective: ({ cards, actionItems }) =>
      `${plural(cards, 'Karte', 'Karten')}, ${plural(actionItems, 'Aktionspunkt', 'Aktionspunkte')}`,
    healthCheck: ({ areas, people, actionItems }) =>
      `${plural(areas, 'Bereich', 'Bereiche')} bewertet von ${plural(people, 'Person', 'Personen')}, ` +
      plural(actionItems, 'Aktionspunkt', 'Aktionspunkte'),
    test: (team) =>
      `Dies ist eine Testnachricht von OpenSCRUM. Nachrichten zu den Meetings von ${team} erscheinen hier.`,
    openApp: 'OpenSCRUM öffnen',
  },
};
