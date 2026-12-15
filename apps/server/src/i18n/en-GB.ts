import type { SummaryTemplates } from './index.ts';

const plural = (count: number, one: string, other: string) => `${count} ${count === 1 ? one : other}`;

/** The summaries and exports in British English, the language the others are translated from. */
export const enGB: SummaryTemplates = {
  intlLocale: 'en-GB',
  number: (value) => String(Number(value.toFixed(1))),

  builtIn: {
    retroColumns: {
      'went-well': 'Went well',
      'to-improve': 'To improve',
      ideas: 'Ideas',
      start: 'Start',
      stop: 'Stop',
      continue: 'Continue',
      mad: 'Mad',
      sad: 'Sad',
      glad: 'Glad',
      liked: 'Liked',
      learned: 'Learned',
      lacked: 'Lacked',
      'longed-for': 'Longed for',
      wind: 'Wind',
      anchors: 'Anchors',
      rocks: 'Rocks',
      island: 'Island',
      'keep-doing': 'Keep doing',
      'less-of': 'Less of',
      'more-of': 'More of',
      'stop-doing': 'Stop doing',
      'start-doing': 'Start doing',
      keep: 'Keep',
      add: 'Add',
      less: 'Less',
      more: 'More',
      drop: 'Drop',
      'daki-add': 'Add',
      'daki-keep': 'Keep',
      improve: 'Improve',
      'kpt-keep': 'Keep',
      'kpt-problem': 'Problem',
      try: 'Try',
      rose: 'Rose',
      thorn: 'Thorn',
      bud: 'Bud',
      plus: 'Plus',
      delta: 'Delta',
      wishes: 'Wishes',
      risks: 'Risks',
      appreciations: 'Appreciations',
      puzzles: 'Puzzles',
      what: 'What?',
      'so-what': 'So what?',
      'now-what': 'Now what?',
      'hot-air': 'Hot air',
      sandbags: 'Sandbags',
      'storm-clouds': 'Storm clouds',
      'sunny-skies': 'Sunny skies',
      engines: 'Engines',
      'speedboat-anchors': 'Anchors',
      'finish-line': 'Finish line',
      straw: 'House of straw',
      sticks: 'House of sticks',
      bricks: 'House of bricks',
      'to-discuss': 'To discuss',
      discussing: 'Discussing',
      discussed: 'Discussed',
      problem: 'Problem',
      why: 'Why?',
      'root-cause': 'Root cause',
      countermeasures: 'Countermeasures',
      highs: 'Highs',
      lows: 'Lows',
      'turning-points': 'Turning points',
      success: 'What success looks like',
      'got-us-there': 'What got us there',
      'in-the-way': 'What could get in the way',
      hopes: 'Hopes',
      concerns: 'Concerns',
    },
    healthAreas: {
      deliveringValue: 'Delivering value',
      easyToRelease: 'Easy to release',
      fun: 'Fun',
      codebase: 'Health of codebase',
      learning: 'Learning',
      mission: 'Mission',
      pawnsOrPlayers: 'Pawns or players',
      speed: 'Speed',
      suitableProcess: 'Suitable process',
      support: 'Support',
      teamwork: 'Teamwork',
    },
    standupQuestions: ['Yesterday', 'Today', 'Blockers'],
  },

  planning: {
    title: (name) => `${name} – estimates`,
    noEstimate: 'no estimate',
    everyone: (vote) => `everyone ${vote}`,
    votes: (lowest, highest) => `votes ${lowest}–${highest}`,
    rounds: (count) => plural(count, 'round', 'rounds'),
    estimated: (estimated, stories) => `${estimated} of ${plural(stories, 'story', 'stories')} estimated`,
    total: (total) => `Total: ${total}`,
    stillOpen: (titles) => `Still without an estimate: ${titles}`,
    csvHeader: ['Title', 'Tracker', 'Key', 'URL', 'Estimate', 'Rounds', 'Votes'],
  },

  refinement: {
    title: (name) => `${name} – refinement`,
    outcomes: { ready: 'Ready', 'needs-work': 'Needs work', split: 'Split' },
    notDecided: 'Not decided',
    splitInto: (titles) => `Split into: ${titles}`,
    notes: (notes) => `Notes: ${notes}`,
    criteria: 'Acceptance criteria:',
    decided: ({ decided, stories, ready, needsWork, split }) =>
      `${decided} of ${plural(stories, 'story', 'stories')} decided: ` +
      `${ready} ready, ${needsWork} need work, ${split} split`,
    csvHeader: ['Title', 'Tracker', 'Key', 'URL', 'Outcome', 'Split into', 'Notes', 'Acceptance criteria'],
  },

  retrospective: {
    title: (name) => (/retrospective\s*$/i.test(name) ? name : `${name} – retrospective`),
    group: (number) => `Group ${number}`,
    votes: (count) => plural(count, 'vote', 'votes'),
    open: 'open',
    done: 'done',
    sentTo: (status, tracker, key) => `${status}, sent to ${tracker} as ${key}`,
    noCards: '(no cards)',
    noCardsMarkdown: '_No cards._',
    actionItems: 'Action items',
    none: '(none)',
    noneMarkdown: '_None._',
  },

  healthCheck: {
    title: (name) => `${name} – team health check`,
    ratings: { green: 'Green', amber: 'Amber', red: 'Red' },
    trends: { better: 'getting better', same: 'the same', worse: 'getting worse' },
    resultLine: ({ green, amber, red }) => `${green} green, ${amber} amber, ${red} red`,
    noVotes: 'No votes',
    lastTime: (result) => `Last time: ${result}`,
    notes: (notes) => `Notes: ${notes}`,
    actionItems: 'Action items:',
    none: '(none)',
    done: 'done',
    notDone: 'not done',
    tableHeader: ['Area', 'Result', 'Last time'],
    notesHeading: 'Notes',
    actionItemsHeading: 'Action items',
    noneMarkdown: '_None._',
  },

  standup: {
    title: (name, day) => `${name} – stand-up, ${day}`,
    day: ({ weekday, day, month, year }) => `${weekday} ${day} ${month} ${year}`,
    noUpdate: 'No update.',
    blockers: 'Blockers:',
    actionItems: 'Action items:',
    none: '(none)',
    done: 'done',
    notDone: 'not done',
  },

  sprintReview: {
    title: (name) => (/sprint review\s*$/i.test(name) ? name : `${name} – sprint review`),
    sprint: (name) => `Sprint: ${name}`,
    goalHeading: 'Sprint goal',
    goalOutcome: { met: 'Met', 'partially-met': 'Partially met', missed: 'Missed' },
    goalNotRecorded: 'Outcome not recorded',
    demoedHeading: 'Demo agenda',
    noItems: '(no items)',
    noItemsMarkdown: '_No demo items._',
    presenter: (name) => `Presenter: ${name}`,
    demoed: 'demoed',
    notDemoed: 'not demoed',
    reactions: {
      celebrate: 'Celebrate',
      'thumbs-up': 'Like',
      question: 'Question',
      concern: 'Concern',
    },
    feedbackHeading: 'Feedback',
    promotedToAction: 'added to action items',
    promotedToIssue: (tracker, key) => `created in ${tracker} as ${key}`,
    actionItemsHeading: 'Action items',
    open: 'open',
    done: 'done',
    sentTo: (status, tracker, key) => `${status}, sent to ${tracker} as ${key}`,
    none: '(none)',
    noneMarkdown: '_None._',
  },

  sprint: {
    title: (name) => `${name} – sprint digest`,
    status: { planned: 'Planned', active: 'Active', completed: 'Completed' },
    dates: (start, end) => `${start} to ${end}`,
    tracker: (provider, name) => `${provider}: ${name}`,
    goalHeading: 'Sprint goal',
    capacityHeading: 'Planned capacity',
    capacitySummary: (personDays, workingDays, velocity) =>
      [
        `${personDays} available person-days`,
        workingDays !== null ? plural(workingDays, 'working day', 'working days') : null,
        velocity !== null ? `velocity ${velocity}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
    planningHeading: 'Estimated stories',
    planningLine: (name, estimated, total, points) =>
      `${name}: ${estimated} of ${plural(total, 'story', 'stories')} estimated${points ? ` (${points} pts)` : ''}`,
    confidenceHeading: 'Confidence vote',
    confidenceLine: (name, average, votes, concerns, revealed) => {
      if (!revealed) return `${name}: not revealed yet`;
      if (average === null) return `${name}: no votes`;
      const parts = [`average ${average}/5`, plural(votes, 'vote', 'votes')];
      if (concerns > 0) parts.push(plural(concerns, 'concern', 'concerns'));
      return `${name}: ${parts.join(' · ')}`;
    },
    reviewHeading: 'Sprint review',
    reviewLine: (name, demoed, total, outcome) =>
      `${name}: ${demoed} of ${plural(total, 'item', 'items')} demoed${outcome ? ` · ${outcome}` : ''}`,
    retroHeading: 'Retrospective highlights',
    retroLine: (name, cards) => `${name}: ${plural(cards, 'card', 'cards')}`,
    retroHighlight: (text, votes) => `${text} (${plural(votes, 'vote', 'votes')})`,
    healthHeading: 'Health checks',
    healthLine: (name, areas) => `${name}: ${plural(areas, 'area', 'areas')}`,
    standupHeading: 'Daily stand-ups',
    standupLine: (name, openBlockers) =>
      openBlockers > 0 ? `${name}: ${plural(openBlockers, 'open blocker', 'open blockers')}` : name,
    actionsHeading: 'Action items',
    actionMeta: (status, owner, due, meeting) =>
      [status, owner, due ? `due ${due}` : null, meeting].filter(Boolean).join(' · '),
    open: 'open',
    done: 'done',
    dropped: 'dropped',
    none: '(none)',
    noneMarkdown: '_None._',
  },

  confidenceVote: {
    title: (name) => `${name} – confidence vote`,
    sectionHeading: 'Confidence vote',
    defaultPrompt: 'How confident are we in meeting this sprint commitment?',
    notRevealed: 'Votes not yet revealed',
    averageLine: (average, votes, round) =>
      `Average ${average}/5 (${plural(votes, 'vote', 'votes')}${round > 1 ? ` · round ${round}` : ''})`,
    spreadLine: (parts) => `Spread: ${parts}`,
    spreadEntry: (score, count) => `${score}: ${count}`,
    concernsHeading: 'Concerns (votes 1–2)',
    concernEntry: (name, score) => `${name} (${score}/5)`,
    noConcerns: 'No low-confidence concerns raised',
    risksHeading: 'Risk notes',
    riskEntry: (text, author, promoted) =>
      promoted ? `${text} (${author} · added to action items)` : `${text} (${author})`,
    promotedToAction: 'added to action items',
    actionsHeading: 'Action items',
    open: 'open',
    done: 'done',
    dropped: 'dropped',
    none: '(none)',
    noneMarkdown: '_None._',
  },

  capacity: {
    title: (name) => `${name} – capacity plan`,
    dates: (start, end, workingDays) => `${start} to ${end} (${plural(workingDays, 'working day', 'working days')})`,
    noDates: 'Dates not set',
    availabilityHeading: 'Capacity',
    availabilityLine: (available, full, percent) =>
      `${available} of ${full} person-days available (${percent}%)`,
    velocityLine: (velocity) => `Reference velocity: ${velocity} points`,
    capacityPointsLine: (points) => `Planned capacity: ${points} points`,
    addedHeading: 'Added to sprint',
    none: '(none)',
    noneMarkdown: '_None._',
  },

  chat: {
    meetingTypes: {
      planning: 'Planning poker',
      retrospective: 'Retrospective',
      refinement: 'Refinement',
      health_check: 'Health check',
      sprint_review: 'Sprint review',
    },
    started: (type, name) => `${type} started: ${name}`,
    join: 'Join the meeting',
    closingSoon: (type, name) => `${type} closing soon: ${name}`,
    closesAt: (time) => `It closes at ${time} UTC. There is still time to take part.`,
    takePart: 'Take part',
    revealed: (type, name) => `${type} closed and revealed: ${name}`,
    archived: (type, name) => `${type} ended: ${name}`,
    openMeeting: 'See how it went',
    retrospective: ({ cards, actionItems }) =>
      `${plural(cards, 'card', 'cards')}, ${plural(actionItems, 'action item', 'action items')}`,
    healthCheck: ({ areas, people, actionItems }) =>
      `${plural(areas, 'area', 'areas')} rated by ${plural(people, 'person', 'people')}, ` +
      plural(actionItems, 'action item', 'action items'),
    sprintReview: ({ demoed, items, feedback, actionItems, outcome }) => {
      const outcomeText = outcome
        ? { met: 'Goal met', 'partially-met': 'Goal partially met', missed: 'Goal missed' }[outcome]
        : null;
      return [
        outcomeText,
        `${demoed} of ${plural(items, 'item', 'items')} demoed`,
        plural(feedback, 'feedback note', 'feedback notes'),
        plural(actionItems, 'action item', 'action items'),
      ]
        .filter(Boolean)
        .join(' · ');
    },
    test: (team) => `This is a test message from OpenSCRUM. Messages about ${team}'s meetings will appear here.`,
    openApp: 'Open OpenSCRUM',
  },

  auditLog: {
    csvHeader: ['Timestamp', 'Action', 'Actor', 'Actor ID', 'Target type', 'Target ID', 'Details'],
  },

  chatBot: {
    standupPromptTitle: (name) => `Daily stand-up: ${name}`,
    standupPromptBody: (day) => `Time for ${day}'s stand-up. Share your update right here and it will sync straight into OpenSCRUM.`,
    standupOpenButton: 'Post stand-up update',
    standupOpenInApp: 'Open in OpenSCRUM',
    standupModalTitle: 'Daily stand-up',
    standupSubmit: 'Submit',
    standupCancel: 'Cancel',
    standupPlaceholder: 'Write your update…',
    standupEmptyError: 'Enter an answer to at least one question.',
    standupSavedReply: (name) => `Your update for ${name} has been saved in OpenSCRUM.`,
    standupSummaryTitle: (name, day) => `${name} – stand-up summary (${day})`,
    standupDefaultName: (team) => `${team} daily stand-up`,
    ceremonyNames: {
      planning: 'Planning poker',
      retro: 'Retrospective',
      refinement: 'Refinement',
      standup: 'Daily stand-up',
      'health-check': 'Health check',
    },
    ceremonyStarted: (type, name, startedBy) => `${type} started by ${startedBy}: ${name}`,
    ceremonyJoin: 'Join in OpenSCRUM',
    asyncNudgeDmTitle: (type, name) => `Reminder: ${type} closing soon – ${name}`,
    asyncNudgeDmBody: (time) => `This async session closes at ${time} UTC and still awaits your input.`,
    asyncNudgeChannelTitle: (type, name) => `${type} closing soon: ${name}`,
    asyncNudgeChannelBody: (mentions, time) =>
      `${mentions} — this async session closes at ${time} UTC and still awaits your input.`,
    asyncHealthCheckAnonymousTitle: (name) => `Health check closing soon: ${name}`,
    asyncHealthCheckAnonymousBody: (time) =>
      `This anonymous async health check closes at ${time} UTC. If you have not rated yet, there is still time to take part.`,
    helpText:
      'Usage:\n• /openscrum standup — submit today’s daily stand-up update\n• /openscrum start <planning|retro|refinement|standup|health-check> [name] — start a meeting for this team',
    channelNotLinked:
      'This channel is not linked to an OpenSCRUM team yet. A team admin can link it under Team settings.',
    memberNotMatched:
      'Your chat email address could not be matched to a verified member of this OpenSCRUM team.',
    unknownCommand:
      'Unknown command. Try /openscrum standup or /openscrum start <planning|retro|refinement|standup|health-check> [name].',
    quotaReached: 'This organisation has reached its meeting limit, so a new meeting could not be started.',
  },
};
