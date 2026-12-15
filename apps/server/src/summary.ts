import {
  cardNumber,
  isNumeric,
  trackerNames,
  type ConfidenceVoteSummaryData,
  type Locale,
  type TrackerProvider,
} from '@openscrum/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  confidenceVoteSummaryLines,
  confidenceVoteSummaryMarkdownLines,
} from './confidence-votes.ts';
import { db } from './db/client.ts';
import {
  capacityAvailability,
  capacityPlans,
  confidenceVoteBallots,
  confidenceVotes,
  healthCheckVotes,
  healthChecks,
  planningSessions,
  planningStories,
  planningVotes,
  refinementChecks,
  refinementStories,
  refinements,
  retrospectiveCards,
  retrospectiveVotes,
  retrospectives,
  sprintReviewFeedback,
  sprintReviewReactions,
  sprintReviews,
  sprints,
  standupAnswers,
  standupBlockers,
  standupDays,
  standups,
  teams,
} from './db/schema.ts';
import { english, type SummaryTemplates } from './i18n/index.ts';
import { requestLocale } from './i18n/locale.ts';
import { teamsCodec } from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';

/** One story as the summary of a session shows it. */
export type SummaryStory = {
  title: string;
  source: TrackerProvider | null;
  key: string | null;
  url: string | null;
  estimate: string | null;
  /** How many times the votes were cleared with "Vote again". */
  revotes: number;
  /** Whether the votes were ever revealed. */
  revealed: boolean;
  /** The revealed votes of the final round; empty if they were never revealed. */
  votes: string[];
};

/** A story's line in the summary. */
export type SummaryRow = SummaryStory & {
  rounds: number;
  lowest: string | null;
  highest: string | null;
};

export type SessionSummary = {
  name: string;
  rows: SummaryRow[];
  /** The estimates added up, or null when the cards are not numbers. */
  total: number | null;
  /** The titles of the stories that still have no estimate. */
  unestimated: string[];
  /** Sprint confidence vote attached to this session, if started. */
  confidenceVote?: ConfidenceVoteSummaryData | null;
  text: string;
};

/**
 * How many rounds of voting a story took: the first round, if its votes were
 * revealed, plus one for each time the team voted again. A story nobody has
 * revealed votes on has none.
 */
export const roundsOf = (story: Pick<SummaryStory, 'revotes' | 'revealed'>) =>
  story.revotes + (story.revealed ? 1 : 0);

/** Sorts votes in the order of the cards (numbers in numeric order); ? and the break card go last. */
export function sortVotes(votes: readonly string[], cards: readonly string[]) {
  const numeric = isNumeric(cards);
  const rank = (vote: string) => {
    const number = numeric ? cardNumber(vote) : null;
    if (number !== null) return number;
    const index = cards.indexOf(vote);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...votes].sort((a, b) => rank(a) - rank(b));
}

/** The lowest and highest vote that is one of the session's cards; ? and the break card do not count. */
export function votesRange(votes: readonly string[], cards: readonly string[]) {
  const onCards = sortVotes(
    votes.filter((vote) => cards.includes(vote)),
    cards,
  );
  return {
    lowest: onCards[0] ?? null,
    highest: onCards[onCards.length - 1] ?? null,
  };
}

/** "5 · votes 3–8 · 2 rounds", the part of a story's line that follows its title. */
function details(row: SummaryRow, t: SummaryTemplates['planning']) {
  const parts = [row.estimate ?? t.noEstimate];
  if (row.lowest !== null && row.highest !== null) {
    parts.push(row.lowest === row.highest ? t.everyone(row.lowest) : t.votes(row.lowest, row.highest));
  }
  if (row.rounds > 0) parts.push(t.rounds(row.rounds));
  return parts.join(' · ');
}

/**
 * The summary as plain text for pasting into Slack, Teams or a tracker
 * comment. It uses no markup, because each of them reads markup differently:
 * bullets are the • character and links are written out in full, which they
 * all turn into links themselves. It is written in the language of `templates`.
 */
export function summaryText(
  name: string,
  rows: readonly SummaryRow[],
  total: number | null,
  templates: SummaryTemplates = english,
  confidenceVote: ConfidenceVoteSummaryData | null = null,
) {
  const t = templates.planning;
  const lines = [t.title(name), ''];
  for (const row of rows) {
    const label = row.key ? `${row.key} ${row.title}` : row.title;
    lines.push(`• ${label}: ${details(row, t)}`);
    if (row.url) lines.push(`  ${row.url}`);
  }
  lines.push('');
  const estimated = rows.filter((row) => row.estimate !== null).length;
  lines.push(t.estimated(estimated, rows.length));
  if (total !== null) lines.push(t.total(templates.number(total)));
  const open = rows.filter((row) => row.estimate === null);
  if (open.length > 0) lines.push(t.stillOpen(open.map((row) => row.title).join(', ')));
  if (
    confidenceVote &&
    (confidenceVote.revealed || confidenceVote.risks.length > 0 || confidenceVote.actions.length > 0)
  ) {
    lines.push('', ...confidenceVoteSummaryLines(confidenceVote, templates));
  }
  return lines.join('\n');
}

/** Markdown export of a planning poker session summary, including any confidence vote. */
export function summaryMarkdown(
  name: string,
  rows: readonly SummaryRow[],
  total: number | null,
  templates: SummaryTemplates = english,
  confidenceVote: ConfidenceVoteSummaryData | null = null,
) {
  const t = templates.planning;
  const lines = [`# ${t.title(name)}`, ''];
  for (const row of rows) {
    const label = row.key
      ? row.url
        ? `[${row.key}](${row.url}) ${row.title}`
        : `${row.key} ${row.title}`
      : row.title;
    lines.push(`- **${label}:** ${details(row, t)}`);
  }
  lines.push('');
  const estimated = rows.filter((row) => row.estimate !== null).length;
  lines.push(t.estimated(estimated, rows.length));
  if (total !== null) lines.push('', `**${t.total(templates.number(total))}**`);
  const open = rows.filter((row) => row.estimate === null);
  if (open.length > 0) lines.push('', t.stillOpen(open.map((row) => row.title).join(', ')));
  if (
    confidenceVote &&
    (confidenceVote.revealed || confidenceVote.risks.length > 0 || confidenceVote.actions.length > 0)
  ) {
    lines.push('', ...confidenceVoteSummaryMarkdownLines(confidenceVote, templates));
  }
  return `${lines.join('\n')}\n`;
}

/** Builds the summary of a session from its stories, in order, its text in the language of `templates`. */
export function summarise(
  name: string,
  cards: readonly string[],
  stories: readonly SummaryStory[],
  templates: SummaryTemplates = english,
  confidenceVote: ConfidenceVoteSummaryData | null = null,
): SessionSummary {
  const rows = stories.map((story) => ({
    ...story,
    votes: sortVotes(story.votes, cards),
    rounds: roundsOf(story),
    ...votesRange(story.votes, cards),
  }));
  // Only numbers add up: T-shirt sizes and other words have no total.
  const total = isNumeric(cards)
    ? rows.reduce((sum, row) => sum + (cardNumber(row.estimate ?? '') ?? 0), 0)
    : null;
  return {
    name,
    rows,
    total,
    unestimated: rows.filter((row) => row.estimate === null).map((row) => row.title),
    ...(confidenceVote !== null ? { confidenceVote } : {}),
    text: summaryText(name, rows, total, templates, confidenceVote),
  };
}

/**
 * Stops a spreadsheet running a cell as a formula, which is how a story titled
 * `=HYPERLINK(...)` could attack whoever opens the export. Values that begin
 * with a character spreadsheets treat as the start of a formula get a leading
 * apostrophe, which Excel and Google Sheets both hide.
 */
export const neutralise = (value: string) => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

/** One CSV field: made safe for a spreadsheet, and quoted if it needs to be. */
export function csvField(value: string) {
  const safe = neutralise(value);
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** The CSV's header row in British English. */
export const CSV_HEADER = english.planning.csvHeader;

/**
 * The summary as a CSV file, one row per story. It starts with a byte order
 * mark, which is how Excel knows the file is UTF-8, and its lines end with
 * CRLF, as the format says. Only the header row is in the language of
 * `templates`: the columns, and what is in them, are the same in every language.
 */
export function summaryCsv(rows: readonly SummaryRow[], templates: SummaryTemplates = english) {
  const lines = [
    templates.planning.csvHeader,
    ...rows.map((row) => [
      row.title,
      row.source ? trackerNames[row.source] : '',
      row.key ?? '',
      row.url ?? '',
      row.estimate ?? '',
      String(row.rounds),
      row.votes.join(' '),
    ]),
  ];
  return `﻿${lines.map((line) => line.map(csvField).join(',')).join('\r\n')}\r\n`;
}

// ── Every meeting's summary as a document, for its PDF and Confluence ───────
//
// Each kind of meeting builds its own summary, in the language of whoever asks
// (planning.ts, retrospectives.ts and the others). The PDF and the Confluence
// page are made from the plain text of that summary, which every meeting has
// and which follows one layout: the title, a blank line, then blocks set apart
// by blank lines, each a heading followed by indented lines or • bullets, or
// lines on their own. The summary is read through the meeting's own route, so
// whoever may not see it there cannot see it here either, and what a summary
// leaves out (who wrote a retrospective card, who voted what) stays out.

export const MEETING_TYPES = [
  'planning',
  'retrospective',
  'refinement',
  'health-check',
  'standup',
  'sprint-review',
  'sprint',
  'capacity',
  'confidence-vote',
] as const;
export type MeetingType = (typeof MEETING_TYPES)[number];

/** Where each kind of meeting's routes are, with `:id` for the meeting. Its summary is at `/summary`. */
export const MEETING_PATHS: Record<MeetingType, string> = {
  planning: '/api/planning/sessions/:id',
  retrospective: '/api/retrospectives/:id',
  refinement: '/api/refinements/:id',
  'health-check': '/api/health-checks/:id',
  standup: '/api/standups/:id',
  'sprint-review': '/api/sprint-reviews/:id',
  sprint: '/api/sprints/:id',
  capacity: '/api/capacity/plans/:id',
  'confidence-vote': '/api/confidence-votes/:id',
};

/** One line of a summary: a • bullet or plain text, indented `depth` steps. */
export type SummaryLine = { depth: number; bullet: boolean; text: string };

/** A part of a summary under a heading, or with none, such as planning's list of stories. */
export type SummarySection = { heading: string | null; lines: SummaryLine[] };

export type SummaryDocument = {
  title: string;
  /** What is known about the meeting, each already written out: its team, date and number of participants. */
  details: string[];
  sections: SummarySection[];
};

const lineOf = (line: string): SummaryLine => {
  const indent = /^ */.exec(line)![0].length;
  const content = line.slice(indent);
  // Retrospectives list a group's cards with a dash, under the group's bullet.
  const bullet = /^[•–] /.test(content);
  return { depth: Math.floor(indent / 2), bullet, text: bullet ? content.slice(2) : content };
};

/** A block whose first line is not indented and is followed by indented lines or bullets is that heading's. */
function sectionOf(block: readonly string[]): SummarySection {
  const [first, ...rest] = block.map(lineOf);
  const next = rest[0];
  if (first && next && first.depth === 0 && !first.bullet && (next.depth > 0 || next.bullet)) {
    // Stand-ups write theirs as "Blockers:".
    return { heading: first.text.replace(/:$/, ''), lines: rest };
  }
  return { heading: null, lines: block.map(lineOf) };
}

/** Splits a meeting's plain-text summary into its title and its sections. */
export function summarySections(text: string): { title: string; sections: SummarySection[] } {
  const [title = '', ...rest] = text.split('\n');
  const blocks: string[][] = [[]];
  for (const line of rest) {
    if (line === '') blocks.push([]);
    else blocks.at(-1)!.push(line);
  }
  return { title, sections: blocks.filter((block) => block.length > 0).map(sectionOf) };
}

/**
 * The words the PDF and the Confluence page add to a summary. They are kept
 * here rather than with the summaries' own words in i18n/, which this change
 * could not add to; they belong there.
 */
const REPORT_WORDS: Record<
  Locale,
  {
    team: (name: string) => string;
    date: (date: string) => string;
    participants: (count: number) => string;
    page: (page: number, pages: number) => string;
  }
> = {
  'en-GB': {
    team: (name) => `Team: ${name}`,
    date: (date) => `Date: ${date}`,
    participants: (count) => `${count} ${count === 1 ? 'participant' : 'participants'}`,
    page: (page, pages) => `Page ${page} of ${pages}`,
  },
  de: {
    team: (name) => `Team: ${name}`,
    date: (date) => `Datum: ${date}`,
    participants: (count) => `${count} ${count === 1 ? 'Teilnehmer:in' : 'Teilnehmer:innen'}`,
    page: (page, pages) => `Seite ${page} von ${pages}`,
  },
};

/** The words a summary's PDF and Confluence page add, in this language. */
export const reportWords = (locale: Locale) => REPORT_WORDS[locale];

/** A meeting's date, written out: "26 November 2026". A stand-up's is its day (`2026-11-26`). */
export function meetingDate(date: Date | string, locale: Locale) {
  const at = typeof date === 'string' ? new Date(`${date}T00:00:00Z`) : date;
  return at.toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    ...(typeof date === 'string' && { timeZone: 'UTC' }),
  });
}

/** What is known about a meeting, as the lines under the title of its PDF and Confluence page. */
export function summaryDetails(
  meeting: { team: string | null; date: Date | string; participants: number | null },
  locale: Locale,
) {
  const words = reportWords(locale);
  return [
    ...(meeting.team ? [words.team(meeting.team)] : []),
    words.date(meetingDate(meeting.date, locale)),
    ...(meeting.participants !== null ? [words.participants(meeting.participants)] : []),
  ];
}

/**
 * How many people took part: everyone who voted, wrote a card or answered,
 * members and guests alike, but not those who only watched. A person who has
 * since deleted their account is no longer told apart, and is not counted.
 */
async function participantsOf(type: MeetingType, id: string, dayId: string | null): Promise<number | null> {
  if (type === 'sprint') return null;
  const distinct = (user: unknown, guest: unknown) => sql<number>`count(distinct coalesce(${user}, ${guest}))::int`;
  if (type === 'planning') {
    const [row] = await db
      .select({ count: distinct(planningVotes.userId, planningVotes.guestId) })
      .from(planningVotes)
      .innerJoin(planningStories, eq(planningStories.id, planningVotes.storyId))
      .where(eq(planningStories.sessionId, id));
    return row?.count ?? 0;
  }
  if (type === 'refinement') {
    const [row] = await db
      .select({ count: distinct(refinementChecks.userId, refinementChecks.guestId) })
      .from(refinementChecks)
      .innerJoin(refinementStories, eq(refinementStories.id, refinementChecks.storyId))
      .where(eq(refinementStories.refinementId, id));
    return row?.count ?? 0;
  }
  if (type === 'health-check') {
    const [row] = await db
      .select({ count: distinct(healthCheckVotes.userId, healthCheckVotes.guestId) })
      .from(healthCheckVotes)
      .where(eq(healthCheckVotes.healthCheckId, id));
    return row?.count ?? 0;
  }
  if (type === 'confidence-vote') {
    const [row] = await db
      .select({
        count: sql<number>`count(distinct coalesce(${confidenceVoteBallots.userId}, ${confidenceVoteBallots.guestId}, ${confidenceVoteBallots.planningGuestId}))::int`,
      })
      .from(confidenceVoteBallots)
      .where(eq(confidenceVoteBallots.confidenceVoteId, id));
    return row?.count ?? 0;
  }
  if (type === 'capacity') {
    const rows = await db.execute<{ count: number }>(sql`
      select count(distinct person)::int as count from (
        select ${capacityAvailability.userId} as person
          from ${capacityAvailability} where ${capacityAvailability.planId} = ${id}
        union
        select coalesce(${confidenceVoteBallots.userId}, ${confidenceVoteBallots.guestId}, ${confidenceVoteBallots.planningGuestId}) as person
          from ${confidenceVoteBallots}
          inner join ${confidenceVotes} on ${confidenceVotes.id} = ${confidenceVoteBallots.confidenceVoteId}
          where ${confidenceVotes.capacityPlanId} = ${id}
      ) as people
    `);
    return Number([...rows][0]?.count ?? 0);
  }
  // Retrospectives, sprint reviews and stand-ups: whoever contributed or reacted, counted once.
  const people =
    type === 'retrospective'
      ? sql`select coalesce(${retrospectiveCards.authorId}, ${retrospectiveCards.guestAuthorId}) as person
              from ${retrospectiveCards} where ${retrospectiveCards.retrospectiveId} = ${id}
            union
            select coalesce(${retrospectiveVotes.userId}, ${retrospectiveVotes.guestId})
              from ${retrospectiveVotes} where ${retrospectiveVotes.retrospectiveId} = ${id}`
      : type === 'sprint-review'
        ? sql`select coalesce(${sprintReviewFeedback.authorId}, ${sprintReviewFeedback.guestAuthorId}) as person
                from ${sprintReviewFeedback} where ${sprintReviewFeedback.sprintReviewId} = ${id}
              union
              select coalesce(${sprintReviewReactions.userId}, ${sprintReviewReactions.guestId})
                from ${sprintReviewReactions} where ${sprintReviewReactions.sprintReviewId} = ${id}`
        : sql`select ${standupAnswers.userId} as person from ${standupAnswers} where ${standupAnswers.dayId} = ${dayId}
            union
            select ${standupBlockers.userId} from ${standupBlockers} where ${standupBlockers.dayId} = ${dayId}`;
  const rows = await db.execute<{ count: number }>(
    sql`select count(person)::int as count from (${people}) as people`,
  );
  return Number([...rows][0]?.count ?? 0);
}

/** The meeting's team and the day it was for, or undefined if it is not in the organisation. */
async function meetingOf(type: MeetingType, organizationId: string, id: string) {
  const table = {
    planning: planningSessions,
    retrospective: retrospectives,
    refinement: refinements,
    'health-check': healthChecks,
    standup: standups,
    'sprint-review': sprintReviews,
    sprint: sprints,
    capacity: capacityPlans,
    'confidence-vote': confidenceVotes,
  }[type];
  // A scheduled retrospective or health check is made the day before it is held.
  const scheduledFor =
    type === 'retrospective'
      ? retrospectives.scheduledFor
      : type === 'health-check'
        ? healthChecks.scheduledFor
        : table.createdAt;
  const [meeting] = await db
    .select({
      teamId: table.teamId,
      team: teams.name,
      heldAt: sql<Date>`coalesce(${scheduledFor}, ${table.createdAt})`.mapWith(table.createdAt),
    })
    .from(table)
    .leftJoin(teams, eq(teams.id, table.teamId))
    .where(and(eq(table.id, id), eq(table.organizationId, organizationId)));
  if (!meeting) return undefined;
  const team = meeting.team ? teamsCodec.decrypt(await getOrgCrypto(organizationId), { name: meeting.team }).name : null;
  return { ...meeting, team };
}

/** The headers of a request that say who is asking and in which language. */
const ASKER_HEADERS = ['cookie', 'authorization', 'accept-language'] as const;

/** A meeting's summary, as a document and with what else exporting it needs. */
export type LoadedSummary = SummaryDocument & {
  /** The meeting's name, for a file name. */
  name: string;
  locale: Locale;
  teamId: string | null;
  /** The stand-up's day, or '' for the other meetings. */
  day: string;
  /** When the meeting was held: the stand-up's day, or when the meeting was scheduled for or started. */
  heldAt: Date | string;
};

/**
 * Loads a meeting's summary for whoever made `request`, as the meeting's own
 * summary route gives it to them: asked of that route with their sign-in (or
 * API token) and language, so that the same people may see it and it reads
 * the same. Fails as that route does when they may not. `day` picks a
 * stand-up's day; without it, it is today's.
 */
export async function loadSummary(
  app: FastifyInstance,
  request: FastifyRequest,
  type: MeetingType,
  id: string,
  day?: string,
): Promise<LoadedSummary> {
  const headers = Object.fromEntries(
    ASKER_HEADERS.flatMap((name) => (request.headers[name] ? [[name, request.headers[name]]] : [])),
  );
  const path = MEETING_PATHS[type].replace(':id', encodeURIComponent(id));
  const query = type === 'standup' && day ? `?${new URLSearchParams({ day })}` : '';
  // From the asker's address, so that the limits per address count it as theirs
  // rather than as this server's own, which everyone's would then share.
  const response = await app.inject({
    method: 'GET',
    url: `${path}/summary${query}`,
    headers,
    remoteAddress: request.ip,
  });
  const body = response.json() as {
    name?: string;
    text?: string;
    day?: string;
    // An error: Fastify's own, or `fail`'s with its code.
    message?: string;
    error?: string;
    code?: string;
  };
  if (response.statusCode !== 200) {
    const message = body.message ?? body.error ?? 'The summary could not be read.';
    throw Object.assign(new Error(message), { statusCode: response.statusCode }, body.code && { code: body.code });
  }

  const { organizationId } = request.org!;
  const meeting = (await meetingOf(type, organizationId, id))!;
  const standupDay = type === 'standup' ? (body.day ?? '') : '';
  let dayId: string | null = null;
  if (type === 'standup') {
    const [row] = await db
      .select({ id: standupDays.id })
      .from(standupDays)
      .where(and(eq(standupDays.standupId, id), eq(standupDays.day, standupDay)));
    dayId = row?.id ?? null;
  }
  const locale = await requestLocale(request);
  const { title, sections } = summarySections(body.text ?? '');
  const heldAt = standupDay || meeting.heldAt;
  const details = summaryDetails(
    { team: meeting.team, date: heldAt, participants: await participantsOf(type, id, dayId) },
    locale,
  );
  return {
    title,
    details,
    sections,
    name: body.name ?? title,
    locale,
    teamId: meeting.teamId,
    day: standupDay,
    heldAt,
  };
}

/** A file name made of a meeting's name with anything odd taken out, as the other exports' are. */
export const fileNameOf = (name: string, fallback: string) =>
  name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || fallback;
