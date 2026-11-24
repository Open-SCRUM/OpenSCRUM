// What a story's description becomes when it is sent back to its tracker:
// the acceptance criteria written into it as a section of their own, and the
// Markdown turned into the tracker's format. Linear takes Markdown as it is.

import { adfBlockToMarkdown, type AdfNode } from './adf.ts';
import { keepUnchanged, markdownBlocks, type AdfDocument } from './markdown.ts';
import { adfBlockToWiki, wikiBlocks } from './wiki.ts';

/** The heading the acceptance criteria are written under. */
export const CRITERIA_HEADING = 'Acceptance criteria';

/** Backslash-escapes everything Markdown could read as formatting, as adf.ts does. */
const escape = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!|~<>]/g, '\\$&');

/** The acceptance criteria as a Markdown section: a heading, then a checklist with the done ones ticked. */
export function criteriaSection(criteria: readonly { text: string; done: boolean }[]): string {
  return [
    `## ${CRITERIA_HEADING}`,
    '',
    ...criteria.map(({ text, done }) => `- [${done ? 'x' : ' '}] ${escape(text.replace(/\s+/g, ' ').trim())}`),
  ].join('\n');
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
const CRITERIA = new RegExp(`^ {0,3}(#{1,6})[ \\t]+${CRITERIA_HEADING}[ \\t]*#*[ \\t]*$`, 'i');

/**
 * `description` with its acceptance criteria section replaced by `criteria`.
 * The section is found by its heading, and runs to the next heading of the
 * same level or above. Without one it is added at the end. The rest of the
 * description is left as it is, and so is all of it when there are no criteria.
 */
export function withCriteria(
  description: string | null,
  criteria: readonly { text: string; done: boolean }[],
): string | null {
  // A section another meeting wrote is not taken out by one that has none.
  if (criteria.length === 0) return description;
  const lines = (description ?? '').replace(/\r\n?/g, '\n').split('\n');
  let start = -1;
  let end = lines.length;
  let level = 0;
  let fenced = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced) continue;
    if (start === -1) {
      const found = CRITERIA.exec(line);
      if (found) {
        start = index;
        level = found[1]!.length;
      }
    } else {
      const heading = HEADING.exec(line);
      if (heading && heading[1]!.length <= level) {
        end = index;
        break;
      }
    }
  }

  const section = criteriaSection(criteria);
  const before = (start === -1 ? lines : lines.slice(0, start)).join('\n').trimEnd();
  const after = start === -1 ? '' : lines.slice(end).join('\n').trim();
  return [before, section, after].filter(Boolean).join('\n\n') || null;
}

/**
 * A description for Jira Cloud: the Markdown as ADF. Each block nobody
 * changed is sent as it is in `previous` (the issue's description now), so
 * what Markdown cannot hold, such as an attachment or a mention, is kept.
 * `issueUrl` is the issue's address, which attachments were shown linking to.
 */
export function adfDescription(markdown: string | null, previous: unknown, issueUrl: string): AdfDocument {
  const old =
    previous && typeof previous === 'object' && Array.isArray((previous as AdfNode).content)
      ? ((previous as AdfNode).content ?? [])
      : [];
  const blocks = keepUnchanged(
    markdownBlocks(markdown),
    old.map((node) => ({ markdown: adfBlockToMarkdown(node, issueUrl), value: node })),
  );
  return { type: 'doc', version: 1, content: blocks.map((block) => ('kept' in block ? block.kept : block.node)) };
}

/**
 * A description for Jira Data Center: the Markdown as wiki markup, keeping
 * the markup of each block nobody changed, as `adfDescription` does.
 */
export function wikiDescription(markdown: string | null, previous: unknown): string {
  const old = wikiBlocks(previous).map((block) => ({ markdown: adfBlockToMarkdown(block.node), value: block.source }));
  return keepUnchanged(markdownBlocks(markdown), old)
    .map((block) => ('kept' in block ? block.kept : adfBlockToWiki(block.node)))
    .filter((text) => text.trim() !== '')
    .join('\n\n');
}
