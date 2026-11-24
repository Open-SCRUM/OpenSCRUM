import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  DEFAULT_HEALTH_AREAS,
  DEFAULT_STANDUP_QUESTIONS,
  LOCALES,
  RETRO_TEMPLATES,
  type HealthAreaResult,
  type Locale,
} from '@openscrum/shared';
import { healthCheckSummaryMarkdown, healthCheckSummaryText, type HealthSummaryInput } from '../health-checks.ts';
import { refinementSummaryCsv, refinementSummaryText, type RefinementSummaryRow } from '../refinement.ts';
import {
  retrospectiveSummaryMarkdown,
  retrospectiveSummaryText,
  type RetroSummaryInput,
} from '../retrospectives.ts';
import { standupSummaryText, type StandupSummaryInput } from '../standups.ts';
import { summarise, summaryCsv, type SummaryStory } from '../summary.ts';
import { english, HEALTH_AREA_KEYS, summaryTemplates, type SummaryTemplates } from './index.ts';

// Every summary and export, in every language, on inputs that reach each of
// their branches. The snapshots are in summaries.test.ts.snapshot; after a
// deliberate change, run this file with --test-update-snapshots and read the
// difference. The English one is the output from before the summaries could
// be translated, byte for byte.

const cards = ['0', '0.5', '1', '2', '3', '5', '8', '13', '?', '☕'];
const stories: SummaryStory[] = [
  {
    title: 'Login page',
    source: 'jira',
    key: 'WEB-1',
    url: 'https://acme.atlassian.net/browse/WEB-1',
    estimate: '5',
    revotes: 1,
    revealed: true,
    votes: ['8', '3', '5'],
  },
  { title: 'Password reset', source: null, key: null, url: null, estimate: '3', revotes: 0, revealed: true, votes: ['3', '3'] },
  { title: 'Half', source: null, key: null, url: null, estimate: '0.5', revotes: 0, revealed: true, votes: ['0.5'] },
  {
    title: 'Profile, “settings”',
    source: 'linear',
    key: 'ENG-2',
    url: 'https://linear.app/x/issue/ENG-2',
    estimate: null,
    revotes: 2,
    revealed: false,
    votes: [],
  },
];
const numbers = ['1', '2', '3', '5', '8'];

const refinementRows: RefinementSummaryRow[] = [
  {
    title: 'Login page',
    source: 'jira',
    key: 'WEB-1',
    url: 'https://acme.atlassian.net/browse/WEB-1',
    outcome: 'ready',
    notes: 'Talk to design\nfirst',
    criteria: [
      { text: 'Works on mobile', done: true },
      { text: 'Has tests', done: false },
    ],
    splitTitles: [],
  },
  { title: 'Big one', source: null, key: null, url: null, outcome: 'split', notes: '', criteria: [], splitTitles: ['Part A', 'Part B'] },
  { title: 'Vague', source: null, key: null, url: null, outcome: 'needs-work', notes: '', criteria: [], splitTitles: [] },
  { title: 'Later', source: null, key: null, url: null, outcome: null, notes: '', criteria: [], splitTitles: [] },
];

const retrospective: RetroSummaryInput = {
  name: 'Sprint 12',
  columns: [
    { key: 'went-well', name: 'Went well' },
    { key: 'to-improve', name: 'To improve' },
    // Built in, but renamed by the team: it stays as they typed it.
    { key: 'ideas', name: 'Our ideas' },
    { key: 'custom-1', name: 'Kudos' },
  ],
  cards: [
    { id: 'a1', column: 'went-well', text: 'Fast reviews', groupId: null },
    { id: 'a2', column: 'went-well', text: 'Pairing\non bugs', groupId: 'g1' },
    { id: 'a3', column: 'to-improve', text: 'Flaky CI', groupId: 'g1' },
    { id: 'a4', column: 'to-improve', text: 'Long *stand-ups*', groupId: 'g2' },
    { id: 'a5', column: 'to-improve', text: '# not a heading', groupId: null },
  ],
  groups: [
    { id: 'g1', title: 'Engineering' },
    { id: 'g2', title: '' },
  ],
  totals: { a1: 1, g1: 3, g2: 2, a5: 0 },
  actions: [
    {
      title: 'Fix CI',
      owner: 'Sam',
      done: false,
      sent: { provider: 'jira', key: 'WEB-12', url: 'https://acme.atlassian.net/browse/WEB-12' },
    },
    { title: 'Shorter stand-ups', owner: null, done: true, sent: null },
    {
      title: 'Write it down',
      owner: 'Alex',
      done: true,
      sent: { provider: 'linear', key: 'ENG-3', url: 'https://linear.app/x/issue/ENG-3' },
    },
  ],
};
const emptyRetrospective = (name: string): RetroSummaryInput => ({
  name,
  columns: [
    { key: 'start', name: 'Start' },
    { key: 'wind', name: 'Wind', prompt: 'What pushes us forward?' },
  ],
  cards: [],
  groups: [],
  totals: {},
  actions: [],
});

const result = (green: number, amber: number, red: number, better = 0, same = 0, worse = 0): HealthAreaResult => ({
  ratings: { green, amber, red },
  trends: { better, same, worse },
  votes: green + amber + red,
});
const healthCheck: HealthSummaryInput = {
  name: 'April *check*',
  previousName: 'March',
  areas: [
    { name: 'Speed', result: result(0, 1, 0, 0, 0, 1), previous: result(0, 0, 1), notes: 'Reviews take days.\nToo long.' },
    { name: 'Fun', result: result(3, 1, 0, 2, 1, 0), previous: null, notes: '' },
    { name: 'Our own area', result: result(0, 0, 0), previous: result(1, 1, 1, 1, 1, 0), notes: '' },
    { name: 'Teamwork', result: result(1, 1, 3, 1, 1, 1), previous: null, notes: 'We | split' },
  ],
  actions: [
    { title: 'Review within a day', area: 'Speed', owner: 'owner', done: false },
    { title: 'Team lunch', area: null, owner: null, done: true },
    { title: 'Own thing', area: 'Our own area', owner: null, done: false },
  ],
};

const standup: StandupSummaryInput = {
  name: 'Team A',
  day: '2025-11-21',
  questions: ['Yesterday', 'Today', 'Blockers', 'Anything else?'],
  people: [
    {
      name: 'Alex',
      answers: ['Fixed the login\nand tests', 'Reviews', '', 'Cake'],
      issues: [{ key: 'WEB-1', title: 'Login page', url: 'https://acme.atlassian.net/browse/WEB-1' }],
    },
    { name: 'Sam', answers: null, issues: [] },
    { name: 'Kim', answers: ['  ', '', '', ''], issues: [] },
  ],
  blockers: [
    { text: 'Waiting on the API', name: 'Alex', issue: 'WEB-1' },
    { text: 'No test data', name: 'Sam', issue: null },
  ],
  actions: [
    { title: 'Ask the API team', owner: 'Kim', done: false },
    { title: 'Make test data', owner: null, done: true },
  ],
};

/** Everything the server writes for people, in the language of `t`. */
function everything(t: SummaryTemplates) {
  const session = summarise('Sprint 12', cards, stories, t);
  return {
    planningText: session.text,
    planningTotal: summarise('Numbers', numbers, [stories[0]!, { ...stories[2]!, estimate: '3' }], t).text,
    planningOne: summarise('Solo', cards, [stories[0]!], t).text,
    planningCsv: summaryCsv(session.rows, t),
    refinementText: refinementSummaryText('Backlog', refinementRows, t),
    refinementOne: refinementSummaryText('One', refinementRows.slice(0, 1), t),
    refinementCsv: refinementSummaryCsv(refinementRows, t),
    retrospectiveText: retrospectiveSummaryText(retrospective, t),
    retrospectiveMarkdown: retrospectiveSummaryMarkdown(retrospective, t),
    retrospectiveNamedText: retrospectiveSummaryText(emptyRetrospective('Sprint 47 Retrospective'), t),
    retrospectiveNamedMarkdown: retrospectiveSummaryMarkdown(emptyRetrospective('Sprint 48 Retrospektive'), t),
    healthCheckText: healthCheckSummaryText(healthCheck, t),
    healthCheckMarkdown: healthCheckSummaryMarkdown(healthCheck, t),
    healthCheckEmptyMarkdown: healthCheckSummaryMarkdown({ ...healthCheck, areas: [], actions: [] }, t),
    standupText: standupSummaryText(standup, t),
    standupEmptyText: standupSummaryText({ ...standup, day: '2026-03-02', people: [], blockers: [], actions: [] }, t),
  };
}

describe('the summaries and exports', () => {
  for (const locale of LOCALES) {
    test(`in ${locale} are as they were`, (t) => {
      t.assert.snapshot(everything(summaryTemplates(locale)));
    });
  }

  test('are in British English when no language is given', () => {
    const session = summarise('Sprint 12', cards, stories);
    const t = summaryTemplates('en-GB');
    assert.equal(session.text, summarise('Sprint 12', cards, stories, t).text);
    assert.equal(summaryCsv(session.rows), summaryCsv(session.rows, t));
    assert.equal(refinementSummaryText('B', refinementRows), refinementSummaryText('B', refinementRows, t));
    assert.equal(refinementSummaryCsv(refinementRows), refinementSummaryCsv(refinementRows, t));
    assert.equal(retrospectiveSummaryText(retrospective), retrospectiveSummaryText(retrospective, t));
    assert.equal(retrospectiveSummaryMarkdown(retrospective), retrospectiveSummaryMarkdown(retrospective, t));
    assert.equal(healthCheckSummaryText(healthCheck), healthCheckSummaryText(healthCheck, t));
    assert.equal(healthCheckSummaryMarkdown(healthCheck), healthCheckSummaryMarkdown(healthCheck, t));
    assert.equal(standupSummaryText(standup), standupSummaryText(standup, t));
    assert.equal(english, t);
  });

  test('write a German total with a decimal comma', () => {
    const estimated = [
      { ...stories[1]!, estimate: '0.5' },
      { ...stories[1]!, estimate: '2' },
    ];
    const { text } = summarise('Numbers', ['0.5', '1', '2'], estimated, summaryTemplates('de'));
    assert.match(text, /\nSumme: 2,5$/);
  });
});

describe('the CSV exports', () => {
  const lines = (csv: string) => csv.split('\r\n');

  for (const locale of LOCALES) {
    test(`in ${locale} differ from the English only in the header row, which has a name for every column`, () => {
      const t = summaryTemplates(locale);
      const rows = summarise('Sprint 12', cards, stories).rows;
      const exports = [
        [summaryCsv(rows), summaryCsv(rows, t)],
        [refinementSummaryCsv(refinementRows), refinementSummaryCsv(refinementRows, t)],
      ] as const;
      for (const [inEnglish, translated] of exports) {
        assert.ok(translated.startsWith('﻿'));
        assert.deepEqual(lines(translated).slice(1), lines(inEnglish).slice(1));
        assert.equal(lines(translated)[0]!.split(',').length, lines(inEnglish)[0]!.split(',').length);
      }
    });
  }
});

describe('the built-in names', () => {
  const webMessages = (locale: Locale, namespace: string) =>
    JSON.parse(
      readFileSync(path.join(import.meta.dirname, `../../../web/src/locales/${locale}/${namespace}.json`), 'utf8'),
    );

  test('are known for every built-in column, area and question, in every language', () => {
    const columns = RETRO_TEMPLATES.flatMap((template) => template.columns.map((column) => column.key)).sort();
    const areas = DEFAULT_HEALTH_AREAS.map((area) => area.name).sort();
    assert.deepEqual(Object.keys(HEALTH_AREA_KEYS).sort(), areas);
    for (const locale of LOCALES) {
      const { builtIn } = summaryTemplates(locale);
      assert.deepEqual(Object.keys(builtIn.retroColumns).sort(), columns);
      assert.equal(builtIn.standupQuestions.length, DEFAULT_STANDUP_QUESTIONS.length);
    }
  });

  test('are in English as they are stored', () => {
    const columns: Record<string, string> = summaryTemplates('en-GB').builtIn.retroColumns;
    const { builtIn } = summaryTemplates('en-GB');
    for (const template of RETRO_TEMPLATES) {
      for (const column of template.columns) assert.equal(columns[column.key], column.name);
    }
    for (const [name, key] of Object.entries(HEALTH_AREA_KEYS)) assert.equal(builtIn.healthAreas[key], name);
    assert.deepEqual(builtIn.standupQuestions, DEFAULT_STANDUP_QUESTIONS);
  });

  test('match what the web app shows in each language', () => {
    for (const locale of LOCALES) {
      const { builtIn } = summaryTemplates(locale);
      const columns = webMessages(locale, 'retrospectives').columns;
      for (const [key, name] of Object.entries(builtIn.retroColumns)) assert.equal(name, columns[key].name, key);
      const areas = webMessages(locale, 'health-checks').areas;
      for (const [key, name] of Object.entries(builtIn.healthAreas)) assert.equal(name, areas[key].name, key);
      const { yesterday, today, blockers } = webMessages(locale, 'standups').questions;
      assert.deepEqual(builtIn.standupQuestions, [yesterday, today, blockers]);
    }
  });
});
