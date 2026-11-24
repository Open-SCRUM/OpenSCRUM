import { cardNumber, isNumeric, trackerNames, type TrackerProvider } from '@openscrum/shared';
import { english, type SummaryTemplates } from './i18n/index.ts';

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
  return lines.join('\n');
}

/** Builds the summary of a session from its stories, in order, its text in the language of `templates`. */
export function summarise(
  name: string,
  cards: readonly string[],
  stories: readonly SummaryStory[],
  templates: SummaryTemplates = english,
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
    text: summaryText(name, rows, total, templates),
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
