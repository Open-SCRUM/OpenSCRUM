// The kinds of meeting, as the design language knows them: each owns one hue
// (see the meeting colours in index.css) and one icon (see MeetingTile.tsx).

export const meetingTypes = [
  'planning',
  'refinement',
  'sprint-review',
  'retrospective',
  'health-check',
  'standup',
  'capacity',
] as const;

export type MeetingType = (typeof meetingTypes)[number];

/** The list of each kind of meeting, which is also where its section of the app starts. */
export const meetingSections: Record<MeetingType, string> = {
  planning: '/planning',
  refinement: '/refinement',
  'sprint-review': '/sprint-reviews',
  retrospective: '/retrospectives',
  'health-check': '/health-checks',
  standup: '/standups',
  capacity: '/capacity',
};

/** One meeting's own page, by the first part of its path. Capacity plans are not meetings. */
const meetingPages: [prefix: string, type: MeetingType][] = [
  ['planning', 'planning'],
  ['refinement', 'refinement'],
  ['sprint-reviews', 'sprint-review'],
  ['retrospectives', 'retrospective'],
  ['health-checks', 'health-check'],
  ['standups', 'standup'],
];

/** Pages under a meeting's section that are not one meeting. */
const notMeetings = new Set(['/health-checks/history']);

/**
 * The kind of meeting whose own page `pathname` is, or null for any other
 * page, the lists of meetings included. The app shell is in meeting mode on
 * these pages.
 */
export function meetingOfPath(pathname: string): MeetingType | null {
  const path = pathname.replace(/\/+$/, '');
  if (notMeetings.has(path)) return null;
  const [, first, id] = path.split('/');
  if (!id) return null;
  return meetingPages.find(([prefix]) => prefix === first)?.[1] ?? null;
}

/**
 * The kind of meeting a section of the app is for, from any page in it. Null
 * elsewhere, Home included: it is for every kind.
 */
export function sectionOfPath(pathname: string): MeetingType | null {
  const meeting = meetingOfPath(pathname);
  if (meeting) return meeting;
  const first = `/${pathname.split('/')[1] ?? ''}`;
  if (first === '/') return null;
  return (
    (Object.entries(meetingSections) as [MeetingType, string][]).find(
      ([, section]) => section === first,
    )?.[0] ?? null
  );
}
