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
      'keep-doing': 'Weitermachen',
      'less-of': 'Weniger davon',
      'more-of': 'Mehr davon',
      'stop-doing': 'Aufhören',
      'start-doing': 'Anfangen',
      keep: 'Beibehalten',
      add: 'Hinzufügen',
      less: 'Weniger',
      more: 'Mehr',
      drop: 'Weglassen',
      'daki-add': 'Hinzufügen',
      'daki-keep': 'Beibehalten',
      improve: 'Verbessern',
      'kpt-keep': 'Beibehalten',
      'kpt-problem': 'Problem',
      try: 'Ausprobieren',
      rose: 'Rose',
      thorn: 'Dorn',
      bud: 'Knospe',
      plus: 'Plus',
      delta: 'Delta',
      wishes: 'Wünsche',
      risks: 'Risiken',
      appreciations: 'Anerkennung',
      puzzles: 'Rätsel',
      what: 'Was?',
      'so-what': 'Na und?',
      'now-what': 'Was nun?',
      'hot-air': 'Heiße Luft',
      sandbags: 'Sandsäcke',
      'storm-clouds': 'Gewitterwolken',
      'sunny-skies': 'Sonnenschein',
      engines: 'Motoren',
      'speedboat-anchors': 'Anker',
      'finish-line': 'Ziellinie',
      straw: 'Strohhaus',
      sticks: 'Holzhaus',
      bricks: 'Steinhaus',
      'to-discuss': 'Zu besprechen',
      discussing: 'In Besprechung',
      discussed: 'Besprochen',
      problem: 'Problem',
      why: 'Warum?',
      'root-cause': 'Grundursache',
      countermeasures: 'Gegenmaßnahmen',
      highs: 'Höhen',
      lows: 'Tiefen',
      'turning-points': 'Wendepunkte',
      success: 'So sieht Erfolg aus',
      'got-us-there': 'Was uns dorthin gebracht hat',
      'in-the-way': 'Was uns im Weg stehen könnte',
      hopes: 'Hoffnungen',
      concerns: 'Sorgen',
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

  sprintReview: {
    title: (name) => (/sprint[- ]review\s*$/i.test(name) ? name : `${name} – Sprint-Review`),
    sprint: (name) => `Sprint: ${name}`,
    goalHeading: 'Sprint-Ziel',
    goalOutcome: { met: 'Erreicht', 'partially-met': 'Teilweise erreicht', missed: 'Verfehlt' },
    goalNotRecorded: 'Ergebnis nicht erfasst',
    demoedHeading: 'Demo-Agenda',
    noItems: '(keine Einträge)',
    noItemsMarkdown: '_Keine Demo-Einträge._',
    presenter: (name) => `Vorstellung: ${name}`,
    demoed: 'gezeigt',
    notDemoed: 'nicht gezeigt',
    reactions: {
      celebrate: 'Gefeiert',
      'thumbs-up': 'Gefällt mir',
      question: 'Frage',
      concern: 'Bedenken',
    },
    feedbackHeading: 'Feedback',
    promotedToAction: 'zu Aktionspunkten hinzugefügt',
    promotedToIssue: (tracker, key) => `in ${tracker} erstellt als ${key}`,
    actionItemsHeading: 'Aktionspunkte',
    open: 'offen',
    done: 'erledigt',
    sentTo: (status, tracker, key) => `${status}, an ${tracker} gesendet als ${key}`,
    none: '(keine)',
    noneMarkdown: '_Keine._',
  },

  sprint: {
    title: (name) => `${name} – Sprint-Zusammenfassung`,
    status: { planned: 'Geplant', active: 'Aktiv', completed: 'Abgeschlossen' },
    dates: (start, end) => `${start} bis ${end}`,
    tracker: (provider, name) => `${provider}: ${name}`,
    goalHeading: 'Sprint-Ziel',
    capacityHeading: 'Geplante Kapazität',
    capacitySummary: (personDays, workingDays, velocity) =>
      [
        `${personDays} verfügbare Personentage`,
        workingDays !== null ? plural(workingDays, 'Arbeitstag', 'Arbeitstage') : null,
        velocity !== null ? `Velocity ${velocity}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
    planningHeading: 'Geschätzte Stories',
    planningLine: (name, estimated, total, points) =>
      `${name}: ${estimated} von ${plural(total, 'Story', 'Stories')} geschätzt${points ? ` (${points} Pkt.)` : ''}`,
    confidenceHeading: 'Zuversichts-Abstimmung',
    confidenceLine: (name, average, votes, concerns, revealed) => {
      if (!revealed) return `${name}: noch nicht aufgedeckt`;
      if (average === null) return `${name}: keine Stimmen`;
      const parts = [`Durchschnitt ${average}/5`, plural(votes, 'Stimme', 'Stimmen')];
      if (concerns > 0) parts.push(`${concerns} Bedenken`);
      return `${name}: ${parts.join(' · ')}`;
    },
    reviewHeading: 'Sprint-Review',
    reviewLine: (name, demoed, total, outcome) =>
      `${name}: ${demoed} von ${plural(total, 'Eintrag', 'Einträgen')} gezeigt${outcome ? ` · ${outcome}` : ''}`,
    retroHeading: 'Retrospektive-Highlights',
    retroLine: (name, cards) => `${name}: ${plural(cards, 'Karte', 'Karten')}`,
    retroHighlight: (text, votes) => `${text} (${plural(votes, 'Stimme', 'Stimmen')})`,
    healthHeading: 'Health Checks',
    healthLine: (name, areas) => `${name}: ${plural(areas, 'Bereich', 'Bereiche')}`,
    standupHeading: 'Daily Stand-ups',
    standupLine: (name, openBlockers) =>
      openBlockers > 0 ? `${name}: ${plural(openBlockers, 'offener Blocker', 'offene Blocker')}` : name,
    actionsHeading: 'Aktionspunkte',
    actionMeta: (status, owner, due, meeting) =>
      [status, owner, due ? `fällig ${due}` : null, meeting].filter(Boolean).join(' · '),
    open: 'offen',
    done: 'erledigt',
    dropped: 'verworfen',
    none: '(keine)',
    noneMarkdown: '_Keine._',
  },

  confidenceVote: {
    title: (name) => `${name} – Zuversichts-Abstimmung`,
    sectionHeading: 'Zuversichts-Abstimmung',
    defaultPrompt: 'Wie zuversichtlich sind wir, dieses Sprint-Commitment zu erreichen?',
    notRevealed: 'Stimmen noch nicht aufgedeckt',
    averageLine: (average, votes, round) =>
      `Durchschnitt ${average}/5 (${plural(votes, 'Stimme', 'Stimmen')}${round > 1 ? ` · Runde ${round}` : ''})`,
    spreadLine: (parts) => `Verteilung: ${parts}`,
    spreadEntry: (score, count) => `${score}: ${count}`,
    concernsHeading: 'Bedenken (Stimmen 1–2)',
    concernEntry: (name, score) => `${name} (${score}/5)`,
    noConcerns: 'Keine Bedenken mit niedriger Zuversicht',
    risksHeading: 'Risiko-Notizen',
    riskEntry: (text, author, promoted) =>
      promoted ? `${text} (${author} · zu Aktionspunkten hinzugefügt)` : `${text} (${author})`,
    promotedToAction: 'zu Aktionspunkten hinzugefügt',
    actionsHeading: 'Aktionspunkte',
    open: 'offen',
    done: 'erledigt',
    dropped: 'verworfen',
    none: '(keine)',
    noneMarkdown: '_Keine._',
  },

  capacity: {
    title: (name) => `${name} – Kapazitätsplanung`,
    dates: (start, end, workingDays) => `${start} bis ${end} (${plural(workingDays, 'Arbeitstag', 'Arbeitstage')})`,
    noDates: 'Kein Zeitraum festgelegt',
    availabilityHeading: 'Kapazität',
    availabilityLine: (available, full, percent) =>
      `${available} von ${full} Personentagen verfügbar (${percent} %)`,
    velocityLine: (velocity) => `Referenz-Velocity: ${velocity} Punkte`,
    capacityPointsLine: (points) => `Geplante Kapazität: ${points} Punkte`,
    addedHeading: 'Zum Sprint hinzugefügt',
    none: '(keine)',
    noneMarkdown: '_Keine._',
  },

  chat: {
    meetingTypes: {
      planning: 'Planning Poker',
      retrospective: 'Retrospektive',
      refinement: 'Refinement',
      health_check: 'Health Check',
      sprint_review: 'Sprint-Review',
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
    sprintReview: ({ demoed, items, feedback, actionItems, outcome }) => {
      const outcomeText = outcome
        ? { met: 'Ziel erreicht', 'partially-met': 'Ziel teilweise erreicht', missed: 'Ziel verfehlt' }[outcome]
        : null;
      return [
        outcomeText,
        `${demoed} von ${plural(items, 'Eintrag', 'Einträgen')} gezeigt`,
        plural(feedback, 'Feedback-Notiz', 'Feedback-Notizen'),
        plural(actionItems, 'Aktionspunkt', 'Aktionspunkte'),
      ]
        .filter(Boolean)
        .join(' · ');
    },
    test: (team) =>
      `Dies ist eine Testnachricht von OpenSCRUM. Nachrichten zu den Meetings von ${team} erscheinen hier.`,
    openApp: 'OpenSCRUM öffnen',
  },

  auditLog: {
    csvHeader: ['Zeitstempel', 'Aktion', 'Akteur', 'Akteur-ID', 'Zieltyp', 'Ziel-ID', 'Details'],
  },

  chatBot: {
    standupPromptTitle: (name) => `Daily Stand-up: ${name}`,
    standupPromptBody: (day) =>
      `Zeit für das Stand-up am ${day}. Tragen Sie Ihr Update direkt hier ein – es wird sofort mit OpenSCRUM synchronisiert.`,
    standupOpenButton: 'Stand-up-Update senden',
    standupOpenInApp: 'In OpenSCRUM öffnen',
    standupModalTitle: 'Daily Stand-up',
    standupSubmit: 'Absenden',
    standupCancel: 'Abbrechen',
    standupPlaceholder: 'Ihr Update schreiben …',
    standupEmptyError: 'Bitte beantworten Sie mindestens eine Frage.',
    standupSavedReply: (name) => `Ihr Update für ${name} wurde in OpenSCRUM gespeichert.`,
    standupSummaryTitle: (name, day) => `${name} – Stand-up-Zusammenfassung (${day})`,
    standupDefaultName: (team) => `${team} Daily Stand-up`,
    ceremonyNames: {
      planning: 'Planning Poker',
      retro: 'Retrospektive',
      refinement: 'Refinement',
      standup: 'Daily Stand-up',
      'health-check': 'Health Check',
    },
    ceremonyStarted: (type, name, startedBy) => `${type} gestartet von ${startedBy}: ${name}`,
    ceremonyJoin: 'In OpenSCRUM teilnehmen',
    asyncNudgeDmTitle: (type, name) => `Erinnerung: ${type} endet bald – ${name}`,
    asyncNudgeDmBody: (time) =>
      `Diese asynchrone Sitzung endet um ${time} UTC und wartet noch auf Ihre Eingabe.`,
    asyncNudgeChannelTitle: (type, name) => `${type} endet bald: ${name}`,
    asyncNudgeChannelBody: (mentions, time) =>
      `${mentions} – diese asynchrone Sitzung endet um ${time} UTC und wartet noch auf Ihre Eingabe.`,
    asyncHealthCheckAnonymousTitle: (name) => `Health Check endet bald: ${name}`,
    asyncHealthCheckAnonymousBody: (time) =>
      `Dieser anonyme asynchrone Health Check endet um ${time} UTC. Falls Sie noch nicht abgestimmt haben, ist noch Zeit mitzumachen.`,
    helpText:
      'Verwendung:\n• /openscrum standup — heutiges Daily-Stand-up-Update absenden\n• /openscrum start <planning|retro|refinement|standup|health-check> [Name] — ein Meeting für dieses Team starten',
    channelNotLinked:
      'Dieser Kanal ist noch mit keinem OpenSCRUM-Team verknüpft. Ein Team-Admin kann ihn in den Team-Einstellungen verbinden.',
    memberNotMatched:
      'Ihre Chat-E-Mail-Adresse konnte keinem bestätigten Mitglied dieses OpenSCRUM-Teams zugeordnet werden.',
    unknownCommand:
      'Unbekannter Befehl. Verwenden Sie /openscrum standup oder /openscrum start <planning|retro|refinement|standup|health-check> [Name].',
    quotaReached:
      'Diese Organisation hat ihr Meeting-Limit erreicht, daher konnte kein neues Meeting gestartet werden.',
  },
};
