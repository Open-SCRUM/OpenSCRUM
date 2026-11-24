// OpenSCRUM keeps descriptions as Markdown. Jira Cloud stores them in its
// document format (ADF), so sending a description back means turning the
// Markdown into ADF: the reverse of adf.ts, for what adf.ts writes and what
// people type. Paragraphs, headings, lists (nested, numbered and task lists),
// quotes, code, rules, tables, links and emphasis become their ADF nodes; the
// rest stays as text, so nothing written is lost. Jira Data Center's wiki
// markup is written from the same ADF (see wiki.ts).
// https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/

import { randomUUID } from 'node:crypto';
import type { AdfNode } from './adf.ts';

export type Mark = NonNullable<AdfNode['marks']>[number];

/** One block of a Markdown text: the ADF it becomes, and the Markdown it was written as. */
export type MarkdownBlock = { source: string; node: AdfNode };

/** An ADF document. */
export type AdfDocument = { type: 'doc'; version: 1; content: AdfNode[] };

/** A link target that may go into a document: web and email only. */
export const linkable = (url: string) => /^(https?:|mailto:)/i.test(url);

const PUNCTUATION = /[!-/:-@[-`{-~]/;

// ── Inline ──────────────────────────────────────────────────────────────────

/** Where the run of `char` starting at `at` ends. */
function runEnd(text: string, at: number, char: string) {
  let end = at;
  while (text[end] === char) end++;
  return end;
}

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isPunctuation = (char: string | undefined) => char !== undefined && PUNCTUATION.test(char);
const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

/** Whether a run of `*` or `_` from `start` to `end` can open emphasis. */
function canOpen(text: string, start: number, end: number) {
  const before = text[start - 1];
  const after = text[end];
  if (isSpace(after)) return false;
  const leftFlanking = !isPunctuation(after) || isSpace(before) || isPunctuation(before);
  // Underscores inside a word (snake_case) are not emphasis.
  return leftFlanking && (text[start] !== '_' || !isWordChar(before));
}

/** Whether a run of `*` or `_` from `start` to `end` can close emphasis. */
function canClose(text: string, start: number, end: number) {
  const before = text[start - 1];
  const after = text[end];
  if (isSpace(before)) return false;
  const rightFlanking = !isPunctuation(before) || isSpace(after) || isPunctuation(after);
  return rightFlanking && (text[start] !== '_' || !isWordChar(after));
}

/** Where a code span opened by the backticks from `at` to `end` closes, or -1. */
function codeSpanClose(text: string, at: number, end: number) {
  const length = end - at;
  for (let from = end; from < text.length; ) {
    const next = text.indexOf('`', from);
    if (next === -1) return -1;
    const close = runEnd(text, next, '`');
    if (close - next === length) return next;
    from = close;
  }
  return -1;
}

/** The index just past what starts at `at` and cannot hold a delimiter: an escape or a code span. */
function skipOpaque(text: string, at: number): number {
  if (text[at] === '\\') return at + 2;
  if (text[at] === '`') {
    const end = runEnd(text, at, '`');
    const close = codeSpanClose(text, at, end);
    return close === -1 ? end : close + (end - at);
  }
  return at + 1;
}

/** Where a run of `length` `char`s that closes emphasis starts, after `from`, or -1. */
function findCloser(text: string, from: number, char: string, length: number) {
  for (let at = from; at < text.length; ) {
    if (text[at] === char) {
      const end = runEnd(text, at, char);
      if (end - at >= length && canClose(text, at, end)) return end - length;
      at = end;
    } else {
      at = skipOpaque(text, at);
    }
  }
  return -1;
}

/** A link at `at` (its `[`): the text, where it goes, and where it ends. */
function linkAt(text: string, at: number): { label: string; url: string; end: number } | undefined {
  let depth = 0;
  let close = -1;
  for (let index = at; index < text.length; ) {
    const char = text[index];
    if (char === '[') depth++;
    else if (char === ']' && --depth === 0) {
      close = index;
      break;
    }
    index = char === '\\' || char === '`' ? skipOpaque(text, index) : index + 1;
  }
  if (close === -1 || text[close + 1] !== '(') return undefined;
  const rest = text.slice(close + 2);
  // <destination>, or one with no spaces and balanced brackets, then an optional "title".
  const angled = /^\s*<([^<>\n]*)>/.exec(rest);
  let url: string;
  let after: number;
  if (angled) {
    url = angled[1]!;
    after = angled[0].length;
  } else {
    let index = rest.search(/\S/);
    if (index === -1) return undefined;
    const start = index;
    let brackets = 0;
    for (; index < rest.length; index++) {
      const char = rest[index]!;
      if (char === '\\') index++;
      else if (char === '(') brackets++;
      else if (char === ')' && brackets-- === 0) break;
      else if (/\s/.test(char)) break;
    }
    url = rest.slice(start, index);
    after = index;
  }
  const title = /^\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')?\s*\)/.exec(rest.slice(after));
  if (!title) return undefined;
  return {
    label: text.slice(at + 1, close),
    url: url.replace(/\\([!-/:-@[-`{-~])/g, '$1'),
    end: close + 2 + after + title[0].length,
  };
}

/** Code can only be combined with a link in ADF. */
export const marksForCode = (marks: Mark[]) => [...marks.filter((mark) => mark.type === 'link'), { type: 'code' }];

/**
 * Inline Markdown as ADF inline nodes. `marks` are those of what the text sits
 * in, outermost first; each text node lists its marks innermost first, the
 * order adf.ts writes them back in.
 */
function inline(text: string, marks: Mark[] = []): AdfNode[] {
  const nodes: AdfNode[] = [];
  let buffer = '';
  const flush = () => {
    if (buffer) nodes.push(textNode(buffer, marks));
    buffer = '';
  };
  const lineBreak = () => {
    buffer = buffer.replace(/[ \t]+$/, '');
    flush();
    nodes.push({ type: 'hardBreak' });
  };

  for (let at = 0; at < text.length; ) {
    const char = text[at]!;
    const next = text[at + 1];

    if (char === '\\') {
      if (next === '\n') {
        lineBreak();
        at += 2;
      } else if (next !== undefined && PUNCTUATION.test(next)) {
        buffer += next;
        at += 2;
      } else {
        buffer += char;
        at++;
      }
      continue;
    }

    if (char === '\n') {
      // A line break, however it was written: people press Enter to start a new line.
      lineBreak();
      at++;
      while (text[at] === ' ' || text[at] === '\t') at++;
      continue;
    }

    if (char === '`') {
      const end = runEnd(text, at, '`');
      const close = codeSpanClose(text, at, end);
      if (close === -1) {
        buffer += text.slice(at, end);
        at = end;
        continue;
      }
      let code = text.slice(end, close).replace(/\n/g, ' ');
      if (code.length > 1 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
      flush();
      if (code) nodes.push(textNode(code, marksForCode(marks)));
      at = close + (end - at);
      continue;
    }

    if (char === '<') {
      const autolink = /^<((?:https?|mailto):[^\s<>]*)>/i.exec(text.slice(at));
      if (autolink) {
        flush();
        nodes.push({ type: 'inlineCard', attrs: { url: autolink[1] } });
        at += autolink[0].length;
        continue;
      }
    }

    if (char === '[' || (char === '!' && next === '[')) {
      const image = char === '!';
      const link = linkAt(text, image ? at + 1 : at);
      if (link) {
        flush();
        const label = link.label || (image ? link.url : '');
        const linkMarks = linkable(link.url) ? [...marks, { type: 'link', attrs: { href: link.url } }] : marks;
        nodes.push(...inline(label, linkMarks));
        at = link.end;
        continue;
      }
    }

    if (char === '*' || char === '_') {
      const end = runEnd(text, at, char);
      if (canOpen(text, at, end)) {
        const length = Math.min(3, end - at);
        const close = findCloser(text, at + length, char, length);
        if (close !== -1) {
          flush();
          buffer += text.slice(at, end - length);
          flush();
          const added: Mark[] =
            length === 3 ? [{ type: 'em' }, { type: 'strong' }] : [{ type: length === 2 ? 'strong' : 'em' }];
          nodes.push(...inline(text.slice(end, close), [...marks, ...added]));
          at = close + length;
          continue;
        }
      }
      buffer += text.slice(at, end);
      at = end;
      continue;
    }

    if (char === '~' && next === '~') {
      const close = text.indexOf('~~', at + 2);
      if (close > at + 2 && !isSpace(text[at + 2]) && !isSpace(text[close - 1])) {
        flush();
        nodes.push(...inline(text.slice(at + 2, close), [...marks, { type: 'strike' }]));
        at = close + 2;
        continue;
      }
    }

    buffer += char;
    at++;
  }
  flush();
  return merged(nodes);
}

/** A text node with `marks`, given outermost first. */
export function textNode(text: string, marks: Mark[]): AdfNode {
  // Innermost first, as adf.ts writes them back: a link is always the outermost.
  const ordered = [...marks].reverse().sort((a, b) => Number(a.type === 'link') - Number(b.type === 'link'));
  return ordered.length > 0 ? { type: 'text', text, marks: ordered } : { type: 'text', text };
}

/** Neighbouring text with the same marks, as one node. */
export function merged(nodes: AdfNode[]): AdfNode[] {
  const result: AdfNode[] = [];
  for (const node of nodes) {
    const last = result.at(-1);
    if (
      last?.type === 'text' &&
      node.type === 'text' &&
      JSON.stringify(last.marks ?? []) === JSON.stringify(node.marks ?? [])
    ) {
      result[result.length - 1] = { ...last, text: `${last.text}${node.text}` };
    } else {
      result.push(node);
    }
  }
  return result;
}

const paragraph = (text: string): AdfNode => {
  const content = inline(text);
  return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
};

// ── Blocks ──────────────────────────────────────────────────────────────────

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?=[ \t]|$)([ \t]*)(.*)$/;
const TABLE_DELIMITER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;

const blank = (line: string) => line.trim() === '';

/** The cells of a table row, split on the pipes that are not escaped. */
function cells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const found: string[] = [];
  let cell = '';
  for (let at = 0; at < row.length; at++) {
    if (row[at] === '\\' && row[at + 1] === '|') {
      cell += '|';
      at++;
    } else if (row[at] === '|') {
      found.push(cell.trim());
      cell = '';
    } else {
      cell += row[at];
    }
  }
  found.push(cell.trim());
  return found;
}

/** Whether `line` starts a block other than a paragraph, and so ends one. */
const startsBlock = (line: string) =>
  FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line);

/** Removes up to `width` columns of indentation. */
const dedent = (line: string, width: number) => line.replace(new RegExp(`^ {0,${width}}`), '');

type ListKind = { ordered: boolean; marker: string };

const kindOf = (marker: string): ListKind =>
  /\d/.test(marker) ? { ordered: true, marker: marker.slice(-1) } : { ordered: false, marker };

/**
 * Parses lines into blocks. Each block records which lines it came from, so
 * that `markdownBlocks` can give the Markdown it was written as.
 */
function parseBlocks(lines: string[]): { from: number; to: number; node: AdfNode }[] {
  const blocks: { from: number; to: number; node: AdfNode }[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    const from = at;
    if (blank(line)) {
      at++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence && !(fence[1]!.startsWith('`') && fence[2]!.includes('`'))) {
      const indent = line.length - line.trimStart().length;
      const marker = fence[1]!;
      const closing = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*$`);
      const code: string[] = [];
      at++;
      while (at < lines.length && !closing.test(lines[at]!)) code.push(dedent(lines[at++]!, indent));
      at++;
      const language = fence[2]!.trim().split(/\s/)[0]!.replace(/[^\w+-]/g, '');
      const text = code.join('\n');
      blocks.push({
        from,
        to: at,
        node: {
          type: 'codeBlock',
          ...(language && { attrs: { language } }),
          ...(text && { content: [{ type: 'text', text }] }),
        },
      });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const content = inline((heading[2] ?? '').trim());
      blocks.push({
        from,
        to: ++at,
        node: { type: 'heading', attrs: { level: heading[1]!.length }, ...(content.length > 0 && { content }) },
      });
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ from, to: ++at, node: { type: 'rule' } });
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (at < lines.length && QUOTE.test(lines[at]!)) inner.push(lines[at++]!.replace(QUOTE, ''));
      const content = fit(
        parseBlocks(inner).map((block) => block.node),
        new Set(['paragraph', 'bulletList', 'orderedList', 'codeBlock']),
      );
      blocks.push({ from, to: at, node: { type: 'blockquote', content } });
      continue;
    }

    if (line.includes('|') && at + 1 < lines.length && TABLE_DELIMITER.test(lines[at + 1]!) && lines[at + 1]!.includes('-')) {
      const header = cells(line);
      const rows: string[][] = [];
      at += 2;
      while (at < lines.length && !blank(lines[at]!) && lines[at]!.includes('|')) rows.push(cells(lines[at++]!));
      const row = (values: string[], type: string): AdfNode => ({
        type: 'tableRow',
        content: header.map((_, index) => ({ type, content: [paragraph(values[index] ?? '')] })),
      });
      blocks.push({
        from,
        to: at,
        node: { type: 'table', content: [row(header, 'tableHeader'), ...rows.map((values) => row(values, 'tableCell'))] },
      });
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item) {
      const list = parseList(lines, at);
      blocks.push({ from, to: list.end, node: list.node });
      at = list.end;
      continue;
    }

    // A paragraph: lines up to a blank one or the start of another block.
    const text: string[] = [line.trim()];
    at++;
    while (at < lines.length && !blank(lines[at]!)) {
      // An underline makes the lines above a heading, before it can be a rule.
      const setext = SETEXT.exec(lines[at]!);
      if (!setext && startsBlock(lines[at]!)) break;
      if (setext) {
        at++;
        const content = inline(text.join('\n'));
        blocks.push({
          from,
          to: at,
          node: { type: 'heading', attrs: { level: setext[1]!.startsWith('=') ? 1 : 2 }, ...(content.length > 0 && { content }) },
        });
        text.length = 0;
        break;
      }
      text.push(lines[at++]!.trim());
    }
    if (text.length > 0) blocks.push({ from, to: at, node: paragraph(text.join('\n')) });
  }
  return blocks;
}

/** A list starting at line `start`: its items, with what is inside them, and where it ends. */
function parseList(lines: string[], start: number): { node: AdfNode; end: number } {
  const first = LIST_ITEM.exec(lines[start]!)!;
  const kind = kindOf(first[2]!);
  const items: { lines: string[]; task: boolean | null }[] = [];
  let at = start;

  while (at < lines.length) {
    const match = LIST_ITEM.exec(lines[at]!);
    if (!match) break;
    const itemKind = kindOf(match[2]!);
    if (itemKind.ordered !== kind.ordered || itemKind.marker !== kind.marker) break;
    // Where the item's own content starts. More than four spaces after the
    // marker means the content is indented code, which starts after one.
    const spaces = match[3]!.length;
    const width = match[1]!.length + match[2]!.length + (spaces >= 1 && spaces <= 4 && match[4] ? spaces : 1);
    const body = [match[4]!];
    at++;
    let lastBlank = false;
    while (at < lines.length) {
      const next = lines[at]!;
      if (blank(next)) {
        body.push('');
        lastBlank = true;
        at++;
        continue;
      }
      const indent = next.length - next.trimStart().length;
      if (indent >= width) {
        body.push(next.slice(width));
      } else if (!lastBlank && !startsBlock(next)) {
        // A lazy continuation of the item's paragraph.
        body.push(next.trim());
      } else {
        break;
      }
      lastBlank = false;
      at++;
    }
    while (body.length > 0 && blank(body.at(-1)!)) body.pop();
    const task = kind.ordered ? null : /^\[([ xX])\](?:[ \t]+|$)/.exec(body[0] ?? '');
    if (task) body[0] = body[0]!.slice(task[0].length);
    items.push({ lines: body, task: task ? task[1] !== ' ' : null });
    // The list goes on with the next item, blank lines between or not.
    if (at >= lines.length || !LIST_ITEM.test(lines[at]!)) break;
  }
  // Blank lines after the last item belong to no one.
  let end = at;
  while (end > start && blank(lines[end - 1]!)) end--;

  const tasks = items.every((entry) => entry.task !== null);
  if (tasks) {
    const content: AdfNode[] = [];
    for (const entry of items) {
      const [lead, ...rest] = parseBlocks(entry.lines).map((block) => block.node);
      content.push({
        type: 'taskItem',
        attrs: { localId: randomUUID(), state: entry.task ? 'DONE' : 'TODO' },
        ...(lead?.type === 'paragraph' && lead.content && { content: lead.content }),
      });
      // A task list within a task holds its own tasks; anything else is kept as text.
      for (const node of lead?.type === 'paragraph' ? rest : [lead, ...rest].filter(Boolean) as AdfNode[]) {
        if (node.type === 'taskList') content.push(node);
        else content.push(...fit([node], new Set(['paragraph'])).map(toTask));
      }
    }
    return { node: { type: 'taskList', attrs: { localId: randomUUID() }, content }, end };
  }

  const order = kind.ordered ? Number(/\d+/.exec(first[2]!)![0]) : 1;
  return {
    node: {
      type: kind.ordered ? 'orderedList' : 'bulletList',
      ...(kind.ordered && order !== 1 && { attrs: { order } }),
      content: items.map((entry) => {
        // A task marker in a list that is not all tasks is kept as text.
        if (entry.task !== null) entry.lines[0] = `\\[${entry.task ? 'x' : ' '}\\] ${entry.lines[0]}`;
        const content = fit(
          parseBlocks(entry.lines).map((block) => block.node),
          new Set(['paragraph', 'bulletList', 'orderedList', 'codeBlock']),
        );
        // An item starts with a paragraph or code.
        if (content[0]?.type !== 'paragraph' && content[0]?.type !== 'codeBlock') content.unshift({ type: 'paragraph' });
        return { type: 'listItem', content };
      }),
    },
    end,
  };
}

export const toTask = (node: AdfNode): AdfNode => ({
  type: 'taskItem',
  attrs: { localId: randomUUID(), state: 'TODO' },
  ...(node.content && { content: node.content }),
});

/**
 * Blocks made to fit somewhere that allows only some kinds, as ADF requires:
 * a heading becomes a paragraph, a quote or table gives up what it holds, a
 * task list becomes paragraphs of its tasks, and a rule is left out.
 */
export function fit(nodes: AdfNode[], allowed: Set<string>): AdfNode[] {
  return nodes.flatMap((node): AdfNode[] => {
    if (allowed.has(node.type)) return [node];
    switch (node.type) {
      case 'heading':
      case 'taskItem':
        return fit([{ type: 'paragraph', ...(node.content && { content: node.content }) }], allowed);
      case 'rule':
        return [];
      case 'table':
      case 'tableRow':
      case 'tableHeader':
      case 'tableCell':
      case 'blockquote':
      case 'taskList':
      case 'listItem':
      case 'bulletList':
      case 'orderedList':
        return fit(node.content ?? [], allowed);
      default:
        return allowed.has('paragraph') ? [{ type: 'paragraph', content: [node] }] : [];
    }
  });
}

/** The lines of a Markdown text, with Windows line endings and tabs evened out. */
const linesOf = (markdown: string) =>
  markdown
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^\t+/, (tabs) => '    '.repeat(tabs.length)));

/** A Markdown text as ADF blocks, each with the Markdown it was written as. */
export function markdownBlocks(markdown: string | null): MarkdownBlock[] {
  if (!markdown) return [];
  const lines = linesOf(markdown);
  return parseBlocks(lines).map(({ from, to, node }) => ({
    source: lines.slice(from, to).join('\n').trim(),
    node,
  }));
}

/** A Markdown text as an ADF document. */
export function markdownToAdf(markdown: string | null): AdfDocument {
  return { type: 'doc', version: 1, content: markdownBlocks(markdown).map((block) => block.node) };
}

/**
 * The blocks of `fresh`, reusing what `old` had for each block whose Markdown
 * is unchanged. A tracker's description can hold what Markdown has no way to
 * write (an attachment, a mention), and is shown here as something close to
 * it; a block nobody changed is sent back as it was, so that is kept.
 */
export function keepUnchanged<Kept>(
  fresh: MarkdownBlock[],
  old: { markdown: string; value: Kept }[],
): ({ kept: Kept } | { node: AdfNode })[] {
  const used = new Set<number>();
  return fresh.map((block) => {
    const match = old.findIndex((entry, index) => !used.has(index) && entry.markdown === block.source);
    if (match === -1) return { node: block.node };
    used.add(match);
    return { kept: old[match]!.value };
  });
}
