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

  chat: {
    meetingTypes: {
      planning: 'Planning poker',
      retrospective: 'Retrospective',
      refinement: 'Refinement',
      health_check: 'Health check',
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
    test: (team) => `This is a test message from OpenSCRUM. Messages about ${team}'s meetings will appear here.`,
    openApp: 'Open OpenSCRUM',
  },
};
