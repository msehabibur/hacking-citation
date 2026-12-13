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
    encodeURIComponent,
    decodeURIComponent,
    fetch: extraGlobals.fetch || (() => Promise.reject(new Error('unexpected fetch'))),
    DOMParser: extraGlobals.DOMParser,
    document: extraGlobals.document,
  });

  const files = [
    'js/util.js',
    'js/names.js',
    'js/openalex.js',
    'js/crossref.js',
    'js/semanticscholar.js',
    'js/scholar.js',
    'js/resolver.js',
    'js/independence.js',
    'js/impact.js',
    'js/contexts.js',
    'js/exports.js',
    'js/evidence.js',
    'js/store.js',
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
