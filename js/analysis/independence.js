/*
 * independence.js — the core analysis.
 *
 * For each of the user's confirmed papers we fetch every citing work (OpenAlex
 * primary, Semantic Scholar optional secondary), retrieve the citing work's
 * FULL author list from the same metadata source, and compare it against the
 * cited paper's verified author list.
 *
 * Classification (accuracy-first):
 *   - unverified : citing-work full author list could NOT be verified.
 *   - dependent  : >=1 shared author (after normalization + user aliases).
 *   - independent: verified author list AND zero shared authors.
 * We NEVER label a citation independent without a verified citing author list.
 *
 * Built for long records: citing works are classified page by page as they
 * arrive, a cited paper's author list is indexed once, citing papers with more
 * than 100 authors are read in full before they count as independent, and a
 * run that stops early (daily OpenAlex budget) is resumed where it stopped.
 */
(function () {
  const { normalizeDoi, normTitle, mapLimit, nowIso, uid, counted, ready } = window.Util;

  function dedupeKey(w) {
    if (w.doi) return 'doi:' + normalizeDoi(w.doi);
    if (w.openalexId) return 'oa:' + w.openalexId;
    if (w.s2Id) return 's2:' + w.s2Id;
    return 'ti:' + normTitle(w.title) + ':' + (w.year || '');
  }

  function ifBucket(impactFactor) {
    if (impactFactor == null || isNaN(impactFactor)) return 'unknown';
    if (impactFactor > 20) return '>20';
    if (impactFactor >= 10) return '10-20';
    if (impactFactor >= 5) return '5-10';
    return '<5';
  }

  function isReviewType(w) {
    const t = (w.type || '').toLowerCase();
    if (t.includes('review')) return true;
    const pts = (w.publicationTypes || []).map((x) => String(x).toLowerCase());
    return pts.some((x) => x.includes('review'));
  }

  /** Merge OpenAlex + S2 citing lists, dedupe by id/DOI and secondary title+year, preferring OpenAlex. */
  function mergeCiting(oaList, s2List) {
    const map = new Map();
    const seenTitleYear = new Set();
    const tyKey = (w) => {
      const nt = normTitle(w.title);
      return nt ? `${nt}:${w.year || ''}` : null;
    };
    for (const w of oaList) {
      w.sourceDb = 'OpenAlex';
      map.set(dedupeKey(w), w);
      const ty = tyKey(w);
      if (ty) seenTitleYear.add(ty);
    }
    for (const w of s2List) {
      const k = dedupeKey(w);
      const ty = tyKey(w);
      if (!map.has(k) && !(ty && seenTitleYear.has(ty))) {
        w.sourceDb = 'Semantic Scholar';
        map.set(k, w);
        if (ty) seenTitleYear.add(ty);
      }
    }
    return [...map.values()];
  }

  const LONG_LIST = 100;       // OpenAlex list responses stop at 100 authors per work
  const FULL_LIST_CAP = 600;   // full author lists fetched in one run (free single-record lookups)
  const REST_CAP = 5000;       // names beyond the first 100 that are kept with a citation record

  /** Everything about a cited paper that is reused for each of its citing papers. */
  function citedContext(citedPaper, matcher) {
    const objs = (citedPaper.authors || []).filter((a) => a && a.name);
    const names = objs.map((a) => a.name);
    const normOrcid = window.Names && window.Names.normalizeOrcid;
    const byOrcid = new Map();
    if (normOrcid) {
      for (const a of objs) {
        const oid = normOrcid(a.orcid);
        if (oid && !byOrcid.has(oid)) byOrcid.set(oid, a.name);
      }
    }
    // OpenAlex gives each person one author id across name spellings.
    const byId = new Map();
    for (const a of objs) {
      const id = authorKey(a.openalexId);
      if (id && !byId.has(id)) byId.set(id, a.name);
    }
    return { paper: citedPaper, names, index: matcher.indexNames(names), byOrcid, byId };
  }

  /** The bare OpenAlex author id ("A5071982811") of an id or its URL. */
  function authorKey(id) {
    const m = String(id || '').match(/A\d+$/i);
    return m ? m[0].toUpperCase() : null;
  }

  function classifyOne(citedPaper, citingWork, matcher, ctx) {
    const c = ctx && ctx.paper === citedPaper ? ctx : citedContext(citedPaper, matcher);
    const citedNames = c.names;
    const citingObjs = (citingWork.authors || []).filter((a) => a && a.name);
    const citingNames = citingObjs.map((a) => a.name);
    const verified = citedNames.length > 0 && citingNames.length > 0;
    const normOrcid = window.Names && window.Names.normalizeOrcid;

    let classification, sharedAuthors = [], justification;
    if (!verified) {
      classification = 'unverified';
      justification = citedNames.length === 0
        ? 'Unverified, do not use: the cited paper has no verified author list, so independence cannot be confirmed.'
        : 'Unverified, do not use: the full author list of the citing paper ' +
          'could not be retrieved from OpenAlex/Crossref/Semantic Scholar, so independence cannot be confirmed.';
    } else {
      sharedAuthors = matcher.sharedAuthors(c.index, citingNames);
      // Also catch surname changes / transliterations when both authors carry the same ORCID.
      if (normOrcid && c.byOrcid.size) {
        const seenPairs = new Set(sharedAuthors.map((s) => `${s.cited}||${s.citing}`));
        for (const b of citingObjs) {
          const oid = normOrcid(b.orcid);
          if (oid && c.byOrcid.has(oid)) {
            const citedName = c.byOrcid.get(oid);
            const pairKey = `${citedName}||${b.name}`;
            if (!seenPairs.has(pairKey)) {
              seenPairs.add(pairKey);
              sharedAuthors.push({ cited: citedName, citing: b.name, viaOrcid: oid });
            }
          }
        }
      }
      // The same OpenAlex author id on both papers is the same person, whatever the spelling.
      if (c.byId && c.byId.size) {
        const seenPairs = new Set(sharedAuthors.map((s) => `${s.cited}||${s.citing}`));
        for (const b of citingObjs) {
          const id = authorKey(b.openalexId);
          if (id && c.byId.has(id)) {
            const citedName = c.byId.get(id);
            const pairKey = `${citedName}||${b.name}`;
            if (!seenPairs.has(pairKey)) {
              seenPairs.add(pairKey);
              sharedAuthors.push({ cited: citedName, citing: b.name, viaOpenAlexId: id });
            }
          }
        }
      }
      if (sharedAuthors.length > 0) {
        classification = 'dependent';
        justification = dependentText(sharedAuthors, matcher);
      } else {
        classification = 'independent';
        justification = `Independent: full citing-paper author list verified (${citingNames.length} authors) ` +
          `and no overlap with the ${citedNames.length} authors of the cited paper after name normalization.`;
      }
    }
    return { classification, sharedAuthors, justification, verified };
  }

  function dependentText(sharedAuthors, matcher) {
    const pairs = sharedAuthors
      .map((s) => `"${s.citing}" ≈ "${s.cited}"${s.viaOrcid ? ` (ORCID ${s.viaOrcid})` : ''}` +
        `${s.viaOpenAlexId ? ` (OpenAlex author ${s.viaOpenAlexId})` : ''}`)
      .join('; ');
    return `Dependent: ${sharedAuthors.length} shared author(s) by name, ORCID or OpenAlex author id` +
      (matcher.groups && matcher.groups.length ? ' and user-confirmed aliases' : '') + `: ${pairs}.`;
  }

  /** Keep only what the report uses from a citing author. */
  function slimAuthor(a) {
    const out = { name: a.name };
    if (a.orcid) out.orcid = a.orcid;
    const id = authorKey(a.openalexId);
    if (id) out.openalexId = id;
    if (a.institutions && a.institutions.length) out.institutions = a.institutions;
    if (a.countries && a.countries.length) out.countries = a.countries;
    return out;
  }

  function buildCitationRecord(citedPaper, citingWork, cls, ctx) {
    const authors = (citingWork.authors || []).filter((a) => a && a.name);
    return {
      id: uid('cite'),
      citedPaperId: citedPaper.id,
      citedPaperTitle: citedPaper.canonicalTitle || citedPaper.title,
      // One array per cited paper, shared by all of its citation records.
      citedPaperAuthors: ctx ? ctx.names : (citedPaper.authors || []).map((a) => a.name),
      citingTitle: citingWork.title || '',
      citingAuthors: authors.map((a) => a.name),
      citingAuthorObjs: authors.map(slimAuthor),
      year: citingWork.year || null,
      venue: citingWork.venue || null,
      doi: citingWork.doi || null,
      issn_l: citingWork.issn_l || null,
      issn: citingWork.issn || [],
      sourceDb: citingWork.sourceDb || 'OpenAlex',
      sourceUrl: citingWork.sourceUrl || (citingWork.doi ? `https://doi.org/${citingWork.doi}` : null),
      classification: cls.classification,
      sharedAuthors: cls.sharedAuthors,
      justification: cls.justification,
      verifiedAuthorList: cls.verified,
      citingCitedByCount: citingWork.citedByCount,
      isReview: isReviewType(citingWork),
      type: citingWork.type || (citingWork.publicationTypes || [])[0] || null,
      impactFactor: null,
      impactFactorSource: null,
      ifBucket: 'unknown',
      manualVerified: false,
      citationCategory: null,
      retrievedAt: nowIso(),
    };
  }

  function assignCategory(c) {
    if (c.classification === 'unverified') { c.citationCategory = 'Unverified'; return; }
    if (c.classification === 'dependent') { c.citationCategory = 'Verified dependent'; return; }
    // independent (aligned with IF >= 10 top-journal bucket)
    if (c.impactFactor != null && c.impactFactor >= 10) c.citationCategory = 'Independent, high-impact';
    else if (c.impactFactor != null) c.citationCategory = 'Independent, standard';
    else c.citationCategory = 'Independent, impact unknown';
  }

  /**
   * A citing paper with more than 100 authors: OpenAlex lists return the first
   * 100 only. If none of those is shared, read the complete list (a free
   * single-record lookup) before calling the citation independent. The record
   * keeps the first 100 names and the matches found beyond them.
   */
  async function checkLongList(rec, paper, matcher, ctx, quota) {
    let full = null;
    if (quota.left > 0) {
      quota.left--;
      try { full = await window.OpenAlex.getFullAuthors(rec.sourceUrl); } catch (e) { full = null; }
    }
    if (!full || full.length <= rec.citingAuthors.length) {
      rec.classification = 'unverified';
      rec.sharedAuthors = [];
      rec.verifiedAuthorList = false;
      rec.justification = 'Unverified, do not use: this citing paper has more than 100 authors and only the ' +
        'first 100 could be read from OpenAlex, so independence cannot be confirmed.';
      rec.authorsTruncated = true;
      return;
    }
    const cls = classifyOne(paper, { authors: full }, matcher, ctx);
    const kept = new Set(rec.citingAuthors);
    rec.citingAuthorCount = full.length;
    rec.fullListChecked = true;
    // The names beyond the first 100 stay with the record, so a later change of the
    // cited paper's author list or of the aliases is checked against all of them.
    const rest = full.map((a) => a && a.name).filter((n) => n && !kept.has(n));
    if (rest.length <= REST_CAP) rec.citingAuthorsRest = rest;
    rec.sharedBeyond = cls.sharedAuthors.filter((s) => !kept.has(s.citing));
    rec.classification = cls.classification;
    rec.sharedAuthors = cls.sharedAuthors;
    rec.justification = cls.justification;
    rec.verifiedAuthorList = cls.verified;
  }

  const PREPRINT = /preprint|posted-content/i;
  const surnames = (names, matcher) => new Set((names || []).map((n) => matcher._parse(n).last).filter(Boolean));

  /**
   * The record of the same citing paper among those with the same title: the
   * years are at most two apart and at least half of the authors are on both.
   * A short title ("Preface", "Editorial") is never joined.
   */
  function sameCitingWork(cw, list, matcher) {
    if (!list || normTitle(cw.title).split(' ').length < 4) return null;
    const mine = surnames((cw.authors || []).filter((a) => a && a.name).map((a) => a.name), matcher);
    if (!mine.size) return null;
    for (const rec of list) {
      if (cw.year && rec.year && Math.abs(cw.year - rec.year) > 2) continue;
      const theirs = surnames(rec.citingAuthors, matcher);
      let both = 0;
      for (const s of mine) if (theirs.has(s)) both++;
      if (theirs.size && both * 2 >= Math.min(mine.size, theirs.size)) return rec;
    }
    return null;
  }

  /** A record first seen as a preprint takes the venue, year and DOI of its published version. */
  function preferPublished(rec, cw, sourceIds) {
    rec.versionsJoined = (rec.versionsJoined || 1) + 1;
    if (typeof cw.citedByCount === 'number') rec.citingCitedByCount = Math.max(rec.citingCitedByCount || 0, cw.citedByCount);
    if (!PREPRINT.test(rec.type || '') || PREPRINT.test(cw.type || '')) return;
    Object.assign(rec, {
      year: cw.year || rec.year, venue: cw.venue || rec.venue, doi: cw.doi || rec.doi,
      issn_l: cw.issn_l || null, issn: cw.issn || [], type: cw.type || rec.type,
      sourceUrl: cw.sourceUrl || rec.sourceUrl, sourceId: cw.sourceId || null, isReview: isReviewType(cw),
    });
    if (cw.sourceId) sourceIds.add(cw.sourceId);
  }

  /**
   * Citation records of a second profile entry of a paper (see
   * Resolver.linkDuplicates) move to the entry that is kept; a citing paper
   * that is already listed there is dropped. Nothing is fetched.
   */
  function foldDuplicates(papers, citations) {
    const byId = new Map((papers || []).filter(Boolean).map((p) => [p.id, p]));
    const mainOf = (c) => {
      const p = byId.get(c.citedPaperId);
      return p && p.include && p.duplicateOf ? byId.get(p.duplicateOf) : null;
    };
    if (!Array.isArray(citations)) return [];
    if (!citations.some(mainOf)) return citations;
    const key = (c) => (c.doi ? 'doi:' + normalizeDoi(c.doi) : (c.sourceUrl ? 'url:' + c.sourceUrl : 'ti:' + normTitle(c.citingTitle) + ':' + (c.year || '')));
    const have = new Map();
    const seenFor = (id) => { let s = have.get(id); if (!s) { s = new Set(); have.set(id, s); } return s; };
    for (const c of citations) if (!mainOf(c)) seenFor(c.citedPaperId).add(key(c));
    const out = [];
    for (const c of citations) {
      const main = mainOf(c);
      if (main) {
        const seen = seenFor(main.id);
        if (seen.has(key(c))) continue;
        seen.add(key(c));
        c.citedPaperId = main.id;
        c.citedPaperTitle = main.canonicalTitle || main.title;
      }
      out.push(c);
    }
    return out;
  }

  /**
   * Run the full analysis.
   * @param {object} project  the project state (papers, aliases)
   * @param {object} opts     { onProgress(phase,done,total,label), useS2, impactIndex, autoImpact,
   *                            prior } — `prior` is an earlier analysis that stopped early; the
   *                            papers it finished are kept and only the rest are fetched.
   */
  async function analyze(project, opts = {}) {
    const { onProgress = () => {}, useS2 = false, impactIndex = null, autoImpact = true, prior = null, cancelled = () => false } = opts;
    const matcher = new window.Names.NameMatcher(project.aliases || []);
    // Several profile entries of one paper are read once.
    window.Resolver.linkDuplicates(project.papers);
    const papers = (project.papers || []).filter(ready);
    const skipped = (project.papers || []).filter((p) => counted(p) && !ready(p));

    const citations = [];
    let joinedVersions = 0;   // citing papers that OpenAlex holds twice, as a preprint and as the published paper
    const done = new Set();
    const incomplete = [];
    const sourceIds = new Set();
    const quota = { left: FULL_LIST_CAP };

    // Resume: keep the papers an interrupted run already finished.
    if (prior && Array.isArray(prior.citations) && (prior.fetchFailed || []).length && Array.isArray(prior.donePaperIds)) {
      const byId = new Map(papers.map((p) => [p.id, p]));
      const priorDone = new Set(prior.donePaperIds.filter((id) => byId.has(id)));
      const ctxById = new Map();
      for (const c of foldDuplicates(project.papers, prior.citations)) {
        if (!priorDone.has(c.citedPaperId)) continue;
        const paper = byId.get(c.citedPaperId);
        if (!ctxById.has(paper.id)) ctxById.set(paper.id, citedContext(paper, matcher));
        reclassifyRecord(c, paper, matcher, ctxById.get(paper.id));
        if (impactIndex) impactIndex.apply(c);
        assignCategory(c);
        if (c.sourceId) sourceIds.add(c.sourceId);
        citations.push(c);
      }
      for (const id of priorDone) done.add(id);
    }

    // Process one paper: fetch its citing works page by page and classify them.
    // Throws when the lookup fails: a failure is not "this paper has no citations".
    async function processPaper(paper, i, total) {
      onProgress('paper', i, total, paper.canonicalTitle || paper.title);
      if (paper.authorsTruncated) {
        const full = await window.OpenAlex.getFullAuthors(paper.openalexId);
        if (full && full.length >= (paper.authors || []).length) { paper.authors = full; paper.authorsTruncated = false; }
      }
      const ctx = citedContext(paper, matcher);
      const recs = [];
      const longList = [];
      const seen = new Set();
      const seenTitleYear = new Set();
      const byTitle = new Map();   // normalized title -> the records with it
      const add = (cw, db) => {
        if (!cw) return;
        const key = dedupeKey(cw);
        const nt = normTitle(cw.title);
        const ty = nt ? `${nt}:${cw.year || ''}` : null;
        if (seen.has(key) || (db !== 'OpenAlex' && ty && seenTitleYear.has(ty))) return;
        seen.add(key);
        if (ty) seenTitleYear.add(ty);
        // OpenAlex keeps a preprint and its published version as two works. Both cite
        // the paper, and they are one citing paper.
        const twin = sameCitingWork(cw, byTitle.get(nt), matcher);
        if (twin) { joinedVersions++; preferPublished(twin, cw, sourceIds); return; }
        cw.sourceDb = db;
        if (cw.sourceId) sourceIds.add(cw.sourceId);
        const cls = classifyOne(paper, cw, matcher, ctx);
        const rec = buildCitationRecord(paper, cw, cls, ctx);
        rec.sourceId = cw.sourceId || null;
        if (cw.authorsTruncated && rec.classification === 'independent') longList.push(rec);
        recs.push(rec);
        if (nt) { const list = byTitle.get(nt); if (list) list.push(rec); else byTitle.set(nt, [rec]); }
      };

      // The paper's own record first, then its other OpenAlex records (a preprint
      // next to the conference or journal version). A citing paper found under
      // two records is counted once.
      const records = [{ id: paper.openalexId, known: paper.oaCitedBy }]
        .concat((paper.versions || []).map((v) => ({ id: v.openalexId, known: v.citedByCount })));
      const stats = { total: 0, fetched: 0 };
      for (const r of records) {
        if (!r.id || r.known === 0) continue;
        const part = await window.OpenAlex.getCitingWorks(r.id, {
          onPage: (works) => { for (const w of works) add(w, 'OpenAlex'); },
          onProgress: (f, t) => onProgress('citing', stats.fetched + f, stats.total + t, paper.title),
        });
        stats.total += part.total; stats.fetched += part.fetched;
      }
      if (stats.total > stats.fetched) {
        incomplete.push({ id: paper.id, title: paper.canonicalTitle || paper.title, fetched: stats.fetched, total: stats.total });
      }

      if (useS2 && paper.doi) {
        try {
          const s2 = await window.SemanticScholar.getCitingPapers(paper.doi, () => {});
          for (const w of s2) add(w, 'Semantic Scholar');
        } catch (e) { /* optional source */ }
      }

      if (longList.length) {
        await mapLimit(longList, (rec) => checkLongList(rec, paper, matcher, ctx, quota), {
          concurrency: 4,
          onProgress: (d, t) => onProgress('longlist', d, t, paper.title),
        });
      }
      for (const rec of recs) {
        if (impactIndex) impactIndex.apply(rec);
        assignCategory(rec);
        citations.push(rec);
      }
      done.add(paper.id);
    }

    const todo = papers.filter((p) => !done.has(p.id));
    let failed = [];
    let stopped = null;
    async function runList(list) {
      const out = [];
      for (let i = 0; i < list.length; i++) {
        // The project was replaced while this ran: nothing more is fetched.
        if (!stopped && cancelled()) stopped = { reason: 'cancelled', message: 'The run was stopped because the paper list changed.' };
        if (stopped) { out.push(list[i]); continue; }
        try { await processPaper(list[i], papers.length - todo.length + i, papers.length); }
        catch (e) {
          out.push(list[i]);
          // A spent budget or a rejected key stops the run; what is done is kept.
          if (e && (e.__budget || e.__auth)) stopped = { reason: e.__budget ? 'budget' : 'key', message: e.message };
        }
      }
      return out;
    }
    failed = await runList(todo);

    // Short outages: wait once, then try the failed papers again.
    if (failed.length && !stopped) {
      onProgress('cooldown', 0, failed.length, `${failed.length} paper(s) could not be read. Waiting 40 s, then trying again`);
      await window.Util.sleep(40000);
      failed = await runList(failed);
    }

    // Never present a failed run as "0 citations".
    if (!citations.length && failed.length) {
      throw new Error(stopped ? stopped.message
        : 'OpenAlex could not be reached for any paper, so no results were fetched. Wait a few minutes and run the analysis again.');
    }

    // Impact factors: use the uploaded JCR if present; otherwise, if enabled,
    // auto-fetch OpenAlex's 2-yr-mean-citedness as a clearly-labelled proxy.
    let indexUsed = impactIndex;
    if (!impactIndex && autoImpact && sourceIds.size) {
      onProgress('impact', 0, sourceIds.size, 'journal metrics');
      try {
        const sources = await window.OpenAlex.getSources([...sourceIds], (d, t) => onProgress('impact', d, t, 'journal metrics'));
        indexUsed = window.Impact.fromOpenAlexSources(sources);
        for (const c of citations) { indexUsed.apply(c); assignCategory(c); }
      } catch (e) { /* proxy is best-effort */ }
    }

    const donePaperIds = [...done];
    const perPaper = rebuildPerPaper(project, citations, done);
    const summary = computeSummary(citations, perPaper, skipped);
    return { citations, perPaper, skipped: skipped.map((p) => ({ id: p.id, title: p.title, reason: p.resolveStatus })),
      fetchFailed: failed.map((p) => ({ id: p.id, title: p.canonicalTitle || p.title })),
      stopped, incomplete, donePaperIds, joinedVersions,
      summary, runAt: nowIso(), analyzedPaperCount: papers.length - failed.length,
      impactIndexUsed: indexUsed, impactSource: indexUsed ? indexUsed.source : null };
  }

  function inc(map, key) { if (key == null || key === '') return; map[key] = (map[key] || 0) + 1; }

  /** Compute every requested breakdown from the citation list. */
  function computeSummary(citations, perPaper, skipped) {
    citations = (Array.isArray(citations) ? citations : []).filter((c) => c && typeof c === 'object');
    skipped = Array.isArray(skipped) ? skipped : [];
    const s = {
      totalCitations: citations.length,
      totalVerified: 0, totalIndependent: 0, totalDependent: 0, totalUnverified: 0,
      independentRatio: 0,
      independentByYear: {}, allByYear: {},
      independentByPaper: {}, dependentByPaper: {}, unverifiedByPaper: {},
      ifBuckets: { '>20': 0, '10-20': 0, '5-10': 0, '<5': 0, unknown: 0 },
      independentIfBuckets: { '>20': 0, '10-20': 0, '5-10': 0, '<5': 0, unknown: 0 },
      citationsIF_gt20: 0, citationsIF_10_20: 0, citationsIF_5_10: 0, citationsIF_lt5: 0, citationsIF_unknown: 0,
      independentIF_gt20: 0, independentIF_gt10: 0, independentTopJournals: 0,
      byVenue: {}, independentByVenue: {},
      byCountry: {}, byInstitution: {},
      reviewCount: 0, researchCount: 0, independentReview: 0, independentResearch: 0,
      highlyCited: 0, independentHighlyCited: 0,
      skippedPapers: skipped.length,
    };
    const HIGHLY_CITED = 100;

    for (const c of citations) {
      const ind = c.classification === 'independent';
      const dep = c.classification === 'dependent';
      const unv = c.classification === 'unverified';

      if (!unv) s.totalVerified++;
      if (ind) s.totalIndependent++;
      if (dep) s.totalDependent++;
      if (unv) s.totalUnverified++;

      if (c.year) { inc(s.allByYear, c.year); if (ind) inc(s.independentByYear, c.year); }

      inc(ind ? s.independentByPaper : dep ? s.dependentByPaper : s.unverifiedByPaper, c.citedPaperTitle);

      const b = c.ifBucket || 'unknown';
      s.ifBuckets[b] = (s.ifBuckets[b] || 0) + 1;
      if (ind) s.independentIfBuckets[b] = (s.independentIfBuckets[b] || 0) + 1;
      if (b === '>20') s.citationsIF_gt20++;
      else if (b === '10-20') s.citationsIF_10_20++;
      else if (b === '5-10') s.citationsIF_5_10++;
      else if (b === '<5') s.citationsIF_lt5++;
      else s.citationsIF_unknown++;

      const ifv = c.impactFactor;
      if (ind && ifv != null && ifv > 20) s.independentIF_gt20++;
      if (ind && ifv != null && ifv > 10) s.independentIF_gt10++;
      if (ind && ifv != null && ifv >= 10) s.independentTopJournals++;

      inc(s.byVenue, c.venue || 'Unknown venue');
      if (ind) inc(s.independentByVenue, c.venue || 'Unknown venue');

      const countries = new Set();
      const insts = new Set();
      for (const a of (Array.isArray(c.citingAuthorObjs) ? c.citingAuthorObjs : [])) {
        if (!a) continue;
        (a.countries || []).forEach((x) => countries.add(x));
        (a.institutions || []).forEach((x) => insts.add(x));
      }
      countries.forEach((x) => inc(s.byCountry, x));
      insts.forEach((x) => inc(s.byInstitution, x));

      if (c.isReview) { s.reviewCount++; if (ind) s.independentReview++; }
      else { s.researchCount++; if (ind) s.independentResearch++; }

      if (typeof c.citingCitedByCount === 'number' && c.citingCitedByCount >= HIGHLY_CITED) {
        s.highlyCited++; if (ind) s.independentHighlyCited++;
      }
    }
    // With no classified citation there is no ratio to show.
    s.independentRatio = s.totalVerified ? s.totalIndependent / s.totalVerified : null;
    s.perPaper = perPaper;
    s.highlyCitedThreshold = HIGHLY_CITED;
    return s;
  }

  /** Re-run the classification of one stored record against the current paper and aliases. */
  function reclassifyRecord(c, paper, matcher, ctx) {
    c.citedPaperAuthors = ctx.names;
    if (c.manualVerified) return;
    // A long list that could not be read in full stays unverified.
    if (c.authorsTruncated && !c.fullListChecked) return;
    const first = Array.isArray(c.citingAuthorObjs) ? c.citingAuthorObjs
      : (Array.isArray(c.citingAuthors) ? c.citingAuthors : []).map((n) => ({ name: n }));
    const rest = Array.isArray(c.citingAuthorsRest) ? c.citingAuthorsRest.map((n) => ({ name: n })) : [];
    const citingWork = { authors: first.concat(rest), type: c.type, publicationTypes: [] };
    const cls = classifyOne(paper, citingWork, matcher, ctx);
    // Matches found beyond the first 100 authors when the full list was read.
    const have = new Set(cls.sharedAuthors.map((s) => `${s.cited}||${s.citing}`));
    const beyond = (Array.isArray(c.sharedBeyond) ? c.sharedBeyond : [])
      .filter((s) => s && ctx.names.includes(s.cited) && !have.has(`${s.cited}||${s.citing}`));
    if (beyond.length) {
      cls.sharedAuthors = cls.sharedAuthors.concat(beyond);
      cls.classification = 'dependent';
      cls.justification = dependentText(cls.sharedAuthors, matcher);
    } else if (c.fullListChecked && cls.classification === 'independent') {
      cls.justification = `Independent: all ${c.citingAuthorCount} authors of the citing paper were read ` +
        `and none is among the ${ctx.names.length} authors of the cited paper after name normalization.`;
    }
    c.classification = cls.classification;
    c.sharedAuthors = cls.sharedAuthors;
    c.justification = cls.justification;
    c.verifiedAuthorList = cls.verified;
  }

  /** Recompute classifications + summary after aliases/paper-authors/included-papers change,
   *  WITHOUT re-fetching (reuses stored citingAuthorObjs). */
  function reclassify(project, citations, impactIndex, donePaperIds) {
    const matcher = new window.Names.NameMatcher(project.aliases || []);
    window.Resolver.linkDuplicates(project.papers);
    const paperById = {};
    for (const p of (project.papers || [])) if (p) paperById[p.id] = p;
    const ctxById = new Map();
    const activeCitations = [];
    for (const c of foldDuplicates(project.papers, (citations || []).filter((x) => x && typeof x === 'object'))) {
      const paper = paperById[c.citedPaperId];
      // Drop citations belonging to papers the user removed or excluded in Step 3,
      // and to a second profile entry of a paper that is already counted.
      if (!paper || !counted(paper)) continue;
      if (!ctxById.has(paper.id)) ctxById.set(paper.id, citedContext(paper, matcher));
      reclassifyRecord(c, paper, matcher, ctxById.get(paper.id));
      if (impactIndex) impactIndex.apply(c);
      assignCategory(c);
      activeCitations.push(c);
    }
    const skipped = (project.papers || []).filter((p) => counted(p) && !ready(p));
    const perPaper = rebuildPerPaper(project, activeCitations, donePaperIds ? new Set(donePaperIds) : null);
    const analyzedPaperCount = (project.papers || []).filter((p) => ready(p)
      && (!donePaperIds || donePaperIds.includes(p.id))).length;
    return {
      citations: activeCitations,
      perPaper,
      skipped: skipped.map((p) => ({ id: p.id, title: p.title, reason: p.resolveStatus })),
      analyzedPaperCount,
      summary: computeSummary(activeCitations, perPaper, skipped),
      runAt: nowIso(),
    };
  }

  /** Per-paper counts. `done` (a Set of paper ids) limits zero-citation rows to papers that were read. */
  function rebuildPerPaper(project, citations, done) {
    const byId = {};
    // Scholar splits the citations of a paper over its entries; the kept entry shows their sum.
    const extra = {};
    const papers = (project.papers || []).filter((p) => p && typeof p === 'object');
    for (const p of papers) {
      if (p.include && p.duplicateOf && typeof p.scholarCitedBy === 'number') extra[p.duplicateOf] = (extra[p.duplicateOf] || 0) + p.scholarCitedBy;
    }
    for (const p of papers) {
      if (!counted(p)) continue;
      byId[p.id] = { paperId: p.id, title: p.canonicalTitle || p.title, year: p.year,
        total: 0, independent: 0, dependent: 0, unverified: 0,
        scholarCitedBy: extra[p.id] ? (p.scholarCitedBy || 0) + extra[p.id] : p.scholarCitedBy,
        _analyzed: ready(p) && (!done || done.has(p.id)) };
    }
    for (const c of citations) {
      const row = byId[c.citedPaperId];
      if (!row) continue;
      row.total++;
      if (c.classification === 'independent') row.independent++;
      else if (c.classification === 'dependent') row.dependent++;
      else row.unverified++;
    }
    return Object.values(byId)
      .filter((r) => r.total > 0 || r._analyzed)
      .map(({ _analyzed, ...rest }) => rest);
  }

  window.Independence = { analyze, computeSummary, reclassify, foldDuplicates, ifBucket, assignCategory, classifyOne, mergeCiting, citedContext, sameCitingWork };
})();
