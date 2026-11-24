// Jira Data Center descriptions are wiki markup (or plain text, which reads
// the same way). OpenSCRUM keeps every description as Markdown, so a Data
// Center one is read into the same document tree as Jira Cloud's (ADF) and
// written out as Markdown by adf.ts; sending one back writes that tree as wiki
// markup. Headings, paragraphs, lists, task lists (as "[x]" items), quotes,
// panels, code, rules, tables, links and emphasis are understood both ways.
// Anything else is kept as its text, so nothing written in Jira is dropped.
// https://jira.atlassian.com/secure/WikiRendererHelpAction.jspa?section=all

import { adfToMarkdown, type AdfNode } from './adf.ts';
import { fit, linkable, merged, textNode, toTask, type Mark } from './markdown.ts';
import { randomUUID } from 'node:crypto';

/** One block of a wiki text: the document node it reads as, and the wiki markup it was written as. */
export type WikiBlock = { source: string; node: AdfNode };

// ── Reading ─────────────────────────────────────────────────────────────────

/** What a backslash escapes, in what Jira writes and in what `adfToWiki` writes. */
const ESCAPABLE = /[\\*_\-+^~?{}[\]|!#.]/;

const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

const EMPHASIS: Record<string, Mark> = {
  '*': { type: 'strong' },
  _: { type: 'em' },
  '-': { type: 'strike' },
  '+': { type: 'underline' },
  '^': { type: 'subsup', attrs: { type: 'sup' } },
  '~': { type: 'subsup', attrs: { type: 'sub' } },
};

/** Where emphasis opened by `delimiter` at `at` closes on this line, or -1. */
function closingOf(text: string, at: number, delimiter: string) {
  for (let index = at + delimiter.length + 1; index < text.length; index++) {
    if (text[index] === '\\') {
      index++;
      continue;
    }
    if (
      text.startsWith(delimiter, index) &&
      !/\s/.test(text[index - 1]!) &&
      !isWordChar(text[index + delimiter.length])
    ) {
      return index;
    }
  }
  return -1;
}

/** Wiki inline markup as document inline nodes. `marks` are those of what the text sits in, outermost first. */
function inlineWiki(text: string, marks: Mark[] = []): AdfNode[] {
  const nodes: AdfNode[] = [];
  let buffer = '';
  const flush = () => {
    if (buffer) nodes.push(textNode(buffer, marks));
    buffer = '';
  };

  for (let at = 0; at < text.length; ) {
    const char = text[at]!;
    const next = text[at + 1];

    if (char === '\\') {
      if (next === '\\') {
        // A forced line break.
        buffer = buffer.replace(/[ \t]+$/, '');
        flush();
        nodes.push({ type: 'hardBreak' });
        at += 2;
        while (text[at] === ' ') at++;
      } else if (next !== undefined && ESCAPABLE.test(next)) {
        buffer += next;
        at += 2;
      } else {
        buffer += char;
        at++;
      }
      continue;
    }

    if (text.startsWith('&#92;', at)) {
      buffer += '\\';
      at += 5;
      continue;
    }

    if (text.startsWith('{{', at)) {
      const close = text.indexOf('}}', at + 2);
      if (close > at + 2) {
        flush();
        const code = text.slice(at + 2, close).replace(/\\([\\*_\-+^~?{}[\]|!#.])/g, '$1');
        nodes.push(textNode(code, [...marks.filter((mark) => mark.type === 'link'), { type: 'code' }]));
        at = close + 2;
        continue;
      }
    }

    if (char === '[') {
      let close = -1;
      for (let index = at + 1; index < text.length; index++) {
        if (text[index] === '\\') index++;
        else if (text[index] === ']') {
          close = index;
          break;
        }
      }
      if (close !== -1) {
        const inner = text.slice(at + 1, close);
        const parts = inner.split('|');
        const url = (parts.length > 1 ? parts[1]! : parts[0]!).trim();
        if (linkable(url)) {
          flush();
          // A bare address, [https://…], is a card, as Markdown's <https://…> is.
          if (parts.length > 1) nodes.push(...inlineWiki(parts[0]!, [...marks, { type: 'link', attrs: { href: url } }]));
          else nodes.push({ type: 'inlineCard', attrs: { url } });
        } else {
          // A mention ([~name]), an attachment ([^file]), an issue ([KEY-1]) and the like: kept as written.
          buffer += `[${inner}]`;
        }
        at = close + 1;
        continue;
      }
    }

    const delimiter = text.startsWith('??', at) ? '??' : char in EMPHASIS ? char : null;
    if (
      delimiter &&
      !isWordChar(text[at - 1]) &&
      text[at + delimiter.length] !== undefined &&
      !/\s/.test(text[at + delimiter.length]!) &&
      text[at + delimiter.length] !== delimiter[0]
    ) {
      const close = closingOf(text, at, delimiter);
      if (close !== -1) {
        flush();
        const mark = delimiter === '??' ? { type: 'em' } : EMPHASIS[delimiter]!;
        nodes.push(...inlineWiki(text.slice(at + delimiter.length, close), [...marks, mark]));
        at = close + delimiter.length;
        continue;
      }
    }

    buffer += char;
    at++;
  }
  flush();
  return merged(nodes);
}

/** A paragraph of lines, each line break kept, as wiki markup shows it. */
function wikiParagraph(lines: string[]): AdfNode {
  const content = merged(lines.flatMap((line, index) => [...(index > 0 ? [{ type: 'hardBreak' }] : []), ...inlineWiki(line.trim())]));
  return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
}

const MACRO = /^\s*\{(code|noformat|quote|panel)(?::([^}]*))?\}(.*)$/i;
const HEADING = /^\s*h([1-6])\.\s+(.*)$/;
const QUOTE_LINE = /^\s*bq\.\s+(.*)$/;
const RULE = /^\s*-{4,}\s*$/;
const LIST_ITEM = /^\s*([*#]+|-)\s+(.*)$/;
const TABLE_ROW = /^\s*\|/;

const startsBlock = (line: string) =>
  MACRO.test(line) || HEADING.test(line) || QUOTE_LINE.test(line) || RULE.test(line) || LIST_ITEM.test(line) || TABLE_ROW.test(line);

/** The language of a {code} macro: its first parameter, or language=. */
function languageOf(parameters: string | undefined) {
  const parts = (parameters ?? '').split('|').map((part) => part.trim());
  const named = parts.find((part) => /^language=/i.test(part));
  const language = named ? named.slice(9) : parts.find((part) => part && !part.includes('='));
  return (language ?? '').replace(/[^\w+-]/g, '');
}

/** The cells of a table row: `||` before a header cell, `|` before an ordinary one. */
function tableCells(line: string): { header: boolean; text: string }[] {
  const row = line.trim();
  const found: { header: boolean; text: string }[] = [];
  let at = 0;
  while (at < row.length && row[at] === '|') {
    const header = row[at + 1] === '|';
    at += header ? 2 : 1;
    let text = '';
    while (at < row.length && row[at] !== '|') {
      if (row[at] === '\\') {
        text += row.slice(at, at + 2);
        at += 2;
        continue;
      }
      // A link's own | is not a new cell.
      if (row[at] === '[') {
        const close = row.indexOf(']', at);
        if (close !== -1) {
          text += row.slice(at, close + 1);
          at = close + 1;
          continue;
        }
      }
      text += row[at++];
    }
    found.push({ header, text: text.trim() });
  }
  // The delimiter at the end of the row starts no cell.
  if (found.length > 0 && found.at(-1)!.text === '') found.pop();
  return found;
}

type ListLine = { markers: string; text: string };

/** The list that starts at `items[at]`, at `depth`, and the index of the item after it. */
function buildList(items: ListLine[], at: number, depth: number): { node: AdfNode; next: number } {
  const ordered = items[at]!.markers.length >= depth && items[at]!.markers[depth - 1] === '#';
  const entries: { text: string; task: boolean | null; children: AdfNode[] }[] = [];
  while (at < items.length && items[at]!.markers.length >= depth) {
    const item = items[at]!;
    if (item.markers.length === depth) {
      // A different kind of list at the same depth is a list of its own.
      if (entries.length > 0 && (item.markers[depth - 1] === '#') !== ordered) break;
      const task = ordered ? null : /^\\\[([ xX])\\\](?:\s+|$)/.exec(item.text);
      entries.push({
        text: task ? item.text.slice(task[0].length) : item.text,
        task: task ? task[1] !== ' ' : null,
        children: [],
      });
      at++;
    } else {
      if (entries.length === 0) entries.push({ text: '', task: null, children: [] });
      const child = buildList(items, at, depth + 1);
      entries.at(-1)!.children.push(child.node);
      at = child.next;
    }
  }

  if (!ordered && entries.every((entry) => entry.task !== null)) {
    const content: AdfNode[] = [];
    for (const entry of entries) {
      const inline = inlineWiki(entry.text);
      content.push({
        type: 'taskItem',
        attrs: { localId: randomUUID(), state: entry.task ? 'DONE' : 'TODO' },
        ...(inline.length > 0 && { content: inline }),
      });
      for (const child of entry.children) {
        if (child.type === 'taskList') content.push(child);
        else content.push(...fit([child], new Set(['paragraph'])).map(toTask));
      }
    }
    return { node: { type: 'taskList', attrs: { localId: randomUUID() }, content }, next: at };
  }

  return {
    node: {
      type: ordered ? 'orderedList' : 'bulletList',
      content: entries.map((entry) => ({
        type: 'listItem',
        // A task marker in a list that is not all tasks is kept as text.
        content: [wikiParagraph([entry.task === null ? entry.text : `\\[${entry.task ? 'x' : ' '}\\] ${entry.text}`]), ...entry.children],
      })),
    },
    next: at,
  };
}

/** Parses lines of wiki markup into blocks, each with the lines it came from. */
function parseWiki(lines: string[]): { from: number; to: number; node: AdfNode }[] {
  const blocks: { from: number; to: number; node: AdfNode }[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    const from = at;
    if (!line.trim()) {
      at++;
      continue;
    }

    const macro = MACRO.exec(line);
    if (macro) {
      const name = macro[1]!.toLowerCase();
      const closing = new RegExp(`\\{${name}\\}`, 'i');
      const inner: string[] = [];
      let rest = macro[3]!;
      let after = '';
      // Until the closing tag, which may be on the same line.
      for (;;) {
        const close = closing.exec(rest);
        if (close) {
          inner.push(rest.slice(0, close.index));
          after = rest.slice(close.index + close[0].length);
          break;
        }
        inner.push(rest);
        if (++at >= lines.length) break;
        rest = lines[at]!;
      }
      at++;
      // The opening and closing tags usually have lines of their own.
      if (inner.length > 1 && !inner[0]!.trim()) inner.shift();
      if (inner.length > 1 && !inner.at(-1)!.trim()) inner.pop();
      if (name === 'code' || name === 'noformat') {
        const text = inner.join('\n');
        const language = name === 'code' ? languageOf(macro[2]) : '';
        blocks.push({
          from,
          to: at,
          node: {
            type: 'codeBlock',
            ...(language && { attrs: { language } }),
            ...(text && { content: [{ type: 'text', text }] }),
          },
        });
      } else {
        const content = fit(
          parseWiki(inner).map((block) => block.node),
          new Set(['paragraph', 'bulletList', 'orderedList', 'codeBlock']),
        );
        blocks.push({ from, to: at, node: { type: 'blockquote', content } });
      }
      // Text after the closing tag, on its line. It has no markup of its own to keep.
      if (after.trim()) blocks.push({ from: at, to: at, node: wikiParagraph([after]) });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const content = inlineWiki(heading[2]!.trim());
      blocks.push({
        from,
        to: ++at,
        node: { type: 'heading', attrs: { level: Number(heading[1]) }, ...(content.length > 0 && { content }) },
      });
      continue;
    }

    const quote = QUOTE_LINE.exec(line);
    if (quote) {
      blocks.push({ from, to: ++at, node: { type: 'blockquote', content: [wikiParagraph([quote[1]!])] } });
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ from, to: ++at, node: { type: 'rule' } });
      continue;
    }

    if (TABLE_ROW.test(line)) {
      const rows: AdfNode[] = [];
      while (at < lines.length && TABLE_ROW.test(lines[at]!)) {
        rows.push({
          type: 'tableRow',
          content: tableCells(lines[at++]!).map((cell) => ({
            type: cell.header ? 'tableHeader' : 'tableCell',
            content: [wikiParagraph([cell.text])],
          })),
        });
      }
      blocks.push({ from, to: at, node: { type: 'table', content: rows } });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const items: (ListLine & { line: number })[] = [];
      while (at < lines.length) {
        const item = LIST_ITEM.exec(lines[at]!);
        if (!item) break;
        items.push({ markers: item[1] === '-' ? '*' : item[1]!, text: item[2]!.trim(), line: at });
        at++;
      }
      // One block per list: a list of another kind starts a new one.
      for (let index = 0; index < items.length; ) {
        const { node, next } = buildList(items, index, 1);
        blocks.push({ from: items[index]!.line, to: next < items.length ? items[next]!.line : at, node });
        index = next;
      }
      continue;
    }

    const text = [line];
    at++;
    while (at < lines.length && lines[at]!.trim() && !startsBlock(lines[at]!)) text.push(lines[at++]!);
    blocks.push({ from, to: at, node: wikiParagraph(text) });
  }
  return blocks;
}

/** A wiki text as blocks, each with the wiki markup it was written as. */
export function wikiBlocks(value: unknown): WikiBlock[] {
  if (typeof value !== 'string') return [];
  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  return parseWiki(lines).map(({ from, to, node }) => ({
    source: lines.slice(from, to).join('\n').trim(),
    node,
  }));
}

/** A Data Center description as Markdown, or null if it is empty. */
export function wikiToMarkdown(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return adfToMarkdown({ type: 'doc', version: 1, content: wikiBlocks(value).map((block) => block.node) });
}

// ── Writing ─────────────────────────────────────────────────────────────────

/**
 * What is kept as it is written, so that it still works in Jira: a mention,
 * a link to an attachment or an issue, and an image.
 */
const KEPT = /\[~[^\]\s]+\]|\[\^[^\]\n]+\]|\[[A-Z][A-Z0-9_]*-\d+\]|!(?=[^!\s])[^!\n|]+\.(?:png|jpe?g|gif|svg|webp|bmp)(?:\|[^!\n]*)?!/gi;

/** Text with everything wiki markup would read as formatting escaped. */
function wikiText(text: string): string {
  let result = '';
  let last = 0;
  const escape = (part: string) =>
    part
      // A backslash that would escape what follows it is written as an entity.
      .replace(/\\(?=[\\*_\-+^~?{}[\]|!#.]|$)/g, '&#92;')
      .replace(/[*_\-+^~?{}[\]|!]/g, '\\$&');
  for (const match of text.matchAll(KEPT)) {
    result += escape(text.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  return result + escape(text.slice(last));
}

const WRAPS: Record<string, string> = { strong: '*', em: '_', strike: '-', underline: '+' };

/** Inline nodes as wiki markup. A line break is `lineBreak`: a new line where one can be, `\\` elsewhere. */
function wikiInline(nodes: AdfNode[] = [], lineBreak = '\n'): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text': {
          const marks = node.marks ?? [];
          let out = wikiText(node.text ?? '');
          if (marks.some((mark) => mark.type === 'code')) out = `{{${out}}}`;
          for (const mark of marks) {
            const wrap =
              mark.type === 'subsup' ? (mark.attrs?.type === 'sub' ? '~' : '^') : WRAPS[mark.type];
            if (!wrap) continue;
            // Wiki emphasis has to start and end next to text, so spaces go outside it.
            const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(out)!;
            if (core) out = `${lead}${wrap}${core}${wrap}${trail}`;
          }
          const href = marks.find((mark) => mark.type === 'link')?.attrs?.href;
          return typeof href === 'string' && linkable(href) ? `[${out}|${href}]` : out;
        }
        case 'hardBreak':
          return lineBreak;
        case 'inlineCard': {
          const url = String(node.attrs?.url ?? '');
          return linkable(url) ? `[${url}]` : '';
        }
        case 'mention':
          return wikiText(String(node.attrs?.text ?? ''));
        case 'emoji':
          return String(node.attrs?.text ?? node.attrs?.shortName ?? '');
        default:
          return node.text ? wikiText(node.text) : wikiInline(node.content, lineBreak);
      }
    })
    .join('');
}

/** Escapes what would start a block at the beginning of a line of text. */
const guardLines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replace(/^(\s*)#/, '$1\\#').replace(/^(\s*)(h[1-6]|bq)\./, '$1$2\\.'))
    .join('\n');

/** The text of a block inside a list item or table cell, on one line. */
function oneLine(node: AdfNode): string {
  if (node.type === 'codeBlock') {
    const code = (node.content ?? []).map((child) => child.text ?? '').join('');
    return code ? `{{${wikiText(code).replace(/\n/g, '\\\\ ')}}}` : '';
  }
  if (node.content && node.type !== 'paragraph' && node.type !== 'heading') {
    return node.content.map(oneLine).filter(Boolean).join(' \\\\ ');
  }
  return guardLines(wikiInline(node.content, ' \\\\ '));
}

function wikiList(node: AdfNode, prefix: string): string[] {
  const marker = `${prefix}${node.type === 'orderedList' ? '#' : '*'}`;
  const lines: string[] = [];
  for (const item of node.content ?? []) {
    if (item.type === 'taskItem') {
      const done = item.attrs?.state === 'DONE';
      lines.push(`${marker} ${done ? '\\[x\\]' : '\\[ \\]'} ${wikiInline(item.content, ' \\\\ ')}`.trimEnd());
    } else if (['bulletList', 'orderedList', 'taskList'].includes(item.type)) {
      lines.push(...wikiList(item, marker));
    } else {
      const children = item.content ?? [];
      const nested = children.filter((child) => ['bulletList', 'orderedList', 'taskList'].includes(child.type));
      const text = children
        .filter((child) => !nested.includes(child))
        .map(oneLine)
        .filter(Boolean)
        .join(' \\\\ ');
      lines.push(`${marker} ${text}`.trimEnd(), ...nested.flatMap((child) => wikiList(child, marker)));
    }
  }
  return lines;
}

/** One block as wiki markup. */
export function adfBlockToWiki(node: AdfNode): string {
  switch (node.type) {
    case 'paragraph':
      return guardLines(wikiInline(node.content));
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
      return `h${level}. ${wikiInline(node.content, ' \\\\ ')}`;
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return wikiList(node, '').join('\n');
    case 'codeBlock': {
      const code = (node.content ?? []).map((child) => child.text ?? '').join('');
      const language = String(node.attrs?.language ?? '').replace(/[^\w+-]/g, '');
      return `{code${language ? `:${language}` : ''}}\n${code}\n{code}`;
    }
    case 'blockquote':
      return `{quote}\n${adfToWiki(node.content ?? [])}\n{quote}`;
    case 'rule':
      return '----';
    case 'table':
      return (node.content ?? [])
        .map((row) => {
          const cells = row.content ?? [];
          const delimiter = (cell: AdfNode) => (cell.type === 'tableHeader' ? '||' : '|');
          const line = cells
            .map((cell) => `${delimiter(cell)}${(cell.content ?? []).map(oneLine).filter(Boolean).join(' \\\\ ') || ' '}`)
            .join('');
          return cells.length > 0 ? `${line}${delimiter(cells.at(-1)!)}` : '';
        })
        .filter(Boolean)
        .join('\n');
    default:
      return node.content ? adfToWiki(node.content) : guardLines(wikiInline([node]));
  }
}

/** Blocks as wiki markup. */
export function adfToWiki(nodes: AdfNode[]): string {
  return nodes
    .map(adfBlockToWiki)
    .filter((text) => text.trim() !== '')
    .join('\n\n');
}
