// Jira Cloud returns descriptions in Atlassian Document Format (ADF), a JSON
// tree. OpenSCRUM keeps every description as Markdown, which is what Linear
// uses, so the browser only has to render one format. This turns the parts of
// ADF that matter for reading a story into Markdown. Anything it does not know
// keeps its text, so nothing written in Jira is lost.
// https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/

export type AdfNode = {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: AdfNode[];
};

/** Backslash-escapes everything Markdown could read as formatting. */
const escape = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!|~<>]/g, '\\$&');

/** A link target that is safe to put in front of someone: web and email only. */
const safeUrl = (value: unknown) =>
  typeof value === 'string' && /^(https?:|mailto:)/i.test(value)
    ? value.replace(/[()<>\s]/g, encodeURIComponent)
    : undefined;

/** Enough backticks that none of the runs inside `text` end the span. */
function fence(text: string, minimum: number) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(minimum, longest + 1));
}

/** Indents every line after the first, for content inside a list item. */
const indent = (text: string, by: string) => text.replace(/\n(?=.)/g, `\n${by}`);

function inline(nodes: AdfNode[] = []): string {
  return nodes.map(inlineNode).join('');
}

function inlineNode(node: AdfNode): string {
  const attrs = node.attrs ?? {};
  switch (node.type) {
    case 'text': {
      const raw = node.text ?? '';
      if (!raw) return '';
      const marks = node.marks ?? [];
      let text = escape(raw);
      if (marks.some((mark) => mark.type === 'code')) {
        const ticks = fence(raw, 1);
        const pad = raw.startsWith('`') || raw.endsWith('`') ? ' ' : '';
        text = `${ticks}${pad}${raw}${pad}${ticks}`;
      }
      for (const mark of marks) {
        if (mark.type === 'strong') text = `**${text}**`;
        else if (mark.type === 'em') text = `_${text}_`;
        else if (mark.type === 'strike') text = `~~${text}~~`;
      }
      const href = safeUrl(marks.find((mark) => mark.type === 'link')?.attrs?.href);
      return href ? `[${text}](${href})` : text;
    }
    case 'hardBreak':
      return '\\\n';
    case 'mention':
      return escape(String(attrs.text ?? '@someone'));
    case 'emoji':
      return String(attrs.text ?? attrs.shortName ?? '');
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard': {
      const url = safeUrl(attrs.url);
      return url ? `<${url}>` : '';
    }
    case 'status':
      return `**${escape(String(attrs.text ?? ''))}**`;
    case 'date': {
      const date = new Date(Number(attrs.timestamp));
      return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
    }
    default:
      // Anything else inline: keep whatever text it holds.
      return node.text ? escape(node.text) : inline(node.content);
  }
}

/** Converts block content. Attachments link to `issueUrl`, where they can be seen. */
function converter(issueUrl: string | undefined) {
  function list(node: AdfNode, ordered: boolean): string {
    let number = Number(node.attrs?.order ?? 1) || 1;
    return (node.content ?? [])
      .map((item) => {
        const marker = ordered ? `${number++}.` : '-';
        // Task and decision items hold inline content directly.
        const isTask = item.type === 'taskItem' || item.type === 'decisionItem';
        const done = item.attrs?.state === 'DONE' || item.attrs?.state === 'DECIDED';
        const body = isTask ? `${done ? '[x]' : '[ ]'} ${inline(item.content)}` : blocks(item.content);
        return `${marker} ${indent(body, ' '.repeat(marker.length + 1))}`;
      })
      .join('\n');
  }

  function table(node: AdfNode): string {
    const rows = (node.content ?? []).map((row) =>
      (row.content ?? []).map((cell) =>
        // A cell is one line of a Markdown table. Text has its pipes escaped
        // already; those in code or links need it too.
        blocks(cell.content)
          .replace(/\n+/g, ' ')
          .replace(/(\\*)\|/g, (match, slashes: string) =>
            slashes.length % 2 ? match : `${slashes}\\|`,
          )
          .trim(),
      ),
    );
    if (rows.length === 0) return '';
    const width = Math.max(...rows.map((row) => row.length));
    const line = (cells: string[]) =>
      `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`;
    const [header, ...body] = rows;
    return [line(header!), line(Array(width).fill('---')), ...body.map(line)].join('\n');
  }

  function block(node: AdfNode): string {
    switch (node.type) {
      case 'paragraph':
        return inline(node.content);
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
        return `${'#'.repeat(level)} ${inline(node.content)}`;
      }
      case 'bulletList':
      case 'taskList':
      case 'decisionList':
        return list(node, false);
      case 'orderedList':
        return list(node, true);
      case 'codeBlock': {
        const code = (node.content ?? []).map((child) => child.text ?? '').join('');
        const ticks = fence(code, 3);
        const language = String(node.attrs?.language ?? '').replace(/[^\w+-]/g, '');
        return `${ticks}${language}\n${code}\n${ticks}`;
      }
      case 'blockquote':
      case 'panel':
        return blocks(node.content)
          .split('\n')
          .map((line) => (line ? `> ${line}` : '>'))
          .join('\n');
      case 'rule':
        return '---';
      case 'table':
        return table(node);
      case 'expand':
      case 'nestedExpand': {
        const title = node.attrs?.title ? `**${escape(String(node.attrs.title))}**\n\n` : '';
        return title + blocks(node.content);
      }
      case 'mediaSingle':
      case 'mediaGroup':
      case 'media':
        // Attachments need a Jira sign-in to see, so they are not shown here.
        return issueUrl ? `[Attachment: open in Jira](${issueUrl})` : '_(Attachment in Jira)_';
      default:
        return node.content ? blocks(node.content) : inlineNode(node);
    }
  }

  function blocks(nodes: AdfNode[] = []): string {
    return nodes
      .map(block)
      .filter((text) => text.trim() !== '')
      .join('\n\n');
  }

  return blocks;
}

/**
 * One block of an ADF document as Markdown, as `adfToMarkdown` writes it
 * within the whole document. Attachments link to `issueUrl`.
 */
export const adfBlockToMarkdown = (node: AdfNode, issueUrl?: string) =>
  converter(safeUrl(issueUrl))([node]).trim();

/**
 * An ADF document as Markdown, or null if it is empty or not a document.
 * Attachments link to `issueUrl`, the issue the document belongs to.
 */
export function adfToMarkdown(document: unknown, issueUrl?: string): string | null {
  if (!document || typeof document !== 'object') return null;
  const markdown = converter(safeUrl(issueUrl))((document as AdfNode).content).trim();
  return markdown || null;
}
