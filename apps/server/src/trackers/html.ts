// Azure DevOps keeps descriptions and comments as HTML. OpenSCRUM keeps every
// description as Markdown, so HTML is read into the same document tree as
// Jira Cloud's (ADF) and written out as Markdown by adf.ts; sending one back
// writes that tree as HTML. Paragraphs, headings, lists, task lists (as ☐ and
// ☑ items, which Azure DevOps has no checkbox for), quotes, code, rules,
// tables, links and emphasis are understood both ways. Anything else keeps
// its text, so nothing written in Azure DevOps is dropped.

import { adfBlockToMarkdown, adfToMarkdown, type AdfNode } from './adf.ts';
import { fit, keepUnchanged, linkable, markdownBlocks, merged, textNode, toTask, type Mark } from './markdown.ts';

// ── Reading ─────────────────────────────────────────────────────────────────

/** An element or a run of text, with where it was in the HTML. */
type HtmlNode =
  | { kind: 'text'; text: string; from: number; to: number }
  | { kind: 'element'; tag: string; attrs: Record<string, string>; children: HtmlNode[]; from: number; to: number };
type HtmlElement = Extract<HtmlNode, { kind: 'element' }>;

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'wbr', 'area', 'base', 'source']);
/** What is left out altogether, with what is inside it. */
const IGNORED = new Set(['script', 'style', 'head', 'title', 'template', 'noscript']);
const BLOCKS = new Set([
  'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'pre', 'blockquote', 'table', 'thead',
  'tbody', 'tfoot', 'tr', 'td', 'th', 'hr', 'section', 'article', 'header', 'footer', 'dl', 'dt', 'dd', 'figure',
]);
/** An element that a new one of these closes, as browsers do. */
const CLOSED_BY: Record<string, Set<string>> = {
  p: new Set([...BLOCKS].filter((tag) => tag !== 'td' && tag !== 'th' && tag !== 'li')),
  li: new Set(['li']),
  td: new Set(['td', 'th', 'tr']),
  th: new Set(['td', 'th', 'tr']),
  tr: new Set(['tr']),
};

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Text with its character references decoded. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED[name.toLowerCase()] ?? match;
  });
}

function attributesOf(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of source.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    attrs[match[1]!.toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

/** HTML as a tree, forgiving of what browsers forgive: unclosed paragraphs and list items, stray end tags. */
function parseHtml(html: string): HtmlElement {
  const root: HtmlElement = { kind: 'element', tag: '#root', attrs: {}, children: [], from: 0, to: html.length };
  const open: HtmlElement[] = [root];
  const current = () => open.at(-1)!;
  const close = (index: number, at: number) => {
    for (const element of open.splice(index)) element.to = at;
  };
  const tokens = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let last = 0;
  let skipping: string | null = null;
  for (const match of html.matchAll(tokens)) {
    const at = match.index;
    const end = at + match[0].length;
    if (!skipping && at > last) current().children.push({ kind: 'text', text: html.slice(last, at), from: last, to: at });
    last = end;
    const [, closing, opening, rest = ''] = match;
    if (skipping) {
      if (closing?.toLowerCase() === skipping) skipping = null;
      continue;
    }
    if (opening) {
      const tag = opening.toLowerCase();
      if (IGNORED.has(tag)) {
        if (!rest.trimEnd().endsWith('/')) skipping = tag;
        continue;
      }
      // A new block ends the paragraph or list item it cannot be inside.
      for (let index = open.length - 1; index > 0; index--) {
        const closes = CLOSED_BY[open[index]!.tag];
        if (closes?.has(tag)) {
          close(index, at);
          break;
        }
        if (open[index]!.tag === 'ul' || open[index]!.tag === 'ol' || open[index]!.tag === 'table') break;
      }
      const element: HtmlElement = { kind: 'element', tag, attrs: attributesOf(rest), children: [], from: at, to: end };
      current().children.push(element);
      if (!VOID.has(tag) && !rest.trimEnd().endsWith('/')) open.push(element);
    } else if (closing) {
      const tag = closing.toLowerCase();
      const index = open.findLastIndex((element) => element.tag === tag);
      if (index > 0) close(index, end);
    }
  }
  if (!skipping && last < html.length) current().children.push({ kind: 'text', text: html.slice(last), from: last, to: html.length });
  close(1, html.length);
  return root;
}

const isBlock = (node: HtmlNode) => node.kind === 'element' && BLOCKS.has(node.tag);

const MARKS: Record<string, Mark> = {
  b: { type: 'strong' },
  strong: { type: 'strong' },
  i: { type: 'em' },
  em: { type: 'em' },
  u: { type: 'underline' },
  ins: { type: 'underline' },
  s: { type: 'strike' },
  strike: { type: 'strike' },
  del: { type: 'strike' },
  code: { type: 'code' },
  kbd: { type: 'code' },
  tt: { type: 'code' },
  sub: { type: 'subsup', attrs: { type: 'sub' } },
  sup: { type: 'subsup', attrs: { type: 'sup' } },
};

/** Inline HTML as ADF inline nodes. Runs of white space are one space, as a browser shows them. */
function inlineNodes(nodes: HtmlNode[], marks: Mark[] = []): AdfNode[] {
  const out: AdfNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'text') {
      const text = decodeEntities(node.text).replace(/[ \t\r\n\f]+/g, ' ');
      if (text) out.push(textNode(text, marks));
      continue;
    }
    if (node.tag === 'br') {
      out.push({ type: 'hardBreak' });
      continue;
    }
    if (node.tag === 'img') {
      // Pictures in Azure DevOps need a sign-in to see, so they are a link.
      const src = node.attrs.src ?? '';
      const alt = node.attrs.alt?.trim() || 'Image';
      out.push(textNode(alt, linkable(src) ? [...marks, { type: 'link', attrs: { href: src } }] : marks));
      continue;
    }
    if (node.tag === 'a') {
      const href = node.attrs.href ?? '';
      out.push(...inlineNodes(node.children, linkable(href) ? [...marks, { type: 'link', attrs: { href } }] : marks));
      continue;
    }
    const mark = MARKS[node.tag];
    if (mark?.type === 'code') {
      const code = decodeEntities(textOf(node));
      if (code) out.push(textNode(code, [...marks.filter((each) => each.type === 'link'), mark]));
      continue;
    }
    out.push(...inlineNodes(node.children, mark ? [...marks, mark] : marks));
  }
  return out;
}

/** Inline nodes with the white space at the start and end of the line taken off, and line breaks at its ends dropped. */
function trimmed(nodes: AdfNode[]): AdfNode[] {
  const result = merged(nodes);
  while (result[0]?.type === 'hardBreak') result.shift();
  while (result.at(-1)?.type === 'hardBreak') result.pop();
  const first = result[0];
  if (first?.type === 'text') first.text = first.text!.replace(/^\s+/, '');
  const final = result.at(-1);
  if (final?.type === 'text') final.text = final.text!.replace(/\s+$/, '');
  return result.filter((node) => node.type !== 'text' || node.text);
}

/** All the text inside an element, as it is written (line breaks as new lines). */
function textOf(node: HtmlNode): string {
  if (node.kind === 'text') return node.text;
  if (node.tag === 'br') return '\n';
  return node.children.map(textOf).join('');
}

const TASK = /^\s*([☐☑☒]|\[( |x|X)\])\s+/;

/** A paragraph of these inline nodes, unless there is nothing in it. */
function paragraph(nodes: AdfNode[]): AdfNode[] {
  const content = trimmed(nodes);
  return content.length > 0 ? [{ type: 'paragraph', content }] : [];
}

function listOf(element: HtmlElement): AdfNode {
  const items = element.children.filter((child): child is HtmlElement => child.kind === 'element' && child.tag === 'li');
  const converted = items.map((item) => ({ type: 'listItem', content: blocksOf(item.children) }));
  // A list whose every item starts with a box is a task list.
  const tasks = converted.map((item) => {
    const first = item.content[0]?.type === 'paragraph' ? item.content[0].content?.[0] : undefined;
    const found = first?.type === 'text' ? TASK.exec(first.text ?? '') : null;
    return found ? { done: /[☑☒xX]/.test(found[1]!), length: found[0].length } : null;
  });
  if (converted.length > 0 && element.tag === 'ul' && tasks.every(Boolean)) {
    return {
      type: 'taskList',
      attrs: { localId: '' },
      content: converted.map((item, index) => {
        const paragraphNode = item.content[0]!;
        const content = [...(paragraphNode.content ?? [])];
        content[0] = { ...content[0]!, text: content[0]!.text!.slice(tasks[index]!.length) };
        const task = toTask({ type: 'paragraph', content: trimmed(content) });
        return { ...task, attrs: { ...task.attrs, state: tasks[index]!.done ? 'DONE' : 'TODO' } };
      }),
    };
  }
  const ordered = element.tag === 'ol';
  const start = Number(element.attrs.start);
  return {
    type: ordered ? 'orderedList' : 'bulletList',
    ...(ordered && Number.isInteger(start) && start > 1 && { attrs: { order: start } }),
    content: converted.map((item) => ({
      ...item,
      content: item.content.length > 0 ? item.content : [{ type: 'paragraph', content: [] }],
    })),
  };
}

function tableOf(element: HtmlElement): AdfNode | null {
  const rows: HtmlElement[] = [];
  const findRows = (node: HtmlElement) => {
    for (const child of node.children) {
      if (child.kind !== 'element') continue;
      if (child.tag === 'tr') rows.push(child);
      else if (['thead', 'tbody', 'tfoot'].includes(child.tag)) findRows(child);
    }
  };
  findRows(element);
  const content = rows
    .map((row) => ({
      type: 'tableRow',
      content: row.children
        .filter((cell): cell is HtmlElement => cell.kind === 'element' && (cell.tag === 'td' || cell.tag === 'th'))
        .map((cell) => ({
          type: cell.tag === 'th' ? 'tableHeader' : 'tableCell',
          content: fit(blocksOf(cell.children), new Set(['paragraph', 'bulletList', 'orderedList', 'codeBlock'])),
        })),
    }))
    .filter((row) => row.content.length > 0);
  return content.length > 0 ? { type: 'table', content } : null;
}

/** One block element as ADF blocks. */
function blockOf(element: HtmlElement): AdfNode[] {
  const { tag } = element;
  const heading = /^h([1-6])$/.exec(tag);
  if (heading) {
    const content = trimmed(inlineNodes(element.children));
    return content.length > 0 ? [{ type: 'heading', attrs: { level: Number(heading[1]) }, content }] : [];
  }
  switch (tag) {
    case 'ul':
    case 'ol':
      return [listOf(element)];
    case 'pre': {
      const code = decodeEntities(textOf(element)).replace(/^\n/, '').replace(/\n$/, '');
      return code ? [{ type: 'codeBlock', content: [{ type: 'text', text: code }] }] : [];
    }
    case 'blockquote': {
      const content = blocksOf(element.children);
      return content.length > 0 ? [{ type: 'blockquote', content }] : [];
    }
    case 'hr':
      return [{ type: 'rule' }];
    case 'table': {
      const table = tableOf(element);
      return table ? [table] : [];
    }
    default:
      // p, div, li and the rest: blocks inside are blocks, and the text between them paragraphs.
      return blocksOf(element.children);
  }
}

/** HTML nodes as ADF blocks: each block element, and the text between them as paragraphs. */
function blocksOf(nodes: HtmlNode[]): AdfNode[] {
  const out: AdfNode[] = [];
  let run: HtmlNode[] = [];
  const flush = () => {
    out.push(...paragraph(inlineNodes(run)));
    run = [];
  };
  for (const node of nodes) {
    if (isBlock(node)) {
      flush();
      out.push(...blockOf(node as HtmlElement));
    } else {
      run.push(node);
    }
  }
  flush();
  return out;
}

/** One block of an HTML text: the document node it reads as, and the HTML it was written as. */
export type HtmlBlock = { source: string; node: AdfNode };

/**
 * An HTML text as blocks, each with the HTML it was written as: the very
 * characters of that block, so that one kept as it was keeps everything
 * Markdown cannot hold, such as a mention, a picture or a colour.
 */
export function htmlBlocks(value: unknown): HtmlBlock[] {
  if (typeof value !== 'string' || !value.trim()) return [];
  const blocks: HtmlBlock[] = [];
  const add = (from: number, to: number, node: AdfNode) => blocks.push({ source: value.slice(from, to).trim(), node });
  const collect = (nodes: HtmlNode[]) => {
    let run: HtmlNode[] = [];
    const flush = () => {
      for (const node of paragraph(inlineNodes(run))) add(run[0]!.from, run.at(-1)!.to, node);
      run = [];
    };
    for (const node of nodes) {
      if (!isBlock(node)) {
        run.push(node);
        continue;
      }
      flush();
      const read = blockOf(node as HtmlElement);
      // A wrapper that reads as several blocks (a div of paragraphs) is the
      // blocks inside it, each with its own HTML. Only a wrapper reads as
      // more than one, and it reads as what its children do.
      if (read.length > 1) collect((node as HtmlElement).children);
      else if (read[0]) add(node.from, node.to, read[0]);
    }
    flush();
  };
  collect(parseHtml(value).children);
  return blocks;
}

/** An Azure DevOps description or comment as Markdown, or null if it is empty. */
export function htmlToMarkdown(value: unknown): string | null {
  return adfToMarkdown({ type: 'doc', version: 1, content: htmlBlocks(value).map((block) => block.node) });
}

// ── Writing ─────────────────────────────────────────────────────────────────

const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (text: string) => escapeText(text).replace(/"/g, '&quot;');

const TAGS: Record<string, string> = { strong: 'b', em: 'i', strike: 's', underline: 'u', code: 'code' };

function htmlInline(nodes: AdfNode[] = []): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text': {
          const marks = node.marks ?? [];
          let out = escapeText(node.text ?? '');
          for (const mark of [...marks].reverse()) {
            const tag = mark.type === 'subsup' ? (mark.attrs?.type === 'sub' ? 'sub' : 'sup') : TAGS[mark.type];
            if (tag) out = `<${tag}>${out}</${tag}>`;
          }
          const href = marks.find((mark) => mark.type === 'link')?.attrs?.href;
          return typeof href === 'string' && linkable(href) ? `<a href="${escapeAttribute(href)}">${out}</a>` : out;
        }
        case 'hardBreak':
          return '<br>';
        case 'inlineCard': {
          const url = String(node.attrs?.url ?? '');
          return linkable(url) ? `<a href="${escapeAttribute(url)}">${escapeText(url)}</a>` : '';
        }
        case 'mention':
        case 'emoji':
          return escapeText(String(node.attrs?.text ?? node.attrs?.shortName ?? ''));
        default:
          return node.text ? escapeText(node.text) : htmlInline(node.content);
      }
    })
    .join('');
}

/** What goes inside a list item or table cell: one paragraph as its text alone, anything more as blocks. */
const inside = (nodes: AdfNode[] = []) =>
  nodes.length === 1 && nodes[0]!.type === 'paragraph' ? htmlInline(nodes[0]!.content) : adfToHtml(nodes, '');

/** One block as HTML. */
function htmlBlock(node: AdfNode): string {
  switch (node.type) {
    case 'paragraph':
      return `<p>${htmlInline(node.content)}</p>`;
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
      return `<h${level}>${htmlInline(node.content)}</h${level}>`;
    }
    case 'bulletList':
      return `<ul>${(node.content ?? []).map((item) => `<li>${inside(item.content)}</li>`).join('')}</ul>`;
    case 'orderedList': {
      const start = Number(node.attrs?.order ?? 1);
      const attrs = Number.isInteger(start) && start > 1 ? ` start="${start}"` : '';
      return `<ol${attrs}>${(node.content ?? []).map((item) => `<li>${inside(item.content)}</li>`).join('')}</ol>`;
    }
    case 'taskList':
      return `<ul>${(node.content ?? [])
        .map((item) => `<li>${item.attrs?.state === 'DONE' ? '☑' : '☐'} ${htmlInline(item.content)}</li>`)
        .join('')}</ul>`;
    case 'codeBlock': {
      const code = (node.content ?? []).map((child) => child.text ?? '').join('');
      return `<pre><code>${escapeText(code)}</code></pre>`;
    }
    case 'blockquote':
      return `<blockquote>${adfToHtml(node.content ?? [], '')}</blockquote>`;
    case 'rule':
      return '<hr>';
    case 'table':
      return `<table>${(node.content ?? [])
        .map(
          (row) =>
            `<tr>${(row.content ?? [])
              .map((cell) => {
                const tag = cell.type === 'tableHeader' ? 'th' : 'td';
                return `<${tag}>${inside(cell.content)}</${tag}>`;
              })
              .join('')}</tr>`,
        )
        .join('')}</table>`;
    default:
      return node.content ? adfToHtml(node.content, '') : htmlInline([node]);
  }
}

/** Blocks as HTML, one after another, with `between` between them. */
export function adfToHtml(nodes: AdfNode[], between = '\n'): string {
  return nodes.map(htmlBlock).join(between);
}

/** Markdown as HTML, for a comment or a new work item. */
export const markdownToHtml = (markdown: string | null) =>
  adfToHtml(markdownBlocks(markdown).map((block) => block.node));

/**
 * A description for Azure DevOps: the Markdown as HTML, keeping the HTML of
 * each block nobody changed, so what Markdown cannot hold (a picture, a
 * mention, colours) is kept, as `adfDescription` does for Jira.
 */
export function htmlDescription(markdown: string | null, previous: unknown): string {
  const old = htmlBlocks(previous).map((block) => ({ markdown: adfBlockToMarkdown(block.node), value: block.source }));
  return keepUnchanged(markdownBlocks(markdown), old)
    .map((block) => ('kept' in block ? block.kept : htmlBlock(block.node)))
    .join('\n');
}
