import type { BlockObjectRequest, RichTextItemRequest } from '@notionhq/client';
import type { SummaryDocument, SummaryLine } from '../summary.ts';

// ── SummaryDocument -> Markdown ────────────────────────────────────────────

/** Turns bare http(s) URLs in plain summary text into clickable Markdown links. */
function linkUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s()<>]+/g, (url) => `[${url}](${url})`);
}

/** Formats a summary section's lines as Markdown. */
function linesToMarkdown(lines: readonly SummaryLine[]): string[] {
  const out: string[] = [];
  let inList = false;
  for (const line of lines) {
    if (line.bullet) {
      const indent = '  '.repeat(line.depth);
      out.push(`${indent}- ${linkUrls(line.text)}`);
      inList = true;
    } else if (inList && line.depth > 0) {
      const indent = '  '.repeat(line.depth);
      out.push(`${indent}${linkUrls(line.text)}`);
    } else {
      if (inList) {
        out.push('');
        inList = false;
      }
      out.push(linkUrls(line.text));
    }
  }
  return out;
}

/**
 * Converts a parsed `SummaryDocument` into Markdown suitable for Linear
 * Documents or Notion blocks. The title is carried separately as the
 * page/document title.
 */
export function summaryDocumentToMarkdown(summary: Pick<SummaryDocument, 'details' | 'sections'>): string {
  const parts: string[] = [];
  if (summary.details.length > 0) {
    parts.push(`*${summary.details.join(' · ')}*`);
  }
  for (const section of summary.sections) {
    const block: string[] = [];
    if (section.heading) block.push(`## ${section.heading}`);
    const body = linesToMarkdown(section.lines);
    if (body.length > 0) {
      if (section.heading) block.push('');
      block.push(...body);
    }
    if (block.length > 0) parts.push(block.join('\n'));
  }
  return parts.join('\n\n');
}

// ── Markdown -> Notion blocks ──────────────────────────────────────────────

/** Notion rejects any single rich_text content string longer than 2000 characters. */
const NOTION_TEXT_LIMIT = 2000;
/** Notion rejects rich_text arrays with more than 100 items. */
const NOTION_RICH_TEXT_LIMIT = 100;

type Annotations = {
  bold?: boolean;
  italic?: boolean;
  strikethrough?: boolean;
  underline?: boolean;
  code?: boolean;
};

/** Splits text into <=2000 character chunks and emits Notion rich_text items. */
function pushRichText(
  out: RichTextItemRequest[],
  content: string,
  annotations: Annotations = {},
  link?: string,
) {
  if (!content) return;
  const hasAnnotations = Object.values(annotations).some(Boolean);
  for (let offset = 0; offset < content.length; offset += NOTION_TEXT_LIMIT) {
    if (out.length >= NOTION_RICH_TEXT_LIMIT) return;
    const chunk = content.slice(offset, offset + NOTION_TEXT_LIMIT);
    const item: RichTextItemRequest = {
      type: 'text',
      text: link ? { content: chunk, link: { url: link } } : { content: chunk },
      ...(hasAnnotations && {
        annotations: {
          bold: Boolean(annotations.bold),
          italic: Boolean(annotations.italic),
          strikethrough: Boolean(annotations.strikethrough),
          underline: Boolean(annotations.underline),
          code: Boolean(annotations.code),
          color: 'default',
        },
      }),
    };
    out.push(item);
  }
}

const SAFE_LINK = /^https?:\/\/\S+$/i;

/**
 * Parses inline Markdown (`**bold**`, `*italic*`, `_italic_`, `~~strike~~`,
 * `` `code` ``, `[label](url)`, and bare `https://...` URLs) into Notion
 * `RichTextItemRequest[]`.
 */
export function parseInlineRichText(
  text: string,
  inherited: Annotations = {},
  inheritedLink?: string,
): RichTextItemRequest[] {
  const out: RichTextItemRequest[] = [];
  // Matches in priority order:
  // 1. Inline code: `code`
  // 2. Markdown link: [label](url)
  // 3. Bold+italic: ***text***
  // 4. Bold: **text** or __text__
  // 5. Strikethrough: ~~text~~
  // 6. Italic: *text* or _text_ (not mid-word underscores)
  // 7. Bare URL: https://...
  const pattern =
    /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|(?<![\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])|(https?:\/\/[^\s()<>]+)/gu;

  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    if (start > lastIndex) {
      pushRichText(out, text.slice(lastIndex, start), inherited, inheritedLink);
    }
    const [full, code, linkLabel, linkUrl, boldItalic, boldStar, boldUnder, strike, italicStar, italicUnder, bareUrl] =
      match;
    if (code !== undefined) {
      pushRichText(out, code, { ...inherited, code: true }, inheritedLink);
    } else if (linkLabel !== undefined && linkUrl !== undefined) {
      const href = SAFE_LINK.test(linkUrl) ? linkUrl : undefined;
      out.push(...parseInlineRichText(linkLabel, inherited, href ?? inheritedLink));
    } else if (boldItalic !== undefined) {
      out.push(...parseInlineRichText(boldItalic, { ...inherited, bold: true, italic: true }, inheritedLink));
    } else if (boldStar !== undefined || boldUnder !== undefined) {
      out.push(...parseInlineRichText((boldStar ?? boldUnder)!, { ...inherited, bold: true }, inheritedLink));
    } else if (strike !== undefined) {
      out.push(...parseInlineRichText(strike, { ...inherited, strikethrough: true }, inheritedLink));
    } else if (italicStar !== undefined || italicUnder !== undefined) {
      out.push(...parseInlineRichText((italicStar ?? italicUnder)!, { ...inherited, italic: true }, inheritedLink));
    } else if (bareUrl !== undefined) {
      // Strip trailing punctuation like '.' or ',' from bare URLs.
      const cleaned = bareUrl.replace(/[.,;:!?]+$/, '');
      const trailing = bareUrl.slice(cleaned.length);
      pushRichText(out, cleaned, inherited, SAFE_LINK.test(cleaned) ? cleaned : inheritedLink);
      if (trailing) pushRichText(out, trailing, inherited, inheritedLink);
    } else {
      pushRichText(out, full, inherited, inheritedLink);
    }
    lastIndex = start + full.length;
  }
  if (lastIndex < text.length) {
    pushRichText(out, text.slice(lastIndex), inherited, inheritedLink);
  }
  return out.slice(0, NOTION_RICH_TEXT_LIMIT);
}

/** Notion's supported code block languages (subset of the most common aliases mapped to valid enum values). */
const NOTION_CODE_LANGUAGES: Record<string, string> = {
  abap: 'abap',
  bash: 'bash',
  sh: 'bash',
  shell: 'shell',
  c: 'c',
  'c#': 'c#',
  csharp: 'c#',
  cs: 'c#',
  'c++': 'c++',
  cpp: 'c++',
  css: 'css',
  diff: 'diff',
  docker: 'docker',
  dockerfile: 'docker',
  elixir: 'elixir',
  go: 'go',
  golang: 'go',
  graphql: 'graphql',
  gql: 'graphql',
  groovy: 'groovy',
  html: 'html',
  java: 'java',
  javascript: 'javascript',
  js: 'javascript',
  json: 'json',
  kotlin: 'kotlin',
  kt: 'kotlin',
  lua: 'lua',
  makefile: 'makefile',
  markdown: 'markdown',
  md: 'markdown',
  php: 'php',
  'plain text': 'plain text',
  plaintext: 'plain text',
  text: 'plain text',
  txt: 'plain text',
  powershell: 'powershell',
  ps1: 'powershell',
  python: 'python',
  py: 'python',
  r: 'r',
  ruby: 'ruby',
  rb: 'ruby',
  rust: 'rust',
  rs: 'rust',
  scala: 'scala',
  scss: 'scss',
  sql: 'sql',
  swift: 'swift',
  toml: 'toml',
  typescript: 'typescript',
  ts: 'typescript',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
};

function notionCodeLanguage(lang: string): string {
  const key = lang.trim().toLowerCase();
  return NOTION_CODE_LANGUAGES[key] ?? 'plain text';
}

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const DIVIDER_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE_RE = /^```([a-zA-Z0-9_+#.-]*)\s*$/;
const QUOTE_RE = /^>\s?(.*)$/;
const TODO_RE = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/;
const BULLET_RE = /^(\s*)(?:[-*+•])\s+(.*)$/;
const NUMBERED_RE = /^(\s*)\d+[.)]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

function isTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.includes('|') && trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').length >= 2;
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

const isBlockStart = (line: string, nextLine?: string): boolean => {
  if (!line.trim()) return true;
  if (HEADING_RE.test(line)) return true;
  if (DIVIDER_RE.test(line)) return true;
  if (FENCE_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (TODO_RE.test(line) || BULLET_RE.test(line) || NUMBERED_RE.test(line)) return true;
  if (isTableRow(line) && nextLine !== undefined && TABLE_SEP_RE.test(nextLine)) return true;
  return false;
};

type ListEntry = {
  kind: 'bullet' | 'numbered' | 'todo';
  checked?: boolean;
  indent: number;
  text: string;
  children: ListEntry[];
};

function matchListLine(line: string): { kind: ListEntry['kind']; indent: number; text: string; checked?: boolean } | null {
  const todo = TODO_RE.exec(line);
  if (todo) {
    return { kind: 'todo', indent: todo[1]!.length, checked: todo[2] !== ' ', text: todo[3]! };
  }
  const bullet = BULLET_RE.exec(line);
  if (bullet) {
    return { kind: 'bullet', indent: bullet[1]!.length, text: bullet[2]! };
  }
  const numbered = NUMBERED_RE.exec(line);
  if (numbered) {
    return { kind: 'numbered', indent: numbered[1]!.length, text: numbered[2]! };
  }
  return null;
}

/**
 * Converts a parsed list tree to Notion list blocks. Notion's block creation
 * endpoint allows up to 2 levels of nested children in a single request, so
 * any deeper nesting is flattened onto depth 2 to avoid API validation errors.
 */
function listEntriesToNotionBlocks(entries: readonly ListEntry[], depth = 0): BlockObjectRequest[] {
  const blocks: BlockObjectRequest[] = [];
  for (const entry of entries) {
    const richText = parseInlineRichText(entry.text);
    const canNest = depth < 2;
    const nestedChildren =
      canNest && entry.children.length > 0
        ? listEntriesToNotionBlocks(entry.children, depth + 1)
        : [];
    const overflow = !canNest && entry.children.length > 0 ? listEntriesToNotionBlocks(entry.children, depth) : [];

    if (entry.kind === 'todo') {
      blocks.push({
        object: 'block',
        type: 'to_do',
        to_do: {
          rich_text: richText,
          checked: Boolean(entry.checked),
          ...(nestedChildren.length > 0 && { children: nestedChildren as never }),
        },
      });
    } else if (entry.kind === 'numbered') {
      blocks.push({
        object: 'block',
        type: 'numbered_list_item',
        numbered_list_item: {
          rich_text: richText,
          ...(nestedChildren.length > 0 && { children: nestedChildren as never }),
        },
      });
    } else {
      blocks.push({
        object: 'block',
        type: 'bulleted_list_item',
        bulleted_list_item: {
          rich_text: richText,
          ...(nestedChildren.length > 0 && { children: nestedChildren as never }),
        },
      });
    }
    blocks.push(...overflow);
  }
  return blocks;
}

/**
 * Converts Markdown into Notion API `BlockObjectRequest[]`.
 * Supports headings (H1-H3+), paragraphs, inline formatting & links, bulleted
 * and numbered lists (with nesting), to-do checklists, dividers, blockquotes,
 * fenced code blocks, and Markdown tables.
 */
export function markdownToNotionBlocks(markdown: string): BlockObjectRequest[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: BlockObjectRequest[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const language = notionCodeLanguage(fence[1] ?? '');
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      const richText: RichTextItemRequest[] = [];
      pushRichText(richText, codeLines.join('\n'));
      blocks.push({
        object: 'block',
        type: 'code',
        code: {
          rich_text: richText.length > 0 ? richText : [{ type: 'text', text: { content: '' } }],
          language: language as never,
        },
      });
      continue;
    }

    // Heading
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(3, heading[1]!.length) as 1 | 2 | 3;
      const richText = parseInlineRichText(heading[2]!.trim());
      if (level === 1) {
        blocks.push({ object: 'block', type: 'heading_1', heading_1: { rich_text: richText } });
      } else if (level === 2) {
        blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: richText } });
      } else {
        blocks.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: richText } });
      }
      i++;
      continue;
    }

    // Divider
    if (DIVIDER_RE.test(line)) {
      blocks.push({ object: 'block', type: 'divider', divider: {} });
      i++;
      continue;
    }

    // Markdown table
    if (isTableRow(line) && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]!)) {
      const headerCells = splitTableCells(line);
      const width = headerCells.length;
      const rows: string[][] = [headerCells];
      i += 2; // skip header and separator
      while (i < lines.length && isTableRow(lines[i]!)) {
        const cells = splitTableCells(lines[i]!);
        const normalized = Array.from({ length: width }, (_, idx) => cells[idx] ?? '');
        rows.push(normalized);
        i++;
      }
      blocks.push({
        object: 'block',
        type: 'table',
        table: {
          table_width: width,
          has_column_header: true,
          has_row_header: false,
          children: rows.map((row) => ({
            object: 'block' as const,
            type: 'table_row' as const,
            table_row: {
              cells: row.map((cell) => parseInlineRichText(cell)),
            },
          })),
        },
      });
      continue;
    }

    // Blockquote (consecutive `>` lines joined with newlines)
    if (QUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const q = QUOTE_RE.exec(lines[i]!);
        if (!q) break;
        quoteLines.push(q[1]!);
        i++;
      }
      blocks.push({
        object: 'block',
        type: 'quote',
        quote: { rich_text: parseInlineRichText(quoteLines.join('\n')) },
      });
      continue;
    }

    // Lists (bulleted, numbered, to-do) with indentation-based nesting
    const firstList = matchListLine(line);
    if (firstList) {
      const roots: ListEntry[] = [];
      const stack: ListEntry[] = [];
      while (i < lines.length) {
        const current = lines[i]!;
        if (!current.trim()) break;
        const parsed = matchListLine(current);
        if (parsed) {
          const entry: ListEntry = { ...parsed, children: [] };
          while (stack.length > 0 && stack.at(-1)!.indent >= entry.indent) {
            stack.pop();
          }
          if (stack.length === 0) {
            roots.push(entry);
          } else {
            stack.at(-1)!.children.push(entry);
          }
          stack.push(entry);
          i++;
        } else if (stack.length > 0 && /^\s{2,}\S/.test(current)) {
          // Indented continuation line (e.g., a story URL under a bullet)
          stack.at(-1)!.text += `\n${current.trim()}`;
          i++;
        } else {
          break;
        }
      }
      blocks.push(...listEntriesToNotionBlocks(roots));
      continue;
    }

    // Paragraph (consecutive non-block lines)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines[i]!, lines[i + 1])) {
      paraLines.push(lines[i]!);
      i++;
    }
    blocks.push({
      object: 'block',
      type: 'paragraph',
      paragraph: { rich_text: parseInlineRichText(paraLines.join('\n')) },
    });
  }

  return blocks;
}
