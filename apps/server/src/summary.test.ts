import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  csvField,
  roundsOf,
  summarise,
  summaryCsv,
  summaryDetails,
  summarySections,
  reportWords,
  votesRange,
  type SummaryStory,
} from './summary.ts';

const story = (extra: Partial<SummaryStory> = {}): SummaryStory => ({
  title: 'Login page',
  source: null,
  key: null,
  url: null,
  estimate: null,
  revotes: 0,
  revealed: false,
  votes: [],
  ...extra,
});

const fibonacci = ['0', '1', '2', '3', '5', '8', '13', '21'];

describe('counting rounds', () => {
  test('a story nobody revealed has none; each vote again adds one', () => {
    assert.equal(roundsOf({ revotes: 0, revealed: false }), 0);
    assert.equal(roundsOf({ revotes: 0, revealed: true }), 1);
    assert.equal(roundsOf({ revotes: 2, revealed: true }), 3);
    assert.equal(roundsOf({ revotes: 1, revealed: false }), 1);
  });
});

describe('the range of votes', () => {
  test('numbers are compared as numbers, not as text', () => {
    assert.deepEqual(votesRange(['13', '3', '5'], fibonacci), {
      lowest: '3',
      highest: '13',
    });
  });

  test('? and the break card are left out', () => {
    assert.deepEqual(votesRange(['?', '5', '☕'], fibonacci), {
      lowest: '5',
      highest: '5',
    });
    assert.deepEqual(votesRange(['?'], fibonacci), {
      lowest: null,
      highest: null,
    });
  });

  test('other cards go in the order of the deck', () => {
    assert.deepEqual(votesRange(['L', 'S', 'M'], ['S', 'M', 'L']), {
      lowest: 'S',
      highest: 'L',
    });
  });
});

describe('the summary', () => {
  const summary = summarise('Sprint 12', fibonacci, [
    story({
      title: 'Login page',
      source: 'jira',
      key: 'WEB-1',
      url: 'https://acme.atlassian.net/browse/WEB-1',
      estimate: '5',
      revotes: 1,
      revealed: true,
      votes: ['8', '3', '5'],
    }),
    story({
      title: 'Password reset',
      estimate: '3',
      revealed: true,
      votes: ['3', '3'],
    }),
    story({ title: 'Profile' }),
  ]);

  test('counts rounds, finds the range and adds up the estimates', () => {
    assert.deepEqual(
      summary.rows.map((row) => [row.rounds, row.lowest, row.highest, row.votes]),
      [
        [2, '3', '8', ['3', '5', '8']],
        [1, '3', '3', ['3', '3']],
        [0, null, null, []],
      ],
    );
    assert.equal(summary.total, 8);
    assert.deepEqual(summary.unestimated, ['Profile']);
  });

  test('the text is plain, with links written out', () => {
    assert.equal(
      summary.text,
      [
        'Sprint 12 – estimates',
        '',
        '• WEB-1 Login page: 5 · votes 3–8 · 2 rounds',
        '  https://acme.atlassian.net/browse/WEB-1',
        '• Password reset: 3 · everyone 3 · 1 round',
        '• Profile: no estimate',
        '',
        '2 of 3 stories estimated',
        'Total: 8',
        'Still without an estimate: Profile',
      ].join('\n'),
    );
  });

  test('words have no total', () => {
    const sizes = summarise('Sizes', ['S', 'M'], [story({ estimate: 'M' })]);
    assert.equal(sizes.total, null);
    assert.ok(!sizes.text.includes('Total'));
  });
});

describe('the CSV', () => {
  test('fields with commas, quotes or line breaks are quoted', () => {
    assert.equal(csvField('plain'), 'plain');
    assert.equal(csvField('a, b'), '"a, b"');
    assert.equal(csvField('say "hi"'), '"say ""hi"""');
    assert.equal(csvField('two\nlines'), '"two\nlines"');
  });

  test('values a spreadsheet would run as a formula are escaped', () => {
    for (const value of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) {
      assert.ok(csvField(value).replace(/^"/, '').startsWith("'"), JSON.stringify(value));
    }
    assert.equal(csvField('=HYPERLINK("http://evil","x")'), `"'=HYPERLINK(""http://evil"",""x"")"`);
    assert.equal(csvField('a=b'), 'a=b');
  });

  test('starts with a byte order mark and uses CRLF', () => {
    const csv = summaryCsv(
      summarise('S', fibonacci, [
        story({
          title: 'Café, “crème”',
          source: 'linear',
          key: 'ENG-2',
          url: 'https://linear.app/x/issue/ENG-2',
          estimate: '5',
          revealed: true,
          votes: ['5', '3'],
        }),
      ]).rows,
    );
    assert.equal(csv.charCodeAt(0), 0xfeff);
    assert.equal(
      csv.slice(1),
      'Title,Tracker,Key,URL,Estimate,Rounds,Votes\r\n' +
        '"Café, “crème”",Linear,ENG-2,https://linear.app/x/issue/ENG-2,5,1,3 5\r\n',
    );
  });
});

describe('a summary as a document', () => {
  test('a heading with its lines, bullets and indented lines kept apart', () => {
    const { title, sections } = summarySections(
      [
        'Sprint 12 – retrospective',
        '',
        'Went well',
        '• Pairing helped (1 vote)',
        '• Slow pipeline (2 votes)',
        '    – Builds were slow',
        '    – Deploys were slow (To improve)',
        '',
        'Ideas',
        '  (no cards)',
        '',
        'Blockers:',
        '• Staging is down (Sam)',
      ].join('\n'),
    );
    assert.equal(title, 'Sprint 12 – retrospective');
    assert.deepEqual(sections, [
      {
        heading: 'Went well',
        lines: [
          { depth: 0, bullet: true, text: 'Pairing helped (1 vote)' },
          { depth: 0, bullet: true, text: 'Slow pipeline (2 votes)' },
          { depth: 2, bullet: true, text: 'Builds were slow' },
          { depth: 2, bullet: true, text: 'Deploys were slow (To improve)' },
        ],
      },
      { heading: 'Ideas', lines: [{ depth: 1, bullet: false, text: '(no cards)' }] },
      // A stand-up writes its headings with a colon.
      { heading: 'Blockers', lines: [{ depth: 0, bullet: true, text: 'Staging is down (Sam)' }] },
    ]);
  });

  test('a list without a heading, and lines on their own, as planning poker writes them', () => {
    const { text } = summarise('Sprint 12', fibonacci, [
      story({
        key: 'WEB-1',
        url: 'https://acme.atlassian.net/browse/WEB-1',
        estimate: '5',
        revotes: 1,
        revealed: true,
        votes: ['8', '3', '5'],
      }),
      story({ title: 'Password reset', estimate: '3', revealed: true, votes: ['3', '3'] }),
      story({ title: 'Profile' }),
    ]);
    const { sections } = summarySections(text);
    assert.deepEqual(sections, [
      {
        heading: null,
        lines: [
          { depth: 0, bullet: true, text: 'WEB-1 Login page: 5 · votes 3–8 · 2 rounds' },
          { depth: 1, bullet: false, text: 'https://acme.atlassian.net/browse/WEB-1' },
          { depth: 0, bullet: true, text: 'Password reset: 3 · everyone 3 · 1 round' },
          { depth: 0, bullet: true, text: 'Profile: no estimate' },
        ],
      },
      {
        heading: null,
        lines: [
          { depth: 0, bullet: false, text: '2 of 3 stories estimated' },
          { depth: 0, bullet: false, text: 'Total: 8' },
          { depth: 0, bullet: false, text: 'Still without an estimate: Profile' },
        ],
      },
    ]);
  });

  test('a stand-up: each person is a heading over their answers, which may run over lines', () => {
    const { sections } = summarySections(
      ['Daily – stand-up, Friday 21 November 2025', '', 'Alex', '  Yesterday: Fixed login', '    and the reset page', '  • WEB-1 Login (https://x)'].join('\n'),
    );
    assert.deepEqual(sections, [
      {
        heading: 'Alex',
        lines: [
          { depth: 1, bullet: false, text: 'Yesterday: Fixed login' },
          { depth: 2, bullet: false, text: 'and the reset page' },
          { depth: 1, bullet: true, text: 'WEB-1 Login (https://x)' },
        ],
      },
    ]);
  });

  test('what is known about the meeting, in its language', () => {
    const at = new Date('2026-11-26T10:00:00Z');
    assert.deepEqual(summaryDetails({ team: 'Web', date: at, participants: 1 }, 'en-GB'), [
      'Team: Web',
      'Date: 26 November 2026',
      '1 participant',
    ]);
    assert.deepEqual(summaryDetails({ team: null, date: '2026-11-26', participants: 4 }, 'de'), [
      'Datum: 26. November 2026',
      '4 Teilnehmer:innen',
    ]);
    assert.equal(reportWords('de').page(2, 3), 'Seite 2 von 3');
  });
});
