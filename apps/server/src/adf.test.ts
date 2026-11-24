import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { adfToMarkdown, type AdfNode } from './trackers/adf.ts';
import { adfDescription, wikiDescription, withCriteria } from './trackers/description.ts';
import { markdownToAdf } from './trackers/markdown.ts';
import { adfToWiki, wikiToMarkdown } from './trackers/wiki.ts';

const doc = (...content: AdfNode[]) => ({ type: 'doc', version: 1, content });
const p = (...content: AdfNode[]): AdfNode => ({ type: 'paragraph', content });
const text = (value: string, ...marks: AdfNode['marks'] & object): AdfNode => ({
  type: 'text',
  text: value,
  ...(marks.length > 0 && { marks }),
});
const item = (...content: AdfNode[]): AdfNode => ({ type: 'listItem', content });

describe('Jira descriptions as Markdown', () => {
  test('paragraphs, headings and inline formatting', () => {
    assert.equal(
      adfToMarkdown(
        doc(
          { type: 'heading', attrs: { level: 2 }, content: [text('Why')] },
          p(
            text('Users '),
            text('must', { type: 'strong' }),
            text(' be able to '),
            text('reset', { type: 'em' }),
            text(' it.'),
            { type: 'hardBreak' },
            text('See '),
            text('the spec', { type: 'link', attrs: { href: 'https://example.com/spec' } }),
            text(' and run '),
            text('npm test', { type: 'code' }),
          ),
        ),
      ),
      '## Why\n\nUsers **must** be able to _reset_ it\\.\\\nSee [the spec](https://example.com/spec) and run `npm test`',
    );
  });

  test('text that looks like Markdown stays as text', () => {
    assert.equal(
      adfToMarkdown(doc(p(text('# not a heading *or* [a](javascript:alert(1)) <b>')))),
      '\\# not a heading \\*or\\* \\[a\\]\\(javascript:alert\\(1\\)\\) \\<b\\>',
    );
  });

  test('links that are not web or email addresses are dropped', () => {
    assert.equal(
      adfToMarkdown(doc(p(text('click', { type: 'link', attrs: { href: 'javascript:alert(1)' } })))),
      'click',
    );
  });

  test('lists, including nested and task lists', () => {
    assert.equal(
      adfToMarkdown(
        doc(
          {
            type: 'bulletList',
            content: [
              item(p(text('One')), { type: 'orderedList', content: [item(p(text('Nested')))] }),
              item(p(text('Two'))),
            ],
          },
          { type: 'orderedList', attrs: { order: 3 }, content: [item(p(text('Third')))] },
          {
            type: 'taskList',
            content: [
              { type: 'taskItem', attrs: { state: 'DONE' }, content: [text('Done')] },
              { type: 'taskItem', attrs: { state: 'TODO' }, content: [text('To do')] },
            ],
          },
        ),
      ),
      '- One\n\n  1. Nested\n- Two\n\n3. Third\n\n- [x] Done\n- [ ] To do',
    );
  });

  test('code blocks keep their text exactly', () => {
    assert.equal(
      adfToMarkdown(
        doc({
          type: 'codeBlock',
          attrs: { language: 'ts' },
          content: [{ type: 'text', text: 'const a = `x` * 2;\n```' }],
        }),
      ),
      '````ts\nconst a = `x` * 2;\n```\n````',
    );
  });

  test('quotes, panels, rules and tables', () => {
    assert.equal(
      adfToMarkdown(
        doc(
          { type: 'panel', attrs: { panelType: 'info' }, content: [p(text('Note'))] },
          { type: 'rule' },
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  { type: 'tableHeader', content: [p(text('Field'))] },
                  { type: 'tableHeader', content: [p(text('Rule'))] },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  { type: 'tableCell', content: [p(text('Email'))] },
                  { type: 'tableCell', content: [p(text('a|b '), text('x|y', { type: 'code' }))] },
                ],
              },
            ],
          },
        ),
      ),
      '> Note\n\n---\n\n| Field | Rule |\n| --- | --- |\n| Email | a\\|b `x\\|y` |',
    );
  });

  test('attachments link to the issue rather than being shown', () => {
    const media = { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'x', type: 'file' } }] };
    assert.equal(
      adfToMarkdown(doc(media), 'https://acme.atlassian.net/browse/WEB-1'),
      '[Attachment: open in Jira](https://acme.atlassian.net/browse/WEB-1)',
    );
  });

  test('mentions, cards and unknown nodes keep their text', () => {
    assert.equal(
      adfToMarkdown(
        doc(
          p(
            { type: 'mention', attrs: { text: '@Ada' } },
            text(' see '),
            { type: 'inlineCard', attrs: { url: 'https://example.com/x' } },
          ),
          { type: 'somethingNew', content: [p(text('Still here'))] },
        ),
      ),
      '@Ada see <https://example.com/x>\n\nStill here',
    );
  });

  test('an empty or missing description is null', () => {
    assert.equal(adfToMarkdown(null), null);
    assert.equal(adfToMarkdown(doc()), null);
    assert.equal(adfToMarkdown(doc(p())), null);
  });
});

/** A document with the ids Jira gives task lists left out, which differ each time. */
const withoutIds = (node: unknown): unknown =>
  JSON.parse(JSON.stringify(node, (key, value) => (key === 'localId' ? undefined : value)));

/** A story's description as Jira Cloud might hold it: everything adf.ts reads back as it was. */
const story = doc(
  { type: 'heading', attrs: { level: 2 }, content: [text('Why')] },
  p(
    text('Users '),
    text('must', { type: 'strong' }),
    text(' be able to '),
    text('reset', { type: 'em' }),
    text(' it, '),
    text('not', { type: 'strike' }),
    text(' quickly.'),
    { type: 'hardBreak' },
    text('See '),
    text('the spec', { type: 'link', attrs: { href: 'https://example.com/spec' } }),
    text(', run '),
    text('npm test', { type: 'code' }),
    text(' and '),
    { type: 'inlineCard', attrs: { url: 'https://example.com/x' } },
    text('.'),
  ),
  {
    type: 'bulletList',
    content: [
      item(p(text('One')), { type: 'orderedList', content: [item(p(text('Nested')))] }),
      item(p(text('Two '), text('bold link', { type: 'strong' }, { type: 'link', attrs: { href: 'https://example.com' } }))),
    ],
  },
  { type: 'orderedList', attrs: { order: 3 }, content: [item(p(text('Third')))] },
  {
    type: 'taskList',
    attrs: { localId: 'list' },
    content: [
      { type: 'taskItem', attrs: { localId: 'one', state: 'DONE' }, content: [text('Done')] },
      { type: 'taskItem', attrs: { localId: 'two', state: 'TODO' }, content: [text('To do: 2 * 3 = 6, snake_case')] },
    ],
  },
  { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const a = `x` * 2;\n\n# not a heading' }] },
  { type: 'blockquote', content: [p(text('Quoted'))] },
  { type: 'rule' },
  {
    type: 'table',
    content: [
      { type: 'tableRow', content: [{ type: 'tableHeader', content: [p(text('Field'))] }, { type: 'tableHeader', content: [p(text('Rule'))] }] },
      { type: 'tableRow', content: [{ type: 'tableCell', content: [p(text('Email'))] }, { type: 'tableCell', content: [p(text('a|b'))] }] },
    ],
  },
);

describe('Markdown as Jira Cloud descriptions', () => {
  test('paragraphs, headings and inline formatting', () => {
    assert.deepEqual(
      markdownToAdf('## Why\n\nUsers **must** be _able_ to ~~not~~ [reset](https://example.com/r) it with `npm test`\\.\\\nNext line').content,
      [
        { type: 'heading', attrs: { level: 2 }, content: [text('Why')] },
        p(
          text('Users '),
          text('must', { type: 'strong' }),
          text(' be '),
          text('able', { type: 'em' }),
          text(' to '),
          text('not', { type: 'strike' }),
          text(' '),
          text('reset', { type: 'link', attrs: { href: 'https://example.com/r' } }),
          text(' it with '),
          text('npm test', { type: 'code' }),
          text('.'),
          { type: 'hardBreak' },
          text('Next line'),
        ),
      ],
    );
  });

  test('lists, task lists, code, quotes, rules and tables', () => {
    assert.deepEqual(
      withoutIds(
        markdownToAdf(
          '- One\n  1. Nested\n- Two\n\n3. Third\n\n- [x] Done\n- [ ] To do\n\n```js\nconst a = 1;\n```\n\n> Quoted\n\n---\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
        ).content,
      ),
      [
        {
          type: 'bulletList',
          content: [
            item(p(text('One')), { type: 'orderedList', content: [item(p(text('Nested')))] }),
            item(p(text('Two'))),
          ],
        },
        { type: 'orderedList', attrs: { order: 3 }, content: [item(p(text('Third')))] },
        {
          type: 'taskList',
          attrs: {},
          content: [
            { type: 'taskItem', attrs: { state: 'DONE' }, content: [text('Done')] },
            { type: 'taskItem', attrs: { state: 'TODO' }, content: [text('To do')] },
          ],
        },
        { type: 'codeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: 'const a = 1;' }] },
        { type: 'blockquote', content: [p(text('Quoted'))] },
        { type: 'rule' },
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableHeader', content: [p(text('A'))] }, { type: 'tableHeader', content: [p(text('B'))] }] },
            { type: 'tableRow', content: [{ type: 'tableCell', content: [p(text('1'))] }, { type: 'tableCell', content: [p(text('2'))] }] },
          ],
        },
      ],
    );
  });

  test('what is not formatting stays as text, and only web and email links are kept', () => {
    assert.deepEqual(markdownToAdf('2 * 3 * 4, snake_case_name and [a](javascript:alert(1))').content, [
      p(text('2 * 3 * 4, snake_case_name and a')),
    ]);
    // A heading in a quote, which ADF does not allow, becomes a paragraph.
    assert.deepEqual(markdownToAdf('> # Title').content, [{ type: 'blockquote', content: [p(text('Title'))] }]);
    // Code can only be a link as well, in ADF.
    assert.deepEqual(markdownToAdf('**`x`**').content, [p(text('x', { type: 'code' }))]);
    assert.deepEqual(markdownToAdf(null).content, []);
  });

  test('read, converted, written and read back, a description is the same', () => {
    const read = adfToMarkdown(story)!;
    const written = markdownToAdf(read);
    assert.equal(adfToMarkdown(written), read);
    assert.deepEqual(withoutIds(written.content), withoutIds(story.content));
  });

  test('blocks nobody changed are sent back as they were, keeping what Markdown cannot hold', () => {
    const issue = 'https://acme.atlassian.net/browse/WEB-1';
    const media = { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'x', type: 'file' } }] };
    const mention = p(text('Ask '), { type: 'mention', attrs: { id: 'a-1', text: '@Ada' } });
    const previous = doc(p(text('First.')), media, mention);
    const read = adfToMarkdown(previous, issue)!;
    const written = adfDescription(read.replace('First\\.', 'First, changed\\.'), previous, issue);
    assert.deepEqual(written.content, [p(text('First, changed.')), media, mention]);
    // Deleted here, it is gone there too.
    assert.deepEqual(adfDescription('First\\.', previous, issue).content, [p(text('First.'))]);
  });
});

describe('Jira Data Center wiki markup', () => {
  test('reads as Markdown', () => {
    assert.equal(
      wikiToMarkdown(
        'h1. Title\r\nSome *bold*, _italic_, -struck-, {{code}} and [a link|https://example.com] or [https://example.com/x].\r\n' +
          'A second line, \\*not bold\\*.\r\n\r\n* One\r\n** Nested\r\n# First\r\n\r\n* \\[x\\] Done\r\n* \\[ \\] To do\r\n\r\n' +
          '{code:java}\r\nint a = 1;\r\n{code}\r\n\r\nbq. Quoted\r\n\r\n----\r\n\r\n||Field||Rule||\r\n|Email|[a|https://e.com]|\r\n\r\n' +
          '[~ada] !shot.png! {color:red}red{color}',
      ),
      '# Title\n\nSome **bold**, _italic_, ~~struck~~, `code` and [a link](https://example.com) or <https://example.com/x>\\.\\\n' +
        'A second line, \\*not bold\\*\\.\n\n- One\n\n  - Nested\n\n1. First\n\n- [x] Done\n- [ ] To do\n\n' +
        '```java\nint a = 1;\n```\n\n> Quoted\n\n---\n\n| Field | Rule |\n| --- | --- |\n| Email | [a](https://e.com) |\n\n' +
        '\\[\\~ada\\] \\!shot\\.png\\! \\{color:red\\}red\\{color\\}',
    );
    assert.equal(wikiToMarkdown('   '), null);
    assert.equal(wikiToMarkdown(null), null);
  });

  test('Markdown is written as wiki markup', () => {
    assert.equal(
      adfToWiki(
        markdownToAdf(
          '## Why\n\nUsers **must** be _able_ to ~~not~~ [reset](https://example.com/r) it with `npm test`\\.\\\n\\- not a list, 2 * 3\n\n' +
            '- One\n  1. Nested\n- [x] Not a task, in a list of others\n\nThen:\n\n- [x] Done\n- [ ] To do\n\n```js\nconst a = 1;\n```\n\n> Quoted\n\n---\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
        ).content,
      ),
      'h2. Why\n\nUsers *must* be _able_ to -not- [reset|https://example.com/r] it with {{npm test}}.\n\\- not a list, 2 \\* 3\n\n' +
        '* One\n*# Nested\n* \\[x\\] Not a task, in a list of others\n\nThen:\n\n* \\[x\\] Done\n* \\[ \\] To do\n\n{code:js}\nconst a = 1;\n{code}\n\n{quote}\nQuoted\n{quote}\n\n----\n\n||A||B||\n|1|2|',
    );
    // Mentions, attachments, issue links and images still work; a backslash stays one.
    assert.equal(
      adfToWiki(markdownToAdf('Ask \\[~ada\\] about \\[PAY\\-12\\], see \\!shot\\.png\\! in C:\\\\Temp\\\\\\*').content),
      'Ask [~ada] about [PAY-12], see !shot.png! in C:\\Temp&#92;\\*',
    );
  });

  test('read, converted, written and read back, a description is the same', () => {
    const read = adfToMarkdown(story)!;
    const wiki = adfToWiki(markdownToAdf(read).content);
    // Except that wiki markup cannot start a numbered list at 3.
    assert.equal(wikiToMarkdown(wiki), read.replace('3. Third', '1. Third'));
    // And from wiki markup itself.
    const original = 'h2. Why\n\nThey expire in *May*, see [the runbook|https://wiki.example.com/c].\n\n* \\[x\\] Alert\n* \\[ \\] Renew';
    const markdown = wikiToMarkdown(original)!;
    assert.equal(wikiToMarkdown(adfToWiki(markdownToAdf(markdown).content)), markdown);
  });

  test('blocks nobody changed are sent back as they were written', () => {
    const previous = 'h2. Why\nThey expire in *May*.\n\n!expiry.png|thumbnail!\n\n{color:red}Careful{color}';
    const read = wikiToMarkdown(previous)!;
    assert.equal(
      wikiDescription(read.replace('**May**', '**June**'), previous),
      'h2. Why\n\nThey expire in *June*.\n\n!expiry.png|thumbnail!\n\n{color:red}Careful{color}',
    );
  });
});

describe('acceptance criteria in a description', () => {
  const criteria = [
    { text: 'Works on mobile.', done: true },
    { text: 'Has  tests', done: false },
  ];

  test('are added as a section of their own, a heading and a checklist', () => {
    assert.equal(
      withCriteria('Intro.', criteria),
      'Intro.\n\n## Acceptance criteria\n\n- [x] Works on mobile\\.\n- [ ] Has tests',
    );
    assert.equal(withCriteria(null, criteria), '## Acceptance criteria\n\n- [x] Works on mobile\\.\n- [ ] Has tests');
  });

  test('replace the section when written again, leaving the rest as it was', () => {
    const description = 'Intro.\n\n### Acceptance Criteria\n\n- [ ] Old\n\nMore of the old section.\n\n```\n# Acceptance criteria\n```\n\n## Notes\n\nKeep *this*.';
    assert.equal(
      withCriteria(description, criteria),
      'Intro.\n\n## Acceptance criteria\n\n- [x] Works on mobile\\.\n- [ ] Has tests\n\n## Notes\n\nKeep *this*.',
    );
    const once = withCriteria('Intro.', criteria);
    assert.equal(withCriteria(once, criteria), once);
  });

  test('without any criteria, the description is left alone', () => {
    assert.equal(withCriteria('Intro.\n\n## Acceptance criteria\n\n- [ ] From before', []), 'Intro.\n\n## Acceptance criteria\n\n- [ ] From before');
    assert.equal(withCriteria(null, []), null);
  });
});
