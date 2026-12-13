#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadApp(extraGlobals = {}) {
  const win = {
    location: { href: 'http://localhost:8080/' },
    localStorage: (() => {
      const m = new Map();
      return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
      };
    })(),
    ...extraGlobals,
  };
  win.window = win;
  const ctx = vm.createContext({
    window: win,
    localStorage: win.localStorage,
    console,
    URL,
    Blob,
    Set,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
    Response, TextEncoder, TextDecoder, CompressionStream, DecompressionStream, atob, btoa, Uint8Array,
    encodeURIComponent,
    decodeURIComponent,
    fetch: extraGlobals.fetch || (() => Promise.reject(new Error('unexpected fetch'))),
    DOMParser: extraGlobals.DOMParser,
    document: extraGlobals.document,
  });

  const files = [
    'js/core/util.js',
    'js/core/names.js',
    'js/sources/openalex.js',
    'js/sources/crossref.js',
    'js/sources/semanticscholar.js',
    'js/sources/scholar.js',
    'js/analysis/resolver.js',
    'js/analysis/independence.js',
    'js/analysis/impact.js',
    'js/analysis/contexts.js',
    'js/analysis/profile.js',
    'js/report/exports.js',
    'js/report/evidence.js',
    'js/app/store.js',
  ];
  for (const f of files) {
    const code = fs.readFileSync(path.join(ROOT, f), 'utf8');
    vm.runInContext(code, ctx, { filename: f });
  }
  return win;
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

/* ---------------- util.js ---------------- */
test('util: normalizeDoi strips URLs, www, doi:, percent-encoding, trailing punctuation', () => {
  const { normalizeDoi, isValidDoi } = loadApp().Util;
  assert.equal(normalizeDoi('https://doi.org/10.1038/s41586-021-03819-2.'), '10.1038/s41586-021-03819-2');
  assert.equal(normalizeDoi('http://dx.doi.org/10.1021%2Facs.chemmater.0c01234;'), '10.1021/acs.chemmater.0c01234');
  assert.equal(normalizeDoi('https://www.doi.org/10.1103/PhysRevB.101.014101'), '10.1103/physrevb.101.014101');
  assert.equal(normalizeDoi('DOI: 10.1016/j.commatsci.2020.110123,'), '10.1016/j.commatsci.2020.110123');
  assert.equal(isValidDoi('10.1038/s41586-021-03819-2'), true);
  assert.equal(isValidDoi('https://openalex.org/W2741809807'), false);
  assert.equal(isValidDoi('649def34f8be52c8b66281af98ae884c09aef38b'), false);
});

test('util: cleanText strips HTML tags without eating math inequalities', () => {
  const { cleanText } = loadApp().Util;
  assert.equal(cleanText('Ga<sub>2</sub>O<sub>3</sub> defects for T < Tc and E > 0'), 'Ga2O3 defects for T < Tc and E > 0');
  assert.equal(cleanText('<i>Ab initio</i> Ga$_2$O$_3$ &amp; AlN'), 'Ab initio Ga_2O_3 & AlN');
});

test('util: pdfSafe transliterates Greek, math, and non-Latin-1 letters to Latin-1', () => {
  const { pdfSafe } = loadApp().Util;
  const out = pdfSafe('β-Ga₂O₃ ≥ 4.8 eV — Søren Włodarczyk & Weiß ∞');
  assert.equal(out, 'beta-Ga2O3 >= 4.8 eV - Soren Wlodarczyk & Weiss inf');
  for (const ch of out) assert.ok(ch.codePointAt(0) <= 0xff);
});

test('util: fetchJSON fails fast on permanent 403 without retrying', async () => {
  let calls = 0;
  const win = loadApp({
    fetch: async () => {
      calls++;
      return { ok: false, status: 403, headers: { get: () => null } };
    },
  });
  await assert.rejects(() => win.Util.fetchJSON('https://example.org/x', { retries: 4 }), /HTTP 403/);
  assert.equal(calls, 1);
});

/* ---------------- names.js ---------------- */
test('names: hyphenated and double surnames match across formats', () => {
  const { NameMatcher } = loadApp().Names;
  const m = new NameMatcher([]);
  assert.equal(m.same('Ana Garcia-Lopez', 'Garcia-Lopez, Ana'), true);
  assert.equal(m.same('Ana Garcia-Lopez', 'A. Garcia-Lopez'), true);
  assert.equal(m.same('Ana Garcia-Lopez', 'Ana Garcia Lopez'), true);
  assert.equal(m.same('Ana Garcia-Lopez', 'Carlos Garcia-Lopez'), false);
});

test('names: apostrophe surnames match across formats', () => {
  const { NameMatcher } = loadApp().Names;
  const m = new NameMatcher([]);
  assert.equal(m.same("Conan O'Brien", "O'Brien, Conan"), true);
  assert.equal(m.same("Conan O'Brien", 'C. OBrien'), true);
  assert.equal(m.same("Maria D'Angelo", "D'Angelo, M."), true);
});

test('names: comma before generational/credential suffix does not invert surname', () => {
  const { NameMatcher, parseName } = loadApp().Names;
  const m = new NameMatcher([]);
  assert.equal(parseName('John Smith, Jr.').last, 'smith');
  assert.equal(m.same('John Smith, Jr.', 'John Smith'), true);
  assert.equal(m.same('Smith, John, III', 'J. Smith'), true);
  assert.equal(m.same('Jane Doe, PhD', 'J. Doe'), true);
  assert.equal(m.same('Jane Doe, M.D.', 'Jane Doe'), true);
  assert.deepEqual([...parseName('John V. Smith').initials], ['j', 'v']);
  assert.equal(m.same('John V. Smith', 'John K. Smith'), false);
});

test('names: Google Scholar concatenated initials split cleanly without breaking ALL CAPS names', () => {
  const { NameMatcher, parseName } = loadApp().Names;
  const m = new NameMatcher([]);
  assert.deepEqual([...parseName('MH Rahman').initials], ['m', 'h']);
  assert.equal(m.same('MH Rahman', 'Md Habibur Rahman'), true);
  assert.equal(m.same('MH Rahman', 'M. K. Rahman'), false);
  assert.equal(m.same('Md Habibur Rahman', 'Mohammad Habibur Rahman'), true);
  assert.equal(m.same('LI WEI', 'Li Wei'), true);
  assert.equal(m.same('JOHN SMITH', 'John Smith'), true);
});

test('names: non-decomposing Latin characters fold cleanly', () => {
  const { NameMatcher } = loadApp().Names;
  const m = new NameMatcher([]);
  assert.equal(m.same('Søren Møller', 'Soren Moller'), true);
  assert.equal(m.same('Jan Włodarczyk', 'J. Wlodarczyk'), true);
  assert.equal(m.same('Hans Weiß', 'H. Weiss'), true);
  assert.equal(m.same('Marko Đorđević', 'M. Dordevic'), true);
});

test('names: hyphenated given names and junk author tokens', () => {
  const { NameMatcher, parseName } = loadApp().Names;
  const m = new NameMatcher([]);
  assert.equal(m.same('Jean-Luc Picard', 'J.-L. Picard'), true);
  assert.equal(m.same('Jean-Luc Picard', 'J. Picard'), true);
  assert.equal(m.same('Jean-Luc Picard', 'J. R. Picard'), false);
  assert.equal(parseName('et al.').last, '');
  assert.equal(m.same('et al.', 'et al.'), false);
});

/* ---------------- scholar.js ---------------- */
test('scholar: parseProfileText handles highly cited papers with 1900-2099 citation count', () => {
  const { parseProfileText } = loadApp().Scholar;
  const sample = [
    'Title', 'Cited by', 'Year',
    'Attention Is All You Need for Materials Discovery',
    'A Smith, B Jones',
    'Nature Communications 12 (1), 1-10, 2021',
    '2024',
    '2021',
    'Another Paper on Point Defects in Wide Bandgap Oxides',
    'A Smith, C Lee',
    'Physical Review B 105, 125201, 2022',
    '42',
    '*',
    '2022',
  ].join('\n');
  const parsed = parseProfileText(sample);
  assert.equal(parsed.papers.length, 2);
  assert.equal(parsed.papers[0].citedBy, 2024);
  assert.equal(parsed.papers[0].year, 2021);
  assert.equal(parsed.papers[1].citedBy, 42);
  assert.equal(parsed.papers[1].year, 2022);
});

/* ---------------- semanticscholar.js ---------------- */
test('semanticscholar: toS2PaperId only prefixes real DOIs and rejects OpenAlex URLs', () => {
  const { toS2PaperId } = loadApp().SemanticScholar;
  assert.equal(toS2PaperId('10.1038/s41586-021-03819-2'), 'DOI:10.1038/s41586-021-03819-2');
  assert.equal(toS2PaperId('https://doi.org/10.1038/s41586-021-03819-2'), 'DOI:10.1038/s41586-021-03819-2');
  assert.equal(toS2PaperId('649def34f8be52c8b66281af98ae884c09aef38b'), '649def34f8be52c8b66281af98ae884c09aef38b');
  assert.equal(toS2PaperId('https://openalex.org/W2741809807'), null);
});

test('semanticscholar: getCitingPapers sends x-api-key header when configured', async () => {
  let seenHeaders = null;
  const win = loadApp({
    fetch: async (_url, opts) => {
      seenHeaders = opts.headers;
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: [] }) };
    },
  });
  win.Util.AppConfig.s2ApiKey = 'test-s2-key';
  await win.SemanticScholar.getCitingPapers('10.1038/s41586-021-03819-2');
  assert.equal(seenHeaders['x-api-key'], 'test-s2-key');
});

/* ---------------- resolver.js ---------------- */
test('resolver: falls back to Crossref when OpenAlex returns only weak candidates', async () => {
  const win = loadApp();
  win.OpenAlex.searchByTitle = async () => [{
    openalexId: 'https://openalex.org/W111', doi: null,
    title: 'Completely Unrelated Organic Synthesis Study', year: 2020,
    venue: 'J Org Chem', authors: [{ name: 'Someone Else' }],
  }];
  win.Crossref.searchByTitle = async () => [{
    openalexId: null, doi: '10.1103/physrevb.105.014101',
    title: 'Native Point Defects in Wide Bandgap Nitride Semiconductors', year: 2022,
    venue: 'Physical Review B', authors: [{ name: 'Md Habibur Rahman' }],
  }];
  win.OpenAlex.getByDoi = async () => ({
    openalexId: 'https://openalex.org/W222', doi: '10.1103/physrevb.105.014101',
    title: 'Native Point Defects in Wide Bandgap Nitride Semiconductors', year: 2022,
    venue: 'Physical Review B', authors: [{ name: 'Md Habibur Rahman', orcid: '0000-0001-0000-0001' }],
  });
  const paper = { title: 'Native Point Defects in Wide Bandgap Nitride Semiconductors', year: 2022, scholarAuthors: 'MH Rahman' };
  await win.Resolver.resolvePaper(paper);
  assert.equal(paper.resolveStatus, 'resolved');
  assert.equal(paper.openalexId, 'https://openalex.org/W222');
  assert.equal(paper.doi, '10.1103/physrevb.105.014101');
});

test('resolver: preserves OpenAlex id when DOI fallback pulls authors from Crossref', async () => {
  const win = loadApp();
  win.OpenAlex.getByDoi = async () => ({
    openalexId: 'https://openalex.org/W333', doi: '10.1000/test', title: 'Test Paper', year: 2023, authors: [],
  });
  win.Crossref.getByDoi = async () => ({
    openalexId: null, doi: '10.1000/test', title: 'Test Paper', year: 2023, authors: [{ name: 'Alice Chen' }],
  });
  const paper = { title: 'Test Paper', doi: '10.1000/test' };
  await win.Resolver.resolvePaper(paper);
  assert.equal(paper.resolveStatus, 'resolved');
  assert.equal(paper.openalexId, 'https://openalex.org/W333');
  assert.equal(paper.authors.length, 1);
});

/* ---------------- impact.js ---------------- */
test('impact: skips JCR banner rows and picks plain JIF over JIF Quartile', () => {
  const { ImpactIndex } = loadApp().Impact;
  const rows = [
    ['Journal Data Filtered By: Selected JCR Year: 2023'],
    ['Selected Editions: SCIE'],
    ['Journal name', 'ISSN', 'eISSN', 'JIF Quartile', 'JIF Percentile', '2023 JIF', '5 Year JIF'],
    ['Nature Materials', '1476-1122', '1476-4660', 'Q1', '99.5', '37.2', '42.1'],
    ['Physical Review B', '2469-9950', '2469-9969', 'Q2', '70.0', '3.2', '3.5'],
  ];
  const idx = new ImpactIndex(rows, 'Clarivate JCR 2023');
  assert.equal(idx.headerRow, 2);
  assert.equal(idx.count, 2);
  assert.equal(idx.lookup({ issn_l: '1476-4660', venue: 'Nature Materials' }).if, 37.2);
  assert.equal(idx.lookup({ venue: 'Physical Review B' }).if, 3.2);
});

test('impact: fromOpenAlexSources indexes all ISSNs without inflating count', () => {
  const { fromOpenAlexSources } = loadApp().Impact;
  const idx = fromOpenAlexSources([
    { name: 'Journal A', issn_l: '1111-1111', issn: ['2222-2222', '1111-1111', '3333-3333'], metric: 10.0 },
  ]);
  assert.equal(idx.count, 1);
  assert.equal(idx.lookup({ issn: ['2222-2222'] }).if, 10);
  assert.equal(idx.lookup({ issn: ['3333-3333'] }).if, 10);
  const rec = { venue: 'Missing Journal' };
  idx.apply(rec);
  assert.match(rec.impactFactorSource, /OpenAlex/);
});

/* ---------------- independence.js ---------------- */
test('independence: empty cited authors stays unverified and ORCID catches surname changes', () => {
  const win = loadApp();
  const { classifyOne, mergeCiting, assignCategory } = win.Independence;
  const matcher = new win.Names.NameMatcher([]);

  const emptyCited = classifyOne({ authors: [] }, { authors: [{ name: 'Bob Lee' }] }, matcher);
  assert.equal(emptyCited.classification, 'unverified');

  const orcidHit = classifyOne(
    { authors: [{ name: 'Jane Maiden', orcid: 'https://orcid.org/0000-0002-1825-0097' }] },
    { authors: [{ name: 'Jane Married', orcid: '0000-0002-1825-0097' }] },
    matcher,
  );
  assert.equal(orcidHit.classification, 'dependent');
  assert.equal(orcidHit.sharedAuthors[0].viaOrcid, '0000-0002-1825-0097');

  const merged = mergeCiting(
    [{ openalexId: 'W1', title: 'Same Paper Without DOI', year: 2024 }],
    [{ s2Id: 'abc', title: 'Same Paper Without DOI!', year: 2024 }],
  );
  assert.equal(merged.length, 1);

  const highImpact = { classification: 'independent', impactFactor: 10.0 };
  assignCategory(highImpact);
  assert.match(highImpact.citationCategory, /high-impact/);
});

test('independence: reclassify drops excluded papers and updates IF on manual overrides', () => {
  const win = loadApp();
  const idx = new win.Impact.ImpactIndex([
    ['Journal', 'ISSN', 'JIF'],
    ['Nature', '0028-0836', '50.5'],
  ], 'JCR');
  const project = {
    papers: [
      { id: 'p1', title: 'Paper 1', include: true, authorsVerified: true, openalexId: 'W1', authors: [{ name: 'Alice Smith' }] },
      { id: 'p2', title: 'Paper 2', include: false, authorsVerified: true, openalexId: 'W2', authors: [{ name: 'Alice Smith' }] },
    ],
    aliases: [],
  };
  const citations = [
    { id: 'c1', citedPaperId: 'p1', citedPaperTitle: 'Paper 1', citingTitle: 'C1', citingAuthors: ['Bob Jones'], venue: 'Nature', issn_l: '0028-0836', classification: 'independent', manualVerified: true },
    { id: 'c2', citedPaperId: 'p2', citedPaperTitle: 'Paper 2', citingTitle: 'C2', citingAuthors: ['Carl Wu'], venue: 'Nature', classification: 'independent', manualVerified: false },
  ];
  const out = win.Independence.reclassify(project, citations, idx);
  assert.equal(out.citations.length, 1);
  assert.equal(out.citations[0].impactFactor, 50.5);
  assert.equal(out.analyzedPaperCount, 1);
});

/* ---------------- exports.js ---------------- */
test('exports: csvEscape handles CR/LF and neutralizes spreadsheet formulas', () => {
  const { csvEscape } = loadApp().Exports;
  assert.equal(csvEscape('=SUM(A1:A5)'), "'=SUM(A1:A5)");
  assert.equal(csvEscape('+10% improvement'), "'+10% improvement");
  assert.equal(csvEscape('-0.5'), '-0.5');
  assert.equal(csvEscape('- see table'), "'- see table");
  assert.equal(csvEscape('Line 1\r\nLine 2'), '"Line 1\r\nLine 2"');
});

/* ---------------- store.js ---------------- */
test('store: normalizeProject fills missing fields from older saved JSON', async () => {
  const win = loadApp();
  const fakeFile = { text: async () => JSON.stringify({ meta: { authorConfirmedName: 'Test' }, papers: [] }) };
  const loaded = await win.Store.loadFromFile(fakeFile);
  assert.deepEqual([...loaded.aliases], []);
  assert.deepEqual([...loaded.manualLog], []);
  assert.deepEqual([...loaded.ignoredCoauthors], []);
  assert.deepEqual([...loaded.meta.authorNameVariants], []);
});

test('evidence: buildKey collects independent titles only and bookmarklet guards short prefixes', () => {
  const win = loadApp();
  const project = {
    meta: { authorConfirmedName: 'Alice Smith' },
    analysis: {
      citations: [
        { citedPaperId: 'p1', citedPaperTitle: 'Wide Bandgap Defects', citingTitle: 'First Independent Study on Wide Bandgap Oxides', classification: 'independent' },
        { citedPaperId: 'p1', citedPaperTitle: 'Wide Bandgap Defects', citingTitle: 'Dependent Follow-up Study', classification: 'dependent' },
      ],
    },
  };
  const key = win.Evidence.buildKey(project);
  assert.equal(key.papers.length, 1);
  assert.equal(key.papers[0].independent.length, 1);
  assert.match(decodeURIComponent(win.Evidence.bookmarkletHref()), /n\.length>=25/);
});

/* ---------------- contexts.js ---------------- */
test('contexts: ignores empty titles and preserves existing contexts on duplicate empty S2 row', async () => {
  const win = loadApp();
  win.SemanticScholar.getCitationContexts = async () => [
    { doi: '10.1000/c1', title: 'Citing One', contexts: ['We follow their DFT setup.'], intents: ['methodology'], isInfluential: true },
    { doi: '10.1000/c1', title: 'Citing One', contexts: [], intents: [], isInfluential: false },
    { doi: null, title: '', contexts: ['Should not match empty title'], intents: ['background'], isInfluential: false },
  ];
  const project = {
    papers: [{ id: 'p1', title: 'My Paper', include: true, doi: '10.1000/p1', openalexId: 'W1' }],
    analysis: {
      citations: [
        { id: 'c1', citedPaperId: 'p1', doi: '10.1000/c1', citingTitle: 'Citing One' },
        { id: 'c2', citedPaperId: 'p1', doi: null, citingTitle: '' },
      ],
    },
  };
  const stats = await win.Contexts.enrich(project);
  assert.equal(stats.matched, 1);
  assert.equal(stats.withContext, 1);
  assert.deepEqual([...project.analysis.citations[0].contexts], ['We follow their DFT setup.']);
  assert.equal(project.analysis.citations[1].notability, 'Unknown');
});

/* ---------------- large records ---------------- */

/**
 * A stand-in for the OpenAlex works list. It follows the rules of the live
 * service: 200 results per page, page numbers reach the first 10,000 results,
 * and cursor paging past the first page needs an API key.
 */
function fakeOpenAlex({ total, yearSpan = 10, dependentEvery = 10, bigTeamEvery = 0, owner = 'Jane Q. Example' }) {
  const log = { calls: 0, pageCalls: 0, cursorCalls: 0, groupCalls: 0, singles: 0 };
  const yearOf = (i) => 2015 + (i % yearSpan);
  const work = (i) => {
    const names = [`Aron${i} Kowalski${i % 4000}`, `Bea${i} Lindqvist${i % 3000}`, `Chen${i} Okafor${i % 2000}`];
    if (dependentEvery && i % dependentEvery === 0) names.push(owner);
    const big = bigTeamEvery && i % bigTeamEvery === 1;
    return {
      id: `https://openalex.org/W${1000000 + i}`,
      doi: `https://doi.org/10.5555/citing.${i}`,
      title: `Citing study ${i} on defect chemistry`,
      publication_year: yearOf(i),
      type: 'article',
      cited_by_count: i % 300,
      is_authors_truncated: !!big,
      authorships: names.map((n) => ({ author: { display_name: n }, institutions: [] })),
      primary_location: { source: { id: `https://openalex.org/S${i % 50}`, display_name: `Journal ${i % 50}`, issn_l: null, issn: [] } },
    };
  };
  const json = (status, body) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (h) => ({ 'x-ratelimit-limit': '1000', 'x-ratelimit-remaining': '900', 'x-ratelimit-reset': '3600' }[String(h).toLowerCase()] || null) },
    json: async () => body,
  });
  const fetch = async (url) => {
    log.calls++;
    const u = new URL(url);
    const single = u.pathname.match(/\/works\/W(\d+)$/);
    if (single) {
      log.singles++;
      const i = Number(single[1]) - 1000000;
      const w = work(i);
      // The full list of a big-team paper: 150 names, the owner at position 140 on every other one.
      const full = Array.from({ length: 150 }, (_, k) => ({ author: { display_name: k === 140 && i % 2 === 1 ? owner : `Team${k} Member${i}x${k}` } }));
      return json(200, { id: w.id, authorships: full });
    }
    const filter = u.searchParams.get('filter') || '';
    const ym = filter.match(/publication_year:(\d{4})/);
    const ids = [];
    for (let i = 0; i < total; i++) if (!ym || yearOf(i) === Number(ym[1])) ids.push(i);
    if (u.searchParams.get('group_by') === 'publication_year') {
      log.groupCalls++;
      const counts = {};
      for (const i of ids) counts[yearOf(i)] = (counts[yearOf(i)] || 0) + 1;
      return json(200, { meta: { count: ids.length }, group_by: Object.entries(counts).map(([key, count]) => ({ key, count })) });
    }
    const per = Number(u.searchParams.get('per-page') || 25);
    let start = 0, next = null;
    if (u.searchParams.has('cursor')) {
      log.cursorCalls++;
      const cur = u.searchParams.get('cursor');
      if (cur !== '*' && !u.searchParams.get('api_key')) return json(401, { message: 'API key required for cursor paging' });
      start = cur === '*' ? 0 : Number(cur);
      next = start + per < ids.length ? String(start + per) : null;
    } else {
      log.pageCalls++;
      const page = Number(u.searchParams.get('page') || 1);
      if (page * per > 10000) return json(400, { message: 'Maximum results size of 10,000 records is exceeded' });
      start = (page - 1) * per;
    }
    return json(200, { meta: { count: ids.length, next_cursor: next }, results: ids.slice(start, start + per).map(work) });
  };
  return { fetch, log };
}

const bigPaper = () => ({
  id: 'p1', title: 'A widely cited paper', include: true, authorsVerified: true,
  openalexId: 'https://openalex.org/W1', authors: [{ name: 'Jane Q. Example' }, { name: 'Omar Haddad' }],
});

test('names: indexed author matching gives the same pairs as comparing every pair', () => {
  const win = loadApp();
  const matcher = new win.Names.NameMatcher([
    { id: 'g1', names: ['Md Habibur Rahman', 'Habib Rahman', 'M. H. Rahman'] },
    { id: 'g2', names: ['Xiaoli Wang', 'Shirley Wang'] },
  ]);
  const given = ['Ana', 'Wei', 'Md Habibur', 'J.', 'Jean-Luc', 'Shirley', 'O.', 'María José', 'K', 'Habib', 'Xiaoli', ''];
  const family = ['Garcia-Lopez', 'Garcia Lopez', 'Lopez', 'Rahman', "O'Brien", 'Wang', 'van der Berg', 'Smith', 'Kim'];
  const pool = [];
  for (const g of given) for (const f of family) pool.push(`${g} ${f}`.trim());
  pool.push('Rahman, Md Habibur', 'Wang, X.', 'Lopez, Ana Garcia', 'MH Rahman', 'A Garcia-Lopez');
  const cited = pool.filter((_, i) => i % 3 !== 1);
  const citing = pool.filter((_, i) => i % 2 === 0).reverse();
  const brute = [];
  const seen = new Set();
  for (const c of cited) for (const d of citing) {
    if (matcher.same(c, d) && !seen.has(`${c}||${d}`)) { seen.add(`${c}||${d}`); brute.push({ cited: c, citing: d }); }
  }
  const fast = matcher.sharedAuthors(cited, citing);
  assert.ok(brute.length > 50, 'the sample must contain real matches');
  assert.deepEqual(JSON.parse(JSON.stringify(fast)), brute);
  assert.deepEqual(JSON.parse(JSON.stringify(matcher.sharedAuthors(matcher.indexNames(cited), citing))), brute);
});

test('openalex: pages by number without a key and by cursor with one', async () => {
  const a = fakeOpenAlex({ total: 450 });
  const noKey = loadApp({ fetch: a.fetch });
  const r1 = await noKey.OpenAlex.getCitingWorks('W1');
  assert.equal(r1.works.length, 450);
  assert.equal(a.log.cursorCalls, 0);
  assert.equal(a.log.pageCalls, 3);

  const b = fakeOpenAlex({ total: 450 });
  const withKey = loadApp({ fetch: b.fetch });
  withKey.Util.AppConfig.openAlexApiKey = 'test-key';
  const r2 = await withKey.OpenAlex.getCitingWorks('W1');
  assert.equal(r2.works.length, 450);
  assert.equal(b.log.pageCalls, 0);
  assert.equal(b.log.cursorCalls, 3);
});

test('util: a spent daily budget stops at once and says when it resets', async () => {
  let calls = 0;
  const win = loadApp({
    fetch: async () => {
      calls++;
      return { ok: false, status: 429, headers: { get: () => null },
        json: async () => ({ error: 'Rate limit exceeded', reason: 'daily_budget' }) };
    },
  });
  let err;
  try { await win.Util.fetchJSON('https://api.openalex.org/works?filter=cites:W1', { retries: 5 }); } catch (e) { err = e; }
  assert.ok(err && err.__budget, 'budget error expected');
  assert.match(err.message, /resets in/);
  assert.equal(calls, 1);
});

test('independence: 50,000 citations of one paper are read and classified with a key', async () => {
  const fake = fakeOpenAlex({ total: 50000 });
  const win = loadApp({ fetch: fake.fetch });
  win.Util.AppConfig.openAlexApiKey = 'test-key';
  const out = await win.Independence.analyze({ papers: [bigPaper()], aliases: [] }, { autoImpact: false });
  assert.equal(out.citations.length, 50000);
  assert.equal(out.summary.totalDependent, 5000);
  assert.equal(out.summary.totalIndependent, 45000);
  assert.equal(out.fetchFailed.length, 0);
  assert.equal(out.incomplete.length, 0);
  assert.equal(fake.log.cursorCalls, 250);
});

test('independence: 50,000 citations are read without a key by splitting the list by year', async () => {
  const fake = fakeOpenAlex({ total: 50000 });
  const win = loadApp({ fetch: fake.fetch });
  const out = await win.Independence.analyze({ papers: [bigPaper()], aliases: [] }, { autoImpact: false });
  assert.equal(out.citations.length, 50000);
  assert.equal(out.summary.totalIndependent, 45000);
  assert.equal(out.incomplete.length, 0);
  assert.equal(fake.log.cursorCalls, 0);
  assert.equal(fake.log.groupCalls, 1);
  assert.equal(fake.log.pageCalls, 1 + 250);
});

test('independence: citing papers with more than 100 authors are checked against the full list', async () => {
  const fake = fakeOpenAlex({ total: 40, dependentEvery: 0, bigTeamEvery: 10 });
  const win = loadApp({ fetch: fake.fetch });
  const out = await win.Independence.analyze({ papers: [bigPaper()], aliases: [] }, { autoImpact: false });
  const big = out.citations.filter((c) => c.fullListChecked);
  assert.equal(big.length, 4);                       // works 1, 11, 21, 31
  assert.equal(fake.log.singles, 4);
  assert.equal(big.filter((c) => c.classification === 'dependent').length, 4);   // owner sits at position 140
  assert.equal(big[0].citingAuthorCount, 150);
  assert.equal(out.summary.totalIndependent, 36);

  // When the full list cannot be read, the citation is not counted as independent.
  const win2 = loadApp({ fetch: fakeOpenAlex({ total: 40, dependentEvery: 0, bigTeamEvery: 10 }).fetch });
  win2.OpenAlex.getFullAuthors = async () => null;
  const out2 = await win2.Independence.analyze({ papers: [bigPaper()], aliases: [] }, { autoImpact: false });
  assert.equal(out2.summary.totalUnverified, 4);
  assert.equal(out2.summary.totalIndependent, 36);
});

test('independence: a run stopped by the budget keeps finished papers and resumes from them', async () => {
  const win = loadApp();
  const papers = ['p1', 'p2', 'p3'].map((id, k) => ({
    id, title: `Paper ${k + 1}`, include: true, authorsVerified: true, openalexId: `W${k + 1}`, authors: [{ name: 'Jane Q. Example' }],
  }));
  const asked = [];
  let budgetLeft = 1;
  win.OpenAlex.getCitingWorks = async (id, opts) => {
    asked.push(id);
    if (budgetLeft-- <= 0) { const e = new Error("Today's OpenAlex budget is used up."); e.__budget = true; throw e; }
    opts.onPage([{ openalexId: `C-${id}`, title: `Citing ${id}`, year: 2024, authors: [{ name: 'Bob Lee' }] }]);
    return { total: 1, fetched: 1 };
  };
  const project = { papers, aliases: [] };
  const first = await win.Independence.analyze(project, { autoImpact: false });
  assert.equal(first.stopped.reason, 'budget');
  assert.equal(first.citations.length, 1);
  assert.deepEqual([...first.donePaperIds], ['p1']);
  assert.equal(first.fetchFailed.length, 2);
  assert.deepEqual(asked, ['W1', 'W2']);             // the third paper is not tried after the stop

  asked.length = 0; budgetLeft = 99;
  const second = await win.Independence.analyze(project, { autoImpact: false, prior: first });
  assert.deepEqual(asked, ['W2', 'W3']);             // the finished paper is not fetched again
  assert.equal(second.citations.length, 3);
  assert.equal(second.stopped, null);
  assert.equal(second.fetchFailed.length, 0);
});

test('resolver: matches a Scholar paper against the author\'s OpenAlex works without a search call', () => {
  const win = loadApp();
  const works = [
    { openalexId: 'W1', title: 'Native point defects in wide bandgap nitride semiconductors', year: 2022, authors: [{ name: 'Md Habibur Rahman' }], citedByCount: 12 },
    { openalexId: 'W2', title: 'Machine learning of defect formation energies in chalcogenides', year: 2023, authors: [{ name: 'Md Habibur Rahman' }], citedByCount: 40 },
  ];
  const index = win.Resolver.buildWorkIndex(works);
  const hit = win.Resolver.matchLocal({ title: 'Native Point Defects in Wide Bandgap Nitride Semiconductors', year: 2022, scholarAuthors: 'MH Rahman' }, index);
  assert.equal(hit.openalexId, 'W1');
  const miss = win.Resolver.matchLocal({ title: 'Growth of oxide thin films by pulsed laser deposition', year: 2019, scholarAuthors: 'A Other' }, index);
  assert.equal(miss, null);
});

test('store: a saved project file parses back and gets its cited author lists again', () => {
  const win = loadApp();
  const project = {
    meta: { authorConfirmedName: 'Jane Q. Example' },
    papers: [{ id: 'p1', title: 'Paper 1', authors: [{ name: 'Jane Q. Example' }, { name: 'Omar Haddad' }] }],
    aliases: [],
    analysis: {
      runAt: '2026-01-01T00:00:00Z',
      citations: Array.from({ length: 2500 }, (_, i) => ({
        id: `c${i}`, citedPaperId: 'p1', citingTitle: `Citing "quoted" title ${i}\nsecond line`, citingAuthors: ['Bob Lee'],
        citedPaperAuthors: ['Jane Q. Example', 'Omar Haddad'], classification: 'independent',
      })),
    },
  };
  const text = win.Store.fileParts(project).join('');
  assert.ok(!text.includes('citedPaperAuthors'), 'the shared author list is written once, with the paper');
  const back = win.Store.rehydrate(JSON.parse(text));
  assert.equal(back.analysis.citations.length, 2500);
  assert.equal(back.analysis.citations[2499].citingTitle, 'Citing "quoted" title 2499\nsecond line');
  assert.deepEqual([...back.analysis.citations[7].citedPaperAuthors], ['Jane Q. Example', 'Omar Haddad']);
});

test('scholar: recognises a pasted profile link', () => {
  const { isProfileUrl, extractUserId } = loadApp().Scholar;
  assert.equal(isProfileUrl('https://scholar.google.com/citations?user=AbCdEf-_12AJ&hl=en'), true);
  assert.equal(isProfileUrl('  https://scholar.google.co.uk/citations?hl=en&user=AbCdEf-_12AJ '), true);
  assert.equal(isProfileUrl('Jane Example\nCited by 1200\nhttps://scholar.google.com/citations?user=AbCdEf-_12AJ'), false);
  assert.equal(isProfileUrl('https://example.org/citations?user=AbCdEf-_12AJ'), false);
  assert.equal(extractUserId('https://scholar.google.com/citations?hl=en&user=AbCdEf-_12AJ'), 'AbCdEf-_12AJ');
});

test('exports: 50,000 citation rows are built for the CSV', () => {
  const win = loadApp();
  const cited = ['Jane Q. Example', 'Omar Haddad'];
  const citations = Array.from({ length: 50000 }, (_, i) => ({
    id: `c${i}`, citedPaperId: 'p1', citedPaperTitle: 'Paper 1', citedPaperAuthors: cited,
    citingTitle: `Citing study ${i}`, citingAuthors: ['Bob Lee', 'Ann Roe'], year: 2020, venue: 'Journal',
    classification: i % 10 ? 'independent' : 'dependent', sharedAuthors: [], justification: 'x',
  }));
  const rows = citations.map((c) => win.Exports.citationRow(c));
  assert.equal(rows[0].length, win.Exports.COLUMNS.length);
  assert.equal(win.Exports.toCsv(rows).split('\r\n').length, 50000);
});

test('resolver: a bulk run rations the paid OpenAlex title search and spends it on cited papers', async () => {
  const win = loadApp();
  let searches = 0;
  win.OpenAlex.searchByTitle = async () => { searches++; return []; };
  win.Crossref.searchByTitle = async () => [];
  win.Util.oaBudget.remaining = 160;                 // 160 credits left, no key: 2 searches
  assert.equal(win.Resolver.searchAllowance(), 2);
  const papers = [
    { id: 'a', title: 'Uncited technical report one', year: 2001, scholarCitedBy: 0 },
    { id: 'b', title: 'Lightly cited workshop note', year: 2002, scholarCitedBy: 3 },
    { id: 'c', title: 'Heavily cited conference paper', year: 2003, scholarCitedBy: 900 },
    { id: 'd', title: 'Moderately cited book chapter', year: 2004, scholarCitedBy: 40 },
  ];
  await win.Resolver.resolveAll(papers, null);
  const by = Object.fromEntries(papers.map((p) => [p.id, p]));
  assert.equal(searches, 4);                          // two papers, each with and without the year
  assert.equal(!!by.c.searchSkipped, false);
  assert.equal(!!by.d.searchSkipped, false);
  assert.equal(by.b.searchSkipped, true);
  assert.equal(by.a.searchSkipped, true);

  // One paper the user asks for is always searched.
  searches = 0;
  await win.Resolver.resolvePaper(by.a);
  assert.equal(searches, 2);
  assert.equal(!!by.a.searchSkipped, false);
});

test('resolver: a preprint and the published record of one paper are found as versions', () => {
  const win = loadApp();
  const works = [
    { openalexId: 'W-conf', title: 'Deep Residual Learning for Image Recognition', year: 2016, type: 'conference-paper', venue: 'CVPR', citedByCount: 900, authors: [{ name: 'Jane Q. Example' }] },
    { openalexId: 'W-pre', title: 'Deep residual learning for image recognition', year: 2015, type: 'preprint', venue: 'arXiv', citedByCount: 60, authors: [{ name: 'Jane Q. Example' }] },
    { openalexId: 'W-old', title: 'Deep Residual Learning for Image Recognition', year: 2005, type: 'article', venue: 'Other', citedByCount: 1, authors: [{ name: 'Jane Q. Example' }] },
    { openalexId: 'W-x', title: 'Another paper entirely', year: 2016, type: 'article', venue: 'J', citedByCount: 5, authors: [{ name: 'Jane Q. Example' }] },
  ];
  const index = win.Resolver.buildWorkIndex(works);
  const paper = { title: 'Deep residual learning for image recognition', canonicalTitle: works[0].title, year: 2016, openalexId: 'W-conf' };
  const v = win.Resolver.findVersions(paper, index);
  assert.deepEqual([...v.map((x) => x.openalexId)], ['W-pre']);       // the 2005 record is a different paper
  assert.equal(v[0].type, 'preprint');

  const groups = win.Resolver.groupVersions(works);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].main.openalexId, 'W-conf');
  assert.deepEqual([...groups[0].versions.map((x) => x.openalexId)], ['W-pre']);
});

test('independence: citations of every record of a paper are read and counted once', async () => {
  const win = loadApp();
  const asked = [];
  const citing = (n) => ({ openalexId: `C${n}`, doi: `10.5555/c${n}`, title: `Citing ${n}`, year: 2024, authors: [{ name: 'Bob Lee' }] });
  win.OpenAlex.getCitingWorks = async (id, opts) => {
    asked.push(id);
    const list = id === 'W-conf' ? [citing(1), citing(2), citing(3)] : [citing(3), citing(4)];   // C3 cites both records
    opts.onPage(list);
    return { total: list.length, fetched: list.length };
  };
  const paper = { id: 'p1', title: 'Paper', include: true, authorsVerified: true, openalexId: 'W-conf', oaCitedBy: 3,
    authors: [{ name: 'Jane Q. Example' }],
    versions: [{ openalexId: 'W-pre', citedByCount: 2 }, { openalexId: 'W-empty', citedByCount: 0 }] };
  const out = await win.Independence.analyze({ papers: [paper], aliases: [] }, { autoImpact: false });
  assert.deepEqual(asked, ['W-conf', 'W-pre']);                  // a record with no citations costs no call
  assert.equal(out.citations.length, 4);
  assert.equal(out.summary.totalIndependent, 4);
  assert.equal(out.incomplete.length, 0);
});

test('independence: several profile entries of one paper are counted once', async () => {
  const win = loadApp();
  const W = (n) => `https://openalex.org/W${n}`;
  const entry = (id, title, scholarCitedBy, work, extra = {}) => ({ id, title, scholarCitedBy, include: true, authorsVerified: true,
    openalexId: W(work), oaCitedBy: 5, authors: [{ name: 'Jane Q. Example' }], ...extra });
  // A profile as Google Scholar lists it: the main entry, two cut copies of it,
  // a journal paper next to its preprint entry, and one more paper.
  const papers = () => [
    entry('p1', 'Machine learning in materials informatics: recent applications and prospects', 2237, 100),
    entry('p2', 'Machine learning in materials informatics: recent applications and prospects. npj Computat', 95, 100),
    entry('p3', 'Machine learning in materials informatics: recent applications and prospects. Np', 10, 100),
    entry('p4', 'Accelerating defect predictions in semiconductors using graph neural networks', 59, 200, { versions: [{ openalexId: W(201), citedByCount: 2 }] }),
    entry('p5', 'Accelerating Defect Predictions in Semiconductors Using Graph Neural Networks', 0, 201),
    entry('p6', 'Another paper', 7, 300),
  ];
  const citing = (n) => ({ openalexId: `C${n}`, doi: `10.5555/c${n}`, title: `Citing ${n}`, year: 2024, authors: [{ name: 'Bob Lee' }] });
  const lists = { [W(100)]: [1, 2, 3, 4, 5], [W(200)]: [6, 7], [W(201)]: [7, 8], [W(300)]: [9] };
  const asked = [];
  win.OpenAlex.getCitingWorks = async (id, opts) => {
    asked.push(id);
    const list = lists[id].map(citing);
    opts.onPage(list);
    return { total: list.length, fetched: list.length };
  };

  const project = { papers: papers(), aliases: [] };
  assert.equal(win.Resolver.linkDuplicates(project.papers), 3);
  assert.equal(project.papers[1].duplicateOf, 'p1');                 // the entry with the most Scholar citations is kept
  assert.equal(project.papers[2].duplicateOf, 'p1');
  assert.equal(project.papers[4].duplicateOf, 'p4');
  assert.equal(project.papers[0].duplicateOf, undefined);
  const out = await win.Independence.analyze(project, { autoImpact: false });
  assert.deepEqual([...asked], [W(100), W(200), W(201), W(300)]);    // each record is read once
  assert.equal(out.citations.length, 9);                             // 5 + 3 + 1, where reading every entry gave 21
  assert.equal(out.analyzedPaperCount, 3);
  const row = out.perPaper.find((r) => r.paperId === 'p1');
  assert.equal(row.total, 5);
  assert.equal(row.scholarCitedBy, 2342);                            // Scholar's count for the paper is the sum of its entries
  assert.equal(win.Profile.build(project).papers, 3);

  // A result saved before the entries were joined is put right without a new fetch.
  const old = { papers: papers(), aliases: [] };
  const rec = (paperId, n) => ({ id: `${paperId}-${n}`, citedPaperId: paperId, citingTitle: `Citing ${n}`, doi: `10.5555/c${n}`, year: 2024,
    citingAuthors: ['Bob Lee'], citingAuthorObjs: [{ name: 'Bob Lee' }], classification: 'independent', sharedAuthors: [] });
  const saved = [
    ...[1, 2, 3, 4, 5].flatMap((n) => [rec('p1', n), rec('p2', n), rec('p3', n)]),
    ...[6, 7, 8].map((n) => rec('p4', n)), ...[7, 8, 10].map((n) => rec('p5', n)), rec('p6', 9),
  ];
  assert.equal(saved.length, 22);
  const fixed = win.Independence.reclassify(old, saved, null, ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
  assert.equal(fixed.citations.length, 10);                          // C10 was only under the preprint entry and moves to the paper
  assert.equal(fixed.citations.filter((c) => c.citedPaperId === 'p4').length, 4);
  assert.equal(fixed.citations.some((c) => ['p2', 'p3', 'p5'].includes(c.citedPaperId)), false);
  assert.equal(fixed.analyzedPaperCount, 3);

  // Unticking the kept entry frees the next one.
  old.papers[0].include = false;
  win.Resolver.linkDuplicates(old.papers);
  assert.equal(old.papers[1].duplicateOf, undefined);
  assert.equal(old.papers[2].duplicateOf, 'p2');
});

/* ---------------- profile.js ---------------- */
test('profile: one person with two records, a short form or a new affiliation is listed once', () => {
  const win = loadApp();
  const au = (name, extra = {}) => ({ name, ...extra });
  const oa = (n) => `https://openalex.org/A${n}`;
  const BUET = 'Bangladesh University of Engineering and Technology';
  const owner = (extra = {}) => au('Md. Habibur Rahman', { openalexId: oa(1), orcid: '0000-0002-7705-984X', ...extra });
  const project = {
    meta: { authorConfirmedName: 'Habibur Rahman', authorNameVariants: ['H Rahman'] },
    papers: [
      // The owner's records carry "Md.", which the profile name leaves out.
      { id: 'p1', include: true, year: 2020, authors: [owner({ institutions: [BUET] }),
        au('Emdadul Haque Chowdhury', { openalexId: oa(2), orcid: '0000-0002-8212-7923', institutions: [BUET] }),
        au('Didarul Ahasan Redwan', { openalexId: oa(3), institutions: [BUET], countries: ['BD'] })] },
      // The same coauthor with no author id and a second ORCID, as OpenAlex returns it.
      { id: 'p2', include: true, year: 2021, authors: [owner(),
        au('Emdadul Haque Chowdhury', { orcid: '0000-0001-8916-6100', institutions: [BUET] })] },
      { id: 'p3', include: true, year: 2022, authors: [au('M. Habibur Rahman'), au('Emdadul Haque Chowdhury', { institutions: [BUET] })] },
      { id: 'p4', include: true, year: 2023, authors: [owner({ institutions: ['Purdue University'] }), au('E. H. Chowdhury'),
        au('Arun Mannodi-Kanakkithodi', { openalexId: oa(4), institutions: ['Purdue University'] })] },
      // A coauthor who moved: another author record, another institution, no coauthor in common.
      { id: 'p5', include: true, year: 2025, authors: [au('Habibur Rahman'),
        au('Didarul Ahasan Redwan', { openalexId: oa(9), institutions: ['New Laboratory'], countries: ['US'] })] },
      // Two people with one name on one paper stay two people.
      { id: 'p6', include: true, year: 2024, authors: [owner(), au('Wei Zhang', { openalexId: oa(5), institutions: ['North University'] }),
        au('Wei Zhang', { openalexId: oa(6), institutions: ['South University'] })] },
      { id: 'p7', include: true, year: 2024, authors: [owner(), au('Wei Zhang', { institutions: ['South University'] })] },
      // The same full name with another ORCID and nothing else in common is left apart.
      { id: 'p8', include: true, year: 2019, authors: [owner(), au('Maria Rossi', { orcid: '0000-0002-1825-0097', institutions: ['Alpha University'] })] },
      { id: 'p9', include: true, year: 2018, authors: [owner(), au('Maria Rossi', { orcid: '0000-0001-5109-3700', institutions: ['Omega Institute'] })] },
    ],
  };
  const people = win.Profile.coauthors(project);
  const named = (n) => people.filter((c) => c.name === n);
  assert.equal(people.some((c) => /Habibur/.test(c.name)), false);          // the owner is not a coauthor
  assert.equal(named('Emdadul Haque Chowdhury').length, 1);
  const ehc = named('Emdadul Haque Chowdhury')[0];
  assert.equal(ehc.papers, 4);
  assert.deepEqual([...ehc.orcids].sort(), ['0000-0001-8916-6100', '0000-0002-8212-7923']);
  assert.deepEqual([...ehc.variants].sort(), ['E. H. Chowdhury', 'Emdadul Haque Chowdhury']);
  assert.equal(named('Didarul Ahasan Redwan').length, 1);
  const dar = named('Didarul Ahasan Redwan')[0];
  assert.equal(dar.papers, 2);
  assert.equal(dar.affiliation, 'New Laboratory');                          // the place on the most recent paper
  assert.equal(dar.country, 'US');
  assert.deepEqual([...dar.institutions], ['New Laboratory', BUET]);
  assert.equal(dar.affiliations[1].lastYear, 2020);
  assert.deepEqual([...dar.openalexIds].sort(), ['A3', 'A9']);
  assert.equal(named('Wei Zhang').length, 2);
  assert.deepEqual([...named('Wei Zhang').map((c) => c.papers)].sort(), [1, 2]);  // the third entry joins the one at its institution
  assert.equal(named('Wei Zhang').find((c) => c.papers === 2).affiliation, 'South University');
  assert.equal(named('Maria Rossi').length, 2);
  assert.equal(named('Arun Mannodi-Kanakkithodi')[0].papers, 1);
  assert.equal(people.length, 7);
});

test('names: a given-name prefix or a leading initial may be left out', () => {
  const win = loadApp();
  const m = new win.Names.NameMatcher([]);
  const rel = (a, b) => win.Names.nameRelation(win.Names.parseName(a), win.Names.parseName(b));
  assert.equal(m.same('Md. Habibur Rahman', 'Habibur Rahman'), true);
  assert.equal(m.same('M. Habibur Rahman', 'Habibur Rahman'), true);
  assert.equal(m.same('A. Habibur Rahman', 'M. Habibur Rahman'), false);
  assert.equal(m.same('Md. Habibur Rahman', 'Md. Zahidur Rahaman'), false);
  assert.equal(rel('Md. Habibur Rahman', 'Habibur Rahman'), 'full');
  assert.equal(rel('Emdadul Haque Chowdhury', 'E. H. Chowdhury'), 'weak');
  assert.equal(rel('Sung-Wook Hong', 'Sungwook Hong'), 'full');
  assert.equal(rel('MH Rahman', 'Md. Habibur Rahman'), 'weak');
  assert.equal(rel('Wei Zhang', 'Wen Zhang'), null);
  assert.equal(rel('Wei Min Zhang', 'Wei Ling Zhang'), null);
});

test('profile: coauthors are joined by OpenAlex id, ORCID and name with no input', () => {
  const win = loadApp();
  const au = (name, extra = {}) => ({ name, ...extra });
  const project = {
    meta: { authorConfirmedName: 'Jane Q. Example', authorNameVariants: ['JQ Example'] },
    papers: [
      { id: 'p1', include: true, year: 2019, topic: { topic: 'Defects', subfield: 'Condensed Matter', field: 'Physics' },
        authors: [au('Jane Q. Example', { openalexId: 'https://openalex.org/A1' }),
          au('Wei Zhang', { openalexId: 'https://openalex.org/A2', institutions: ['Old University'], countries: ['CN'] }),
          au('Maria Rossi', { orcid: '0000-0002-1825-0097' })] },
      { id: 'p2', include: true, year: 2023, topic: { topic: 'Defects', subfield: 'Condensed Matter', field: 'Physics' },
        authors: [au('J. Q. Example'),
          au('W. Zhang', { openalexId: 'https://openalex.org/A2', institutions: ['New Institute'], countries: ['US'] }),
          au('Maria Bianchi', { orcid: '0000-0002-1825-0097' }),      // the same ORCID after a name change
          au('Wen Zhang', { openalexId: 'https://openalex.org/A3' }),  // another person with a similar name
          au('Omar Haddad')] },
      { id: 'p3', include: true, year: 2021, topic: { topic: 'Batteries', subfield: 'Energy Engineering', field: 'Energy' },
        authors: [au('Jane Example'), au('O. Haddad')] },
      { id: 'p4', include: false, year: 2020, authors: [au('Jane Q. Example'), au('Not Counted')] },
    ],
  };
  const prof = win.Profile.build(project);
  const by = Object.fromEntries(prof.coauthors.map((c) => [c.name, c]));
  assert.equal(prof.coauthors.length, 4);                       // the owner and the excluded paper are left out
  assert.equal(by['Wei Zhang'].papers, 2);
  assert.deepEqual([...by['Wei Zhang'].variants].sort(), ['W. Zhang', 'Wei Zhang']);
  assert.equal(by['Wei Zhang'].affiliation, 'New Institute');   // the most recent shared paper
  assert.equal(by['Wei Zhang'].country, 'US');
  assert.equal(by['Wen Zhang'].papers, 1);                      // a different OpenAlex id stays a different person
  assert.equal(by['Maria Bianchi'].papers, 2);
  assert.equal(by['Omar Haddad'].papers, 2);                    // joined by name where there is no id
  assert.equal(prof.identified, 3);
  assert.equal(prof.areas.fields[0].name, 'Physics');
  assert.equal(prof.areas.fields[0].count, 2);
  assert.equal(prof.areas.untagged, 0);

  const g = prof.graph;
  assert.equal(g.nodes.length, 5);
  assert.equal(g.nodes[0].owner, true);
  assert.equal(g.links.filter((l) => l.owner).length, 4);
  assert.ok(g.links.some((l) => !l.owner));                     // two coauthors on one paper are linked
  const pos = win.Profile.layout(g, 640, 440);
  assert.equal(pos.length, 5);
  assert.ok(pos.every((p) => p.x >= 0 && p.x <= 640 && p.y >= 0 && p.y <= 440 && Number.isFinite(p.x)));
});

test('independence: the same OpenAlex author id marks a citation as dependent under any spelling', () => {
  const win = loadApp();
  const matcher = new win.Names.NameMatcher([]);
  const cited = { authors: [{ name: 'Jane Maiden', openalexId: 'https://openalex.org/A5071982811' }, { name: 'Omar Haddad' }] };
  const hit = win.Independence.classifyOne(cited, { authors: [{ name: 'Jane Married', openalexId: 'A5071982811' }, { name: 'Bob Lee' }] }, matcher);
  assert.equal(hit.classification, 'dependent');
  assert.equal(hit.sharedAuthors[0].viaOpenAlexId, 'A5071982811');
  assert.match(hit.justification, /OpenAlex author A5071982811/);
  const miss = win.Independence.classifyOne(cited, { authors: [{ name: 'Jane Married', openalexId: 'A999' }, { name: 'Bob Lee' }] }, matcher);
  assert.equal(miss.classification, 'independent');
});

/* ---------------- tentative matches, citing versions, broken input ---------------- */
test('resolver: a tentative match stays out of the analysis until it is confirmed', async () => {
  const win = loadApp();
  const paper = (id, extra) => ({ id, title: `Paper ${id}`, include: true, authorsVerified: true, openalexId: `https://openalex.org/W${id}`,
    authors: [{ name: 'Jane Q. Example' }], oaCitedBy: 3, ...extra });
  const sure = paper('1', { resolveStatus: 'resolved' });
  const maybe = paper('2', { resolveStatus: 'ambiguous' });
  assert.equal(win.Util.ready(sure), true);
  assert.equal(win.Util.ready(maybe), false);
  // A tentative entry is never joined to another entry as a duplicate.
  const twin = paper('1b', { openalexId: sure.openalexId, resolveStatus: 'ambiguous' });
  assert.equal(win.Resolver.linkDuplicates([sure, twin, null]), 0);
  const asked = [];
  win.OpenAlex.getCitingWorks = async (id, opts) => {
    asked.push(id);
    opts.onPage([{ openalexId: 'C1', doi: '10.5555/c1', title: 'Citing one', year: 2024, authors: [{ name: 'Bob Lee' }] }]);
    return { total: 1, fetched: 1 };
  };
  const out = await win.Independence.analyze({ papers: [sure, maybe], aliases: [] }, { autoImpact: false });
  assert.deepEqual(asked, [sure.openalexId]);
  assert.equal(out.citations.length, 1);
  assert.equal(win.Profile.build({ papers: [sure, maybe], aliases: [], meta: {} }).papers, 1);
});

test('independence: a citing preprint and its published version are one citation', async () => {
  const win = loadApp();
  const authors = [{ name: 'Bob Lee' }, { name: 'Chen Okafor' }];
  const title = 'Defect chemistry of wide gap oxides from first principles';
  win.OpenAlex.getCitingWorks = async (id, opts) => {
    opts.onPage([
      { openalexId: 'C1', doi: '10.48550/arxiv.1', title, year: 2023, type: 'preprint', venue: 'arXiv', authors },
      { openalexId: 'C2', doi: '10.5555/journal.2', title: title.toUpperCase() + '.', year: 2024, type: 'article', venue: 'Physical Review B', authors },
      { openalexId: 'C3', doi: '10.5555/other.3', title, year: 2024, type: 'article', authors: [{ name: 'Dana Novak' }] },   // same title, other authors
      { openalexId: 'C4', doi: '10.5555/short.4', title: 'Editorial', year: 2024, authors },
      { openalexId: 'C5', doi: '10.5555/short.5', title: 'Editorial', year: 2024, authors },                                  // too short a title to join
      null,
    ]);
    return { total: 5, fetched: 5 };
  };
  const out = await win.Independence.analyze({ papers: [bigPaper()], aliases: [] }, { autoImpact: false });
  assert.equal(out.citations.length, 4);
  assert.equal(out.joinedVersions, 1);
  const joined = out.citations.find((c) => c.versionsJoined === 2);
  assert.equal(joined.venue, 'Physical Review B');      // the published version is the one reported
  assert.equal(joined.year, 2024);
});

test('independence: the ratio is empty when no citation could be classified', () => {
  const win = loadApp();
  const none = win.Independence.computeSummary([], [], []);
  assert.equal(none.independentRatio, null);
  const unverified = win.Independence.computeSummary(
    [{ id: 'c1', citedPaperId: 'p1', classification: 'unverified', citingAuthors: [] }, null, 'junk'], [], []);
  assert.equal(unverified.independentRatio, null);
  assert.equal(unverified.totalIndependent, 0);
  assert.equal(win.Util.fmtInt(NaN), '');
  assert.equal(win.Util.normTitle(null), '');
});

test('independence: reclassify checks authors past the first 100 and drops removed papers', async () => {
  const fake = fakeOpenAlex({ total: 20, dependentEvery: 0, bigTeamEvery: 10 });
  const win = loadApp({ fetch: fake.fetch });
  const project = { papers: [bigPaper()], aliases: [] };
  const out = await win.Independence.analyze(project, { autoImpact: false });
  const big = out.citations.filter((c) => c.fullListChecked);
  assert.equal(big.length, 2);                                           // works 1 and 11, the owner at position 140
  assert.equal(big[0].citingAuthorsRest.length, 150);                   // every name that the list call did not give
  assert.ok(big[0].citingAuthorsRest.includes('Jane Q. Example'));
  // A second run over the saved records gives the same answer as the fresh run.
  const again = win.Independence.reclassify(project, out.citations, null);
  assert.equal(again.summary.totalIndependent, out.summary.totalIndependent);
  assert.equal(again.citations.filter((c) => c.classification === 'dependent').length, 2);
  // A coauthor added by hand to the cited paper is found at position 120 of a long list.
  project.papers[0].authors.push({ name: 'Team120 Member1x120' });
  const edited = win.Independence.reclassify(project, out.citations, null);
  assert.equal(edited.citations.find((c) => c.id === big[0].id).classification, 'dependent');
  // Citations of a paper that left the list go with it, and broken records are skipped.
  const gone = win.Independence.reclassify({ papers: [null], aliases: [] }, out.citations.concat([null, 7]), null);
  assert.equal(gone.citations.length, 0);
  assert.equal(gone.summary.independentRatio, null);
});

test('names: a name in another script matches its own spelling only', () => {
  const { NameMatcher } = loadApp().Names;
  const m = new NameMatcher([null, 'x', ['Jane Q. Example', null, 7, 'J. Example']]);
  assert.equal(m.same('王伟', '王伟'), true);
  assert.equal(m.same('王伟', '李娜'), false);
  assert.equal(m.same('Иван Петров', 'Иван Петров'), true);
  assert.equal(m.same('Jane Q. Example', 'J. Example'), true);
  assert.equal(m.same(null, undefined), false);
  assert.equal(m.same('', ''), false);
});

test('store: a damaged or foreign project file is repaired or refused', async () => {
  const win = loadApp();
  const load = (body) => win.Store.loadFromFile({ text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  await assert.rejects(load('{ not json'), /not a project file/);
  await assert.rejects(load([1, 2, 3]), /not a project file/);
  await assert.rejects(load({ hello: 'world' }), /not a project file/);
  await assert.rejects(load({ meta: 'broken', papers: [] }), /not a project file/);
  const p = await load({
    meta: { authorNameVariants: 'Jane' }, aliases: 'x', manualLog: null, impact: 5,
    papers: [
      null, 'text',
      { id: 'a', title: 12, authors: 'Jane', year: 'next year', include: undefined, keywords: 'dft', refs: { a: 1 }, candidates: 3 },
      { id: 'a', title: '<img src=x onerror=alert(1)>', authors: [{ name: 'Ok Name', institutions: 'MIT' }, null, { name: 5 }],
        resolveStatus: 'ambiguous', authorsVerified: true, openalexId: 'W1' },
    ],
    analysis: { citations: [{ id: 'c1', citedPaperId: 'a', citingAuthors: 'Bob', contexts: 'x' }, null, 4] },
  });
  assert.equal(p.papers.length, 2);
  assert.notEqual(p.papers[0].id, p.papers[1].id);              // a repeated id is replaced
  assert.equal(typeof p.papers[0].title, 'string');
  assert.equal(p.papers[0].year, null);
  assert.equal(p.papers[0].include, true);
  assert.ok(Array.isArray(p.papers[0].authors) && Array.isArray(p.papers[0].candidates));
  assert.equal(p.papers[1].authorsVerified, false);             // a tentative match is never verified
  assert.equal(p.papers[1].authors.length, 1);
  assert.ok(Array.isArray(p.aliases) && Array.isArray(p.manualLog));
  assert.equal(typeof p.meta, 'object');
  assert.equal(p.analysis.citations.length, 1);
  assert.ok(Array.isArray(p.analysis.citations[0].citingAuthors));
  // The repaired project goes through every analysis module without an error.
  win.Resolver.linkDuplicates(p.papers);
  const profile = win.Profile.build(p);
  assert.equal(Number.isFinite(profile.papers), true);
  const redo = win.Independence.reclassify(p, p.analysis.citations, null);
  assert.equal(Number.isNaN(redo.summary.totalCitations), false);
});

/* ---------------- keywords and paper links ---------------- */
test('openalex: keywords, topic and references of a work are read in one free lookup', async () => {
  const urls = [];
  const win = loadApp({ fetch: async (url) => {
    urls.push(String(url));
    if (/W404/.test(url)) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}), text: async () => '' };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({
      id: 'https://openalex.org/W7',
      primary_topic: { display_name: 'Defects in semiconductors', subfield: { display_name: 'Condensed Matter Physics' },
        field: { display_name: 'Physics and Astronomy' }, domain: { display_name: 'Physical Sciences' } },
      keywords: [{ display_name: 'Weak one', score: 0.1 }, { display_name: 'Point defects', score: 0.6 }, { display_name: 'Density functional theory', score: 0.9 },
        null, { score: 0.8 }, ...Array.from({ length: 9 }, (_, i) => ({ display_name: `Extra ${i}`, score: 0.4 }))],
      referenced_works: ['https://openalex.org/W1', 'W2', null, 5],
    }) };
  } });
  const x = await win.OpenAlex.getExtras('https://openalex.org/W7');
  assert.equal(urls.length, 1);
  assert.match(urls[0], /\/works\/W7\?select=id,primary_topic,keywords,referenced_works/);
  assert.equal(x.keywords.length, 6);
  assert.deepEqual([...x.keywords.slice(0, 2)], ['Density functional theory', 'Point defects']);
  assert.ok(!x.keywords.includes('Weak one'));
  assert.deepEqual([...x.refs], ['W1', 'W2']);
  assert.equal(x.topic.field, 'Physics and Astronomy');
  assert.deepEqual([...win.OpenAlex.extractKeywords(null)], []);
  assert.equal(await win.OpenAlex.getExtras(''), null);
});

test('profile: keywords carry papers and citations, and the map stays inside its box', () => {
  const win = loadApp();
  const paper = (n, keywords, cited, extra = {}) => ({ id: `p${n}`, title: `Paper ${n}`, year: 2015 + n, include: true, authorsVerified: true,
    openalexId: `https://openalex.org/W${n}`, authors: [{ name: 'Jane Q. Example' }], scholarCitedBy: cited, keywords, ...extra });
  const project = { meta: {}, aliases: [], papers: [
    paper(1, ['Point defects', 'Density functional theory'], 100),
    paper(2, ['point defects', 'Machine learning', '  ', 7], 40),
    paper(3, ['Machine learning'], 10),
    paper(4, [], 5),
    paper(5, undefined, 5),                                       // not looked up yet
    paper(6, ['Point defects'], 900, { include: false }),         // left out by the user
    paper(7, ['Point defects'], 900, { resolveStatus: 'ambiguous' }),
  ] };
  const kw = win.Profile.keywords(project);
  assert.equal(kw.tagged, 3);
  assert.equal(kw.untagged, 1);
  assert.equal(kw.pending, 1);
  const row = (name) => kw.rows.find((r) => r.name.toLowerCase() === name);
  assert.equal(row('point defects').count, 2);                    // the two spellings are one keyword
  assert.equal(row('point defects').citations, 140);
  assert.equal(row('machine learning').citations, 50);
  assert.equal(row('point defects').independent, null);           // no analysis yet
  // With an analysis the citations are the ones it found, with the independent ones.
  project.analysis = { citations: [{ id: 'c' }], perPaper: [{ paperId: 'p1', total: 80, independent: 60 }, { paperId: 'p2', total: 30, independent: 30 }, { paperId: 'p3', total: 0, independent: 0 }, null] };
  const after = win.Profile.keywords(project);
  const pd = after.rows.find((r) => r.name.toLowerCase() === 'point defects');
  assert.equal(pd.citations, 110);
  assert.equal(pd.independent, 90);
  const g = win.Profile.keywordGraph(after);
  assert.equal(g.nodes.length, 3);
  assert.ok(g.links.length >= 2);
  const pos = win.Profile.layoutFree(g.nodes.length, g.links, 760, 470, g.nodes.map(() => 12), g.nodes.map((n) => n.name.length * 6));
  assert.equal(pos.length, 3);
  assert.ok(pos.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y) && q.x >= 0 && q.x <= 760 && q.y >= 0 && q.y <= 470));
  // Degenerate graphs: nothing, one node, and 60 nodes with no link.
  assert.equal(win.Profile.layoutFree(0, [], 760, 470).length, 0);
  const odd = win.Profile.layoutFree(3, [{ source: 0, target: 1 }, { source: 2, target: 9, strength: 1 }, null, { source: 1, target: 1 }], 760, 470, [], ['a', null]);
  assert.ok(odd.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)));     // links with no strength or a missing end
  assert.ok(Number.isFinite(win.Profile.layoutFree(1, [], 760, 470)[0].x));
  assert.ok(win.Profile.layoutFree(60, [], 760, 470).every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)));
  const empty = win.Profile.keywordGraph(win.Profile.keywords({ papers: [] }));
  assert.equal(empty.nodes.length, 0);
});

test('profile: papers are linked by citing each other, shared references and shared citing papers', () => {
  const win = loadApp();
  const W = (n) => `https://openalex.org/W${n}`;
  const paper = (n, refs, cited) => ({ id: `p${n}`, title: `Paper ${n}`, year: 2015 + n, include: true, authorsVerified: true,
    openalexId: W(n), authors: [{ name: 'Jane Q. Example' }], scholarCitedBy: cited, refs });
  const project = { meta: {}, aliases: [], papers: [
    paper(1, ['W900', 'W901', 'W902'], 50),
    paper(2, ['W1', 'W900', 'W901'], 30),                 // cites paper 1 and shares two references with it
    paper(3, ['W2', 'W902'], 20),                         // cites paper 2; one shared reference is too few for a link
    paper(4, undefined, 10),
  ] };
  const direct = win.Profile.paperGraph(project, 'direct');
  assert.equal(direct.mode, 'direct');
  assert.equal(direct.nodes.length, 4);
  const name = (g, l) => `${g.nodes[l.source].id}>${g.nodes[l.target].id}`;
  assert.deepEqual([...direct.links.map((l) => name(direct, l))].sort(), ['p2>p1', 'p3>p2']);
  const coupled = win.Profile.paperGraph(project, 'coupled');
  assert.equal(coupled.links.length, 1);
  assert.equal(coupled.links[0].weight, 2);
  assert.equal(direct.modes.cocited, false);
  // Without an analysis, "cited together" falls back to a kind that has data.
  assert.notEqual(win.Profile.paperGraph(project, 'cocited').mode, 'cocited');
  const rec = (paperId, n) => ({ id: `${paperId}-${n}`, citedPaperId: paperId, citingTitle: `Citing ${n}`, doi: `10.5555/c${n}`, classification: 'independent' });
  project.analysis = { citations: [rec('p1', 1), rec('p2', 1), rec('p1', 2), rec('p2', 2), rec('p3', 2), rec('p4', 3)],
    perPaper: [1, 2, 3, 4].map((n) => ({ paperId: `p${n}`, total: 2, independent: 2 })) };
  const co = win.Profile.paperGraph(project, 'cocited');
  assert.equal(co.mode, 'cocited');
  const pair = co.links.find((l) => [co.nodes[l.source].id, co.nodes[l.target].id].sort().join() === 'p1,p2');
  assert.equal(pair.weight, 2);                         // citing papers 1 and 2 cite both
  assert.equal(co.links.some((l) => co.nodes[l.source].id === 'p4' || co.nodes[l.target].id === 'p4'), false);
  // No papers, and a cap on the number drawn.
  assert.equal(win.Profile.paperGraph({ papers: [] }, 'direct').nodes.length, 0);
  assert.equal(win.Profile.paperGraph(project, 'direct', 2).nodes.length, 2);
});

test('scholar: a relay that sends the first page again does not loop', async () => {
  const row = (i) => `<tr class="gsc_a_tr"><td class="gsc_a_t"><a class="gsc_a_at" href="/citations?view_op=view_citation&citation_for_view=u:${i}">Paper number ${i}</a>` +
    `<div class="gs_gray">J Example</div><div class="gs_gray">Journal ${i}, 2020</div></td>` +
    `<td class="gsc_a_c"><a class="gsc_a_ac">${i}</a></td><td class="gsc_a_y"><span class="gsc_a_h">2020</span></td></tr>`;
  const page = `<html><body><div id="gsc_prf_in">Jane Q. Example</div><table>${Array.from({ length: 100 }, (_, i) => row(i + 1)).join('')}</table></body></html>`;
  // A stand-in for the browser's HTML parser, for the few lookups the profile reader makes.
  const text = (html) => html.replace(/<[^>]+>/g, '').trim();
  const pick = (html, cls) => {
    const m = html.match(new RegExp(`<(\\w+)[^>]*(?:class|id)="${cls}"([^>]*)>([\\s\\S]*?)</\\1>`));
    return m ? { textContent: text(m[3]), getAttribute: (n) => ((m[0].match(new RegExp(`${n}="([^"]*)"`)) || [])[1] || null) } : null;
  };
  const node = (html) => ({
    querySelector: (sel) => sel.split(',').map((x) => pick(html, x.trim().replace(/^[.#]/, '').split(' ')[0])).find(Boolean) || null,
    querySelectorAll: (sel) => {
      const cls = sel.replace(/^[.#]/, '');
      if (cls === 'gsc_a_tr') return html.split('<tr class="gsc_a_tr">').slice(1).map((r) => node(r.split('</tr>')[0]));
      return [...html.matchAll(new RegExp(`<div class="${cls}">([\\s\\S]*?)</div>`, 'g'))].map((m) => ({ textContent: text(m[1]) }));
    },
  });
  let calls = 0;
  const win = loadApp({
    DOMParser: class { parseFromString(html) { return node(html); } },
    fetch: async () => { calls++; return { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => page, json: async () => ({}) }; },
  });
  const one = win.Scholar.parseProfileHtml(page);
  assert.equal(one.papers.length, 100);
  assert.equal(one.papers[4].citedBy, 5);
  const before = calls;
  const out = await win.Scholar.fetchProfile('https://scholar.google.com/citations?user=AAAAAAAAAAAJ');
  assert.equal(out.papers.length, 100);
  assert.equal(out.partial, true);
  const relays = (calls - before) / 2;                 // two pages were asked for, on every relay at once
  assert.ok(Number.isInteger(relays) && relays >= 1, `pages asked: ${calls - before}`);
});

test('profile: no circle or name in a graph covers another, and every name stays inside', () => {
  const win = loadApp();
  const W = 760, H = 470;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let placed = 0, asked = 0;
  for (let round = 0; round < 60; round++) {
    const n = 2 + Math.floor(rand() * 40);
    const links = [];
    for (let k = 0; k < n * 1.5; k++) links.push({ source: Math.floor(rand() * n), target: Math.floor(rand() * n), strength: rand() });
    const radius = Array.from({ length: n }, () => 5 + rand() * 21);
    const widths = Array.from({ length: n }, () => (rand() < 0.3 ? 0 : 30 + rand() * 170));
    // Every start: the free layout, all nodes on one spot, and nodes outside the picture.
    const starts = [
      win.Profile.layoutFree(n, links.filter((l) => l.source !== l.target), W, H, radius, widths),
      Array.from({ length: n }, () => ({ x: 380, y: 235 })),
      Array.from({ length: n }, () => ({ x: rand() * 1200 - 200, y: rand() * 900 - 200 })),
    ];
    for (const pos of starts) {
      win.Profile.separateCircles(pos, radius, W, H);
      for (let i = 0; i < n; i++) {
        assert.ok(pos[i].x - radius[i] >= 0 && pos[i].x + radius[i] <= W && pos[i].y - radius[i] >= 0 && pos[i].y + radius[i] <= H, 'circle inside');
        for (let j = i + 1; j < n; j++) assert.ok(Math.hypot(pos[i].x - pos[j].x, pos[i].y - pos[j].y) >= radius[i] + radius[j], `circles ${i} and ${j} touch (round ${round})`);
      }
      const nodes = pos.map((q, i) => ({ x: q.x, y: q.y, r: radius[i] }));
      const boxes = win.Profile.placeLabels(nodes, widths.map((w) => (w ? { w, h: 18 } : null)), W, H,
        links.map((l) => ({ a: pos[l.source], b: pos[l.target] })));
      asked += widths.filter(Boolean).length;
      const got = boxes.map((b, i) => (b ? { ...b, i } : null)).filter(Boolean);
      placed += got.length;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        assert.ok(Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y) >= radius[i] + radius[j], `circles ${i} and ${j} touch after the names were placed`);
      }
      for (const b of got) {
        assert.ok(b.x0 >= 0 && b.y0 >= 0 && b.x1 <= W && b.y1 <= H, 'name inside');
        assert.ok(Math.abs(b.x1 - b.x0 - widths[b.i]) < 1e-9 && Math.abs(b.y1 - b.y0 - 18) < 1e-9, 'name keeps its size');
        for (const c of nodes) {
          const nx = Math.max(b.x0, Math.min(c.x, b.x1)), ny = Math.max(b.y0, Math.min(c.y, b.y1));
          assert.ok(Math.hypot(nx - c.x, ny - c.y) >= c.r, 'a name covers a circle');
        }
        for (const o of got) if (o !== b) assert.ok(!(b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1), 'two names overlap');
      }
    }
  }
  assert.ok(placed > 0);

  // A keyword map as the app draws it: 24 keywords, names up to 28 letters. Every name finds a place.
  for (let round = 0; round < 40; round++) {
    const n = 24;
    const links = [];
    for (let k = 0; k < 36; k++) { const a = Math.floor(rand() * n), b = Math.floor(rand() * n); if (a !== b) links.push({ source: a, target: b, strength: rand() }); }
    const radius = Array.from({ length: n }, () => 7 + 19 * Math.sqrt(rand()));
    const widths = Array.from({ length: n }, () => 40 + rand() * 140);
    const pos = win.Profile.layoutFree(n, links, W, H, radius, widths);
    win.Profile.separateCircles(pos, radius, W, H);
    const boxes = win.Profile.placeLabels(pos.map((q, i) => ({ x: q.x, y: q.y, r: radius[i] })), widths.map((w) => ({ w, h: 18 })), W, H,
      links.map((l) => ({ a: pos[l.source], b: pos[l.target] })));
    assert.equal(boxes.filter(Boolean).length, n, `round ${round}: ${n - boxes.filter(Boolean).length} names had no place`);
  }
});

test('scholar: the Scholar button packs a profile that the tool reads back, and drops what is not Scholar', async () => {
  const win = loadApp();
  const S = win.Scholar;
  const href = S.bookmarkletCode('https://msehabibur.github.io/hacking-citation/');
  assert.ok(href.startsWith('javascript:'));
  const code = decodeURIComponent(href.slice('javascript:'.length));
  new Function(code);   // the bookmark is valid JavaScript
  assert.ok(code.includes('"https://msehabibur.github.io/hacking-citation/"'));
  const rows = Array.from({ length: 150 }, (_, i) => [`Paper ${i} – ü`, 'MH Rahman, A Other', `J. Phys. ${i}, 2021`, i % 7 ? '2021' : '',
    String(i), `/citations?view_op=view_citation&citation_for_view=X:${i}`, i % 2 ? `https://scholar.google.com/scholar?cites=${i}` : 'javascript:alert(1)']);
  rows.push(['', 'no title'], 'not a row', [42, {}, null]);
  const json = JSON.stringify({ v: 1, n: 'Habibur Rahman', a: 'Lab', u: 'vkAPzB0AAAAJ', p: rows });
  const packed = new Uint8Array(await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  const b64 = Buffer.from(packed).toString('base64url');
  const got = await S.decodeShared('z' + b64);
  assert.equal(got.profileName, 'Habibur Rahman');
  assert.equal(got.scholarUserId, 'vkAPzB0AAAAJ');
  assert.equal(got.papers.length, 150);
  assert.equal(got.papers[0].title, 'Paper 0 – ü');
  assert.equal(got.papers[0].year, 2021);           // read from the venue when the year column is empty
  assert.equal(got.papers[3].citedBy, 3);
  assert.equal(got.papers[0].citedByUrl, null);      // a link that is not Scholar is dropped
  assert.equal(got.papers[1].citedByUrl, 'https://scholar.google.com/scholar?cites=1');
  assert.ok(got.papers[1].scholarUrl.startsWith('https://scholar.google.com/citations?'));
  const plain = await S.decodeShared('j' + Buffer.from(json).toString('base64url'));
  assert.equal(plain.papers.length, 150);
  await assert.rejects(() => S.decodeShared('zAAAA'));
  await assert.rejects(() => S.decodeShared('q' + b64));
  await assert.rejects(() => S.decodeShared('j' + Buffer.from('{"p":5}').toString('base64url')));
  assert.equal(S.fromShared({ p: [], u: 'bad id!' }).scholarUserId, null);
});

test('openalex: names are suggested from the free autocomplete, with and without the dot', async () => {
  const asked = [];
  const rec = (id, name, works) => ({ id: `https://openalex.org/${id}`, display_name: name, hint: 'Some University, USA',
    works_count: works, cited_by_count: works * 10, external_id: id === 'A3' ? 'https://orcid.org/0000-0002-7705-984X' : null });
  const win = loadApp({ fetch: async (url) => {
    asked.push(decodeURIComponent(url));
    assert.ok(url.includes('/autocomplete/authors?q='), 'only the free endpoint is used');
    const results = /q=md\.%20/i.test(url) ? [rec('A2', 'Md. Habibur Rahman', 171), rec('A3', 'Md. Habibur Rahman', 83)]
      : [rec('A1', 'Md Habibur Rahman', 189), rec('A3', 'Md. Habibur Rahman', 83)];
    return new Response(JSON.stringify({ results }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } });
  const list = await win.OpenAlex.autocompleteAuthors('Md  Habibur Rahman');
  assert.ok(asked.some((u) => u.includes('q=Md Habibur Rahman')) && asked.some((u) => u.includes('q=Md. Habibur Rahman')));
  assert.deepEqual([...list.map((a) => a.openalexId.slice(-2))], ['A1', 'A2', 'A3']);   // joined, no record twice, longest first
  assert.equal(list[2].orcid, 'https://orcid.org/0000-0002-7705-984X');
  assert.equal(list[2].topInstitution, 'Some University, USA');
  assert.deepEqual([...await win.OpenAlex.autocompleteAuthors('M')], []);
  const down = loadApp({ fetch: async () => { throw new Error('offline'); } });
  await assert.rejects(() => down.OpenAlex.autocompleteAuthors('Md Habibur'), /did not answer/);
});

test('profile: a paper with more than 30 authors adds no coauthors, unless every paper is that large', () => {
  const win = loadApp();
  const au = (name) => ({ name });
  const word = (i) => 'abcdefghijklmnopqrstuvwxyz'[i % 26] + 'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26) % 26] + 'son';
  const crowd = Array.from({ length: 353 }, (_, i) => au(`Kim ${word(i)[0].toUpperCase()}${word(i).slice(1)}`));
  const small = { id: 'p1', include: true, year: 2021, title: 'Small', authors: [au('Habibur Rahman'), au('Emdadul Chowdhury'), crowd[1]] };
  const big = { id: 'p2', include: true, year: 2025, title: 'Hackathon report', authors: [au('Habibur Rahman'), ...crowd] };
  const project = { meta: { authorConfirmedName: 'Habibur Rahman', authorNameVariants: [] }, papers: [small, big] };
  const b = win.Profile.build(project);
  assert.equal(b.coauthors.length, 2);                       // not 354
  assert.deepEqual([...b.largePapers.map((x) => x.authors)], [354]);
  assert.equal(b.coauthors.find((c) => c.name === crowd[1].name).papers, 1);
  const onlyBig = win.Profile.build({ meta: project.meta, papers: [big] });
  assert.equal(onlyBig.coauthors.length, 353);               // a profile of large papers keeps them
  assert.equal(onlyBig.largePapers.length, 0);
});

/* ---------------- use counts (scripts/usage.mjs, js/stats.js) ---------------- */
test('usage: daily counts split a range until each day is known, and agree with the range total', async () => {
  const U = await import('../scripts/usage.mjs');
  const truth = { '2026-07-12': 300, '2026-07-13': 133, '2026-08-20': 7, '2026-12-13': 19 };
  let calls = 0;
  const get = async (p, from, to) => {
    calls++;
    assert.ok(from < to);
    return Object.entries(truth).filter(([d]) => d >= from && d < to).reduce((a, [, n]) => a + n, 0);
  };
  const days = await U.dailyCounts(get, 'TOTAL', '2026-07-01', '2026-12-14');
  assert.deepEqual(days, truth);
  assert.ok(calls < 40, `${calls} requests`);
  // The real counter also counts the first hour of the end day, so 10 Jul and 11 Jul of the likes
  // asked one by one give 6 + 4 while both together give 9. Days stay whole and add up.
  const early = { '2026-07-13': 1 };                         // one of the 133 on 13 Jul, just after midnight
  const edgy = async (p, from, to) => (await get(p, from, to)) + (early[to] || 0);
  const shifted = await U.dailyCounts(edgy, 'TOTAL', '2026-07-01', '2026-12-14');
  assert.ok(Object.values(shifted).every((n) => n > 0));
  assert.equal(Object.values(shifted).reduce((a, b) => a + b, 0), await edgy('TOTAL', '2026-07-01', '2026-12-14'));
  assert.deepEqual(await U.dailyCounts(async () => 0, 'TOTAL', '2026-07-01', '2026-12-14'), {});
  // A later run asks only about the days from two before the last run, and keeps older days.
  const asked = [];
  const old = { through: '2026-12-13', metrics: { visits: { '2026-07-12': 300, '2026-12-13': 19 } } };
  const next = await U.update(old, async (p, from, to) => { asked.push(to); return p === 'TOTAL' && from <= '2026-12-14' && to > '2026-12-14' ? 5 : 0; }, '2026-12-14');
  assert.ok(asked.every((d) => d >= '2026-12-11'));
  assert.deepEqual(next.metrics.visits, { '2026-07-12': 300, '2026-12-14': 5 });
  assert.equal(next.through, '2026-12-14');
  // A counter that refuses twice is asked again; 404 means no events yet.
  let n = 0;
  const flaky = U.counterGetter({ pause: 1, fetchImpl: async () => (++n < 3 ? { ok: false, status: 503 } : { ok: true, status: 200, json: async () => ({ count: '12' }) }) });
  assert.equal(await flaky('TOTAL', '2026-07-01', '2026-07-02'), 12);
  assert.equal(await U.counterGetter({ pause: 1, fetchImpl: async () => ({ ok: false, status: 404 }) })('x', 'a', 'b'), 0);
  assert.match(U.chartSvg({ through: '2026-12-13', metrics: { visits: truth, reports: { '2026-07-12': 80 } } }), /459 visits and 80 reports made from 12 Jul 2026 to 13 Dec 2026/);
});

test('usage: the dashboard bins days and weeks, and its axis steps are round', () => {
  const win = loadApp();
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/stats.js'), 'utf8'), vm.createContext({ window: win, URLSearchParams, Promise }));
  const V = win.UsageView;
  const data = { through: '2026-12-13', metrics: { visits: { '2026-07-12': 300, '2026-07-13': 133, '2026-12-13': 19 }, likes: { '2026-12-12': 2 } } };
  const weeks = V.bins(data, 'visits', 'all');
  assert.equal(weeks[0].start, '2026-07-06');                // Monday
  assert.equal(weeks[0].count, 300);                         // Sunday 12 Jul
  assert.equal(weeks[1].count, 133);                         // Monday 13 Jul starts a new week
  assert.equal(weeks.reduce((a, b) => a + b.count, 0), 452);
  const month = V.bins(data, 'likes', '30');
  assert.equal(month.length, 30);
  assert.equal(month[29].start, '2026-12-13');
  assert.equal(month[28].count, 2);
  assert.deepEqual({ ...V.ticks(433) }, { top: 500, step: 100 });
  assert.deepEqual({ ...V.ticks(3) }, { top: 3, step: 1 });
  assert.deepEqual({ ...V.ticks(0) }, { top: 4, step: 1 });
});

/* ---------------- run ---------------- */
let passed = 0;
let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log(`PASS  ${t.name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL  ${t.name}\n  ${err && err.stack ? err.stack : err}`);
    failed++;
  }
}
console.log(`\n${passed}/${tests.length} tests passed`);
if (failed > 0) process.exit(1);
