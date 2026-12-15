import { createRequire } from 'node:module';
import path from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import type { Content } from 'pdfmake';
import {
  fileNameOf,
  loadSummary,
  MEETING_PATHS,
  MEETING_TYPES,
  reportWords,
  type LoadedSummary,
  type MeetingType,
  type SummaryLine,
} from './summary.ts';

// Every meeting's summary as a PDF to print or file, made on the server with
// pdfmake (which draws with pdfkit). It is set in Roboto, which pdfmake comes
// with: it covers German and the accented letters of the other European
// languages that use the Latin alphabet, as well as Greek and Cyrillic.

const fonts = path.dirname(createRequire(import.meta.url).resolve('pdfmake/fonts/Roboto/Roboto-Regular.ttf'));

/**
 * pdfmake, set up, loaded the first time a PDF is made. Loaded with the rest
 * of the server it would `require` a module (@noble/hashes) that Better Auth
 * is importing at the same moment, which Node refuses; it also keeps it out
 * of the server's start.
 */
let pdfmakeReady: ReturnType<typeof loadPdfmake> | undefined;
const loadPdfmake = () => import('pdfmake').then(({ default: pdfmake }) => {
  pdfmake.setFonts({
    Roboto: {
      normal: path.join(fonts, 'Roboto-Regular.ttf'),
      bold: path.join(fonts, 'Roboto-Medium.ttf'),
      italics: path.join(fonts, 'Roboto-Italic.ttf'),
      bolditalics: path.join(fonts, 'Roboto-MediumItalic.ttf'),
    },
  });
  // A summary is only text: the PDF never fetches anything, and reads no file but the fonts.
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy((file) => path.dirname(path.resolve(file)) === fonts);
  return pdfmake;
});

const INDENT = 14;
const MUTED = '#57606a';

/** A link if the whole line is a web address, as the summaries write a story's or an issue's. */
const linked = (text: string) => (/^https?:\/\/\S+$/.test(text) ? { link: text, color: '#0b57d0' } : {});

/** One line of the summary: a bullet with its text beside it, or plain text, indented as in the summary. */
function lineContent(line: SummaryLine): Content {
  const left = line.depth * INDENT;
  if (!line.bullet) return { text: line.text, ...linked(line.text), margin: [left, 1, 0, 1] };
  return {
    columns: [
      { text: line.depth === 0 ? '•' : '–', width: INDENT },
      { text: line.text, width: '*' },
    ],
    columnGap: 0,
    margin: [left, 2, 0, 1],
  };
}

/** The summary laid out on A4 pages: title, details, then each section, with page numbers at the foot. */
export async function summaryPdf(summary: Pick<LoadedSummary, 'title' | 'details' | 'sections' | 'locale'>) {
  const pdfmake = await (pdfmakeReady ??= loadPdfmake());
  const words = reportWords(summary.locale);
  const content: Content[] = [
    { text: summary.title, style: 'title' },
    { text: summary.details.join('   ·   '), style: 'details' },
  ];
  for (const section of summary.sections) {
    if (section.heading) content.push({ text: section.heading, style: 'heading', headlineLevel: 1 });
    content.push({ stack: section.lines.map(lineContent), margin: [0, 0, 0, 10] });
  }
  return pdfmake
    .createPdf({
      info: { title: summary.title, creator: 'OpenSCRUM', producer: 'OpenSCRUM' },
      language: summary.locale,
      pageSize: 'A4',
      pageMargins: [50, 50, 50, 60],
      defaultStyle: { font: 'Roboto', fontSize: 10.5, lineHeight: 1.2 },
      styles: {
        title: { fontSize: 18, bold: true, margin: [0, 0, 0, 6] },
        details: { color: MUTED, margin: [0, 0, 0, 18] },
        heading: { fontSize: 13, bold: true, margin: [0, 4, 0, 6] },
      },
      content,
      // A heading is never the last thing on a page.
      pageBreakBefore: (node, nodes) => node.headlineLevel === 1 && nodes.getFollowingNodesOnPage().length === 0,
      footer: (page, pages) => ({
        columns: [
          { text: summary.title, color: MUTED },
          { text: words.page(page, pages), color: MUTED, alignment: 'right', width: 'auto' },
        ],
        fontSize: 8,
        margin: [50, 20, 50, 0],
      }),
    })
    .getBuffer();
}

/** What each meeting's file is called after its name: "Sprint-12-estimates.pdf", as its other exports are. */
const FILE_SUFFIX: Record<MeetingType, string> = {
  planning: 'estimates',
  retrospective: 'retrospective',
  refinement: 'refinement',
  'health-check': 'health-check',
  standup: 'stand-up',
  'sprint-review': 'sprint-review',
  sprint: 'sprint-digest',
  capacity: 'capacity',
  'confidence-vote': 'confidence-vote',
};

/**
 * The Content-Disposition of a download: the name as it is for browsers that
 * read `filename*`, and with only ASCII letters for those that do not.
 */
export const attachment = (name: string) => {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replaceAll('"', '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

/** `GET …/summary.pdf` for every kind of meeting, beside its other exports. A stand-up's takes `?day=`. */
export const pdfRoutes: FastifyPluginAsync = async (app) => {
  // Everything here needs a signed-in member of an organisation, as the summaries do.
  app.addHook('preValidation', app.requireOrg);

  for (const type of MEETING_TYPES) {
    app.get<{ Params: { id: string }; Querystring: { day?: string } }>(
      `${MEETING_PATHS[type]}/summary.pdf`,
      async (request, reply) => {
        const summary = await loadSummary(app, request, type, request.params.id, request.query.day);
        const name = [fileNameOf(summary.name, type), FILE_SUFFIX[type], summary.day].filter(Boolean).join('-');
        return reply
          .header('content-type', 'application/pdf')
          .header('content-disposition', attachment(`${name}.pdf`))
          .send(await summaryPdf(summary));
      },
    );
  }
};
