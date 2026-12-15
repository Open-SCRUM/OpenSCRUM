import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { describe, test } from 'node:test';
import {
  createOrganisation,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  visitor,
  type Visitor,
} from './testing.ts';
import { attachment, summaryPdf } from './pdf.ts';
import type { SummaryDocument } from './summary.ts';

// ── Reading a PDF's text back ──────────────────────────────────────────────
//
// pdfmake writes each run of text as the numbers of its glyphs in a subset of
// the font, so the words are not in the file as they are. They are read back
// the way a PDF reader does: through the ToUnicode map each font carries.

type PdfObject = { dict: string; stream?: string };

function objectsOf(pdf: Buffer) {
  const objects = new Map<string, PdfObject>();
  for (const match of pdf.toString('latin1').matchAll(/(\d+) 0 obj\s*([\s\S]*?)endobj/g)) {
    const [, id, body] = match as unknown as [string, string, string];
    const at = body.indexOf('stream');
    if (at === -1) {
      objects.set(id, { dict: body });
      continue;
    }
    const dict = body.slice(0, at);
    let data = Buffer.from(body.slice(at + 'stream'.length).replace(/^\r?\n/, '').replace(/\r?\nendstream\s*$/, ''), 'latin1');
    if (/\/FlateDecode/.test(dict)) data = inflateSync(data);
    objects.set(id, { dict, stream: data.toString('latin1') });
  }
  return objects;
}

/** UTF-16 written in hex, which may be spaced: a ligature such as fi is `<0066 0069>`. */
const utf16 = (hex: string) =>
  String.fromCharCode(...(hex.replaceAll(' ', '').match(/.{4}/g) ?? []).map((unit) => parseInt(unit, 16)));

/** A ToUnicode map: glyph number to the text it stands for. */
function cmapOf(source: string) {
  const map = new Map<number, string>();
  for (const [, ranges = ''] of source.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, from = '', to = '', target = ''] of ranges.matchAll(/<(\w+)>\s*<(\w+)>\s*(\[[^\]]*\]|<\w+>)/g)) {
      const start = parseInt(from, 16);
      if (target.startsWith('[')) {
        [...target.matchAll(/<([\w ]+)>/g)].forEach(([, unit = ''], index) => map.set(start + index, utf16(unit)));
      } else {
        const first = parseInt(target.slice(1, -1), 16);
        for (let code = start; code <= parseInt(to, 16); code++) map.set(code, String.fromCharCode(first + code - start));
      }
    }
  }
  for (const [, chars = ''] of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, code = '', target = ''] of chars.matchAll(/<(\w+)>\s*<(\w+)>/g)) map.set(parseInt(code, 16), utf16(target));
  }
  return map;
}

/** The text of each page, a line for each line of text. */
function pdfPages(pdf: Buffer): string[] {
  const objects = objectsOf(pdf);
  const ref = (dict: string, key: string) => new RegExp(`/${key} (\\d+) 0 R`).exec(dict)?.[1];
  const pages = [...objects.values()].filter((object) => /\/Type \/Page\b/.test(object.dict));
  return pages.map((page) => {
    const resources = objects.get(ref(page.dict, 'Resources')!)!.dict;
    const fonts = new Map(
      [...(/\/Font <<([\s\S]*?)>>/.exec(resources)?.[1] ?? '').matchAll(/\/(\w+) (\d+) 0 R/g)].map(([, name = '', id = '']) => [
        name,
        cmapOf(objects.get(ref(objects.get(id)!.dict, 'ToUnicode')!)!.stream!),
      ]),
    );
    const content = objects.get(ref(page.dict, 'Contents')!)!.stream!;
    let font = new Map<number, string>();
    let y: string | undefined;
    let text = '';
    for (const [token = '', name, , lineY, shown] of content.matchAll(
      /\/(\w+) [\d.]+ Tf|1 0 0 1 ([\d.]+) ([\d.]+) Tm|\[([^\]]*)\] TJ/g,
    )) {
      if (name) font = fonts.get(name)!;
      else if (lineY) {
        if (y !== undefined && lineY !== y) text += '\n';
        y = lineY;
      } else if (shown !== undefined) {
        for (const [, hex = ''] of shown.matchAll(/<(\w+)>/g)) {
          text += (hex.match(/.{4}/g) ?? []).map((glyph) => font.get(parseInt(glyph, 16)) ?? '?').join('');
        }
      }
      void token;
    }
    return text;
  });
}

/** Checks that it is a whole PDF and returns its text, page by page. */
function readPdf(pdf: Buffer) {
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-'), 'starts as a PDF does');
  assert.match(text.trimEnd(), /%%EOF$/, 'ends as a PDF does');
  assert.match(text, /\nxref\n/, 'has its table of objects');
  return pdfPages(pdf);
}

// ── The layout ─────────────────────────────────────────────────────────────

const document = (extra: Partial<SummaryDocument> = {}): SummaryDocument => ({
  title: 'Größe – Sprint 12 retrospective',
  details: ['Team: Web', 'Date: 26 November 2026', '3 participants'],
  sections: [
    {
      heading: 'Went well',
      lines: [
        { depth: 0, bullet: true, text: 'Pairing helped (1 vote)' },
        { depth: 0, bullet: true, text: 'Slow pipeline (2 votes)' },
        { depth: 2, bullet: true, text: 'Builds were slow' },
      ],
    },
    { heading: 'Action items', lines: [{ depth: 0, bullet: true, text: 'Speed up CI (open, Zoë)' }] },
  ],
  ...extra,
});

describe('the PDF of a summary', () => {
  test('is a PDF with the title, the details and each section, in the font that has the accents', async () => {
    const [page = '', ...others] = readPdf(await summaryPdf({ ...document(), locale: 'en-GB' }));
    assert.equal(others.length, 0);
    const lines = page.split('\n');
    assert.equal(lines[0], 'Größe – Sprint 12 retrospective');
    assert.ok(page.includes('Team: Web'), page);
    assert.ok(page.includes('3 participants'), page);
    for (const text of ['Went well', 'Pairing helped (1 vote)', 'Builds were slow', 'Action items', 'Speed up CI (open, Zoë)']) {
      assert.ok(lines.some((line) => line.includes(text)), `${text} in\n${page}`);
    }
    assert.ok(!page.includes('?'), 'every character has a glyph');
    assert.ok(lines.at(-1)!.endsWith('Page 1 of 1'), page);
  });

  test('numbers its pages in the language of the summary', async () => {
    const many = Array.from({ length: 120 }, (_, index) => ({ depth: 0, bullet: true, text: `Karte ${index + 1}` }));
    const pages = readPdf(
      await summaryPdf({ ...document({ sections: [{ heading: 'Lief gut', lines: many }] }), locale: 'de' }),
    );
    assert.ok(pages.length >= 3, `${pages.length} pages`);
    pages.forEach((page, index) => assert.ok(page.endsWith(`Seite ${index + 1} von ${pages.length}`), page));
    // Nothing is lost between the pages.
    const all = pages.join('\n');
    for (const line of many) assert.ok(all.includes(line.text), line.text);
  });

  test('is downloaded with its name, whatever letters it has', () => {
    assert.equal(
      attachment('Größe-retrospective.pdf'),
      `attachment; filename="Gr__e-retrospective.pdf"; filename*=UTF-8''Gr%C3%B6%C3%9Fe-retrospective.pdf`,
    );
  });
});

// ── Every kind of meeting ──────────────────────────────────────────────────

const post = async (call: Visitor, path: string, body?: object) => {
  const response = await call('POST', path, body);
  assert.ok(response.statusCode < 300, `${path}: ${response.statusCode} ${response.body}`);
  return response.statusCode === 204 ? undefined : response.json();
};

/** Starts each kind of meeting with something in it, ready for its summary, and gives its address. */
const meetings: Record<string, (owner: Visitor, member: Visitor, teamId: string) => Promise<{ base: string; title: string }>> = {
  async planning(owner, member, teamId) {
    const { id } = await post(owner, '/api/planning/sessions', { name: 'Sprint 12' });
    const base = `/api/planning/sessions/${id}`;
    await post(owner, `${base}/team`, { teamId });
    await post(owner, `${base}/stories`, { title: 'Login page' });
    await post(owner, `${base}/vote`, { value: '5' });
    await post(member, `${base}/vote`, { value: '8' });
    await post(owner, `${base}/reveal`);
    await post(owner, `${base}/estimate`, { value: '5' });
    return { base, title: 'Sprint 12 – estimates' };
  },
  async retrospective(owner, member, teamId) {
    const { id } = await post(owner, '/api/retrospectives', { name: 'Sprint 12' });
    const base = `/api/retrospectives/${id}`;
    await post(owner, `${base}/team`, { teamId });
    await post(member, `${base}/cards`, { column: 'went-well', text: 'Pairing hat geholfen' });
    await post(owner, `${base}/cards`, { column: 'to-improve', text: 'Builds were slow' });
    for (const from of ['write', 'group', 'vote']) await post(owner, `${base}/next`, { from });
    return { base, title: 'Sprint 12 – retrospective' };
  },
  async refinement(owner, member, teamId) {
    const { id } = await post(owner, '/api/refinements', { name: 'Backlog refinement' });
    const base = `/api/refinements/${id}`;
    await post(owner, `${base}/team`, { teamId });
    await post(owner, `${base}/stories`, { title: 'Sign in' });
    await post(owner, `${base}/understanding`, { value: 'up' });
    await post(member, `${base}/understanding`, { value: 'down' });
    return { base, title: 'Backlog refinement – refinement' };
  },
  async 'health-check'(owner, member, teamId) {
    const { id } = await post(owner, '/api/health-checks', { name: 'Team health check' });
    const base = `/api/health-checks/${id}`;
    await post(owner, `${base}/team`, { teamId });
    await post(owner, `${base}/start`);
    const { areas } = (await owner('GET', base)).json() as { areas: { id: string }[] };
    for (const call of [owner, member]) await post(call, `${base}/votes`, { areaId: areas[0]!.id, rating: 'green' });
    await post(owner, `${base}/reveal`);
    return { base, title: 'Team health check – team health check' };
  },
  async standup(owner, member, teamId) {
    const { id } = await post(owner, '/api/standups', { name: 'Web daily' });
    const base = `/api/standups/${id}`;
    await post(owner, `${base}/team`, { teamId });
    const { day } = (await owner('GET', base)).json() as { day: string };
    await post(member, `${base}/answers`, { day, answers: ['Fixed login', 'Reset page', ''] });
    await post(owner, `${base}/answers`, { day, answers: ['', '', 'Waiting for keys'] });
    return { base, title: 'Web daily – stand-up' };
  },
  async 'confidence-vote'(owner, member, teamId) {
    const { id } = await post(owner, '/api/confidence-votes', { name: 'Sprint 12 confidence', teamId });
    const base = `/api/confidence-votes/${id}`;
    await post(owner, `${base}/vote`, { value: 4 });
    await post(member, `${base}/vote`, { value: 2 });
    await post(owner, `${base}/reveal`);
    return { base, title: 'Sprint 12 confidence – confidence vote' };
  },
};

describe('the PDF of every kind of meeting', () => {
  for (const [type, make] of Object.entries(meetings)) {
    test(`${type}: downloads with the title, the team, the date and who took part`, async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const { id: teamId } = await post(owner, '/api/teams', { name: 'Web' });
      const { base, title } = await make(owner, member, teamId);

      const response = await member('GET', `${base}/summary.pdf`);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.headers['content-type'], 'application/pdf');
      assert.match(String(response.headers['content-disposition']), /^attachment; filename=".+\.pdf"/);
      const pages = readPdf(response.rawPayload);
      const page = pages[0] ?? '';
      const [first = ''] = page.split('\n');
      assert.ok(first.startsWith(title), `${first} starts with ${title}`);
      assert.ok(page.includes('Team: Web'), page);
      assert.ok(page.includes('2 participants'), page);
      assert.ok(page.includes(String(new Date().getFullYear())), page);
      assert.ok(pages.at(-1)!.endsWith(`Page ${pages.length} of ${pages.length}`));
    });
  }

  test('is written in the language of whoever downloads it', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id: teamId } = await post(owner, '/api/teams', { name: 'Web' });
    const { base } = await meetings.planning!(owner, member, teamId);
    await owner('POST', '/api/auth/update-user', { locale: 'de' });
    const [page = ''] = readPdf((await owner('GET', `${base}/summary.pdf`)).rawPayload);
    assert.ok(page.startsWith('Sprint 12 – Schätzungen'), page);
    assert.ok(page.includes('2 Teilnehmer:innen'), page);
    assert.ok(page.endsWith('Seite 1 von 1'), page);
  });

  test('is only for whoever may see the summary', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id: teamId } = await post(owner, '/api/teams', { name: 'Web' });
    const { base } = await meetings.retrospective!(owner, member, teamId);
    assert.equal((await visitor(selfHosted)('GET', `${base}/summary.pdf`)).statusCode, 401);

    const stranger = visitor(hosted);
    await signUp(stranger, 'stranger@example.com');
    await createOrganisation(stranger, 'Other');
    assert.equal((await stranger('GET', `${base}/summary.pdf`)).statusCode, 404);
    assert.equal((await stranger('GET', '/api/retrospectives/not-an-id/summary.pdf')).statusCode, 404);
  });

  test('is not there before the summary is', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { id } = await post(owner, '/api/health-checks', { name: 'Team health check' });
    const response = await owner('GET', `/api/health-checks/${id}/summary.pdf`);
    assert.equal(response.statusCode, 409);
    assert.equal(response.json().message, 'The summary is available once the votes are revealed.');
  });
});
