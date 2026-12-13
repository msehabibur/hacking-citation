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
 */
(function () {
  const { normalizeDoi, normTitle, mapLimit, nowIso, uid } = window.Util;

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

  function classifyOne(citedPaper, citingWork, matcher) {
    const citedObjs = (citedPaper.authors || []).filter((a) => a && a.name);
    const citingObjs = (citingWork.authors || []).filter((a) => a && a.name);
    const citedNames = citedObjs.map((a) => a.name);
    const citingNames = citingObjs.map((a) => a.name);
    const verified = citedNames.length > 0 && citingNames.length > 0;
    const normOrcid = window.Names && window.Names.normalizeOrcid;

    let classification, sharedAuthors = [], justification;
    if (!verified) {
      classification = 'unverified';
      justification = citedNames.length === 0
        ? 'UNVERIFIED — do not use: the cited paper has no verified author list, so independence cannot be confirmed.'
        : 'UNVERIFIED — do not use: the full author list of the citing paper ' +
          'could not be retrieved from OpenAlex/Crossref/Semantic Scholar, so independence cannot be confirmed.';
    } else {
      sharedAuthors = matcher.sharedAuthors(citedNames, citingNames);
      // Also catch surname changes / transliterations when both authors carry the same ORCID.
      if (normOrcid) {
        const citedByOrcid = new Map();
        for (const a of citedObjs) {
          const oid = normOrcid(a.orcid);
          if (oid && !citedByOrcid.has(oid)) citedByOrcid.set(oid, a.name);
        }
        if (citedByOrcid.size) {
          const seenPairs = new Set(sharedAuthors.map((s) => `${s.cited}||${s.citing}`));
          for (const b of citingObjs) {
            const oid = normOrcid(b.orcid);
            if (oid && citedByOrcid.has(oid)) {
              const citedName = citedByOrcid.get(oid);
              const pairKey = `${citedName}||${b.name}`;
              if (!seenPairs.has(pairKey)) {
                seenPairs.add(pairKey);
                sharedAuthors.push({ cited: citedName, citing: b.name, viaOrcid: oid });
              }
            }
          }
        }
      }
      if (sharedAuthors.length > 0) {
        classification = 'dependent';
        const pairs = sharedAuthors
          .map((s) => `"${s.citing}" ≈ "${s.cited}"${s.viaOrcid ? ` (ORCID ${s.viaOrcid})` : ''}`)
          .join('; ');
        justification = `Dependent: ${sharedAuthors.length} shared author(s) after name normalization` +
          (matcher.groups && matcher.groups.length ? ' and user-confirmed aliases' : '') + `: ${pairs}.`;
      } else {
        classification = 'independent';
        justification = `Independent: full citing-paper author list verified (${citingNames.length} authors) ` +
          `and ZERO overlap with the ${citedNames.length} authors of the cited paper after name normalization.`;
      }
    }
    return { classification, sharedAuthors, justification, verified };
  }

  function buildCitationRecord(citedPaper, citingWork, cls) {
    return {
      id: uid('cite'),
      citedPaperId: citedPaper.id,
      citedPaperTitle: citedPaper.canonicalTitle || citedPaper.title,
      citedPaperAuthors: (citedPaper.authors || []).map((a) => a.name),
      citingTitle: citingWork.title || '',
      citingAuthors: (citingWork.authors || []).map((a) => a.name),
      citingAuthorObjs: citingWork.authors || [],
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
    if (c.impactFactor != null && c.impactFactor >= 10) c.citationCategory = 'Independent — high-impact';
    else if (c.impactFactor != null) c.citationCategory = 'Independent — standard';
    else c.citationCategory = 'Independent — impact unknown';
  }

  /**
   * Run the full analysis.
   * @param {object} project  the project state (papers, aliases)
   * @param {object} opts     { onProgress(phase,done,total,label), useS2, impactIndex }
   */
  async function analyze(project, opts = {}) {
    const { onProgress = () => {}, useS2 = false, impactIndex = null, autoImpact = true } = opts;
    const matcher = new window.Names.NameMatcher(project.aliases || []);
    const papers = (project.papers || []).filter((p) => p.include && p.authorsVerified && p.openalexId);
    const skipped = (project.papers || []).filter((p) => p.include && !(p.authorsVerified && p.openalexId));

    const citations = [];
    const perPaper = [];
    const sourceIds = new Set();

    // Process one paper: fetch its citing works and classify them.
    // Returns false if the citing-works lookup FAILED (e.g. rate limit) —
    // a failure is NOT the same as "this paper has zero citations".
    async function processPaper(paper, i, total) {
      onProgress('paper', i, total, paper.canonicalTitle || paper.title);
      let oaCiting;
      try {
        oaCiting = await window.OpenAlex.getCitingWorks(paper.openalexId, (f, t) =>
          onProgress('citing', f, t, paper.title));
      } catch (e) { return false; }

      let s2Citing = [];
      if (useS2 && paper.doi) {
        try {
          s2Citing = await window.SemanticScholar.getCitingPapers(paper.doi, () => {});
        } catch (e) { /* optional source */ }
      }

      const merged = mergeCiting(oaCiting, s2Citing);
      let pInd = 0, pDep = 0, pUnv = 0;
      for (const cw of merged) {
        if (cw.sourceId) sourceIds.add(cw.sourceId);
        const cls = classifyOne(paper, cw, matcher);
        const rec = buildCitationRecord(paper, cw, cls);
        rec.sourceId = cw.sourceId || null;
        if (impactIndex) impactIndex.apply(rec);
        assignCategory(rec);
        citations.push(rec);
        if (rec.classification === 'independent') pInd++;
        else if (rec.classification === 'dependent') pDep++;
        else pUnv++;
      }
      perPaper.push({
        paperId: paper.id, title: paper.canonicalTitle || paper.title, year: paper.year,
        total: merged.length, independent: pInd, dependent: pDep, unverified: pUnv,
        scholarCitedBy: paper.scholarCitedBy,
      });
      return true;
    }

    let failedPapers = [];
    for (let i = 0; i < papers.length; i++) {
      if (!(await processPaper(papers[i], i, papers.length))) failedPapers.push(papers[i]);
    }

    // Rate-limit recovery: wait out the throttle once, then retry the failures.
    if (failedPapers.length) {
      onProgress('cooldown', 0, failedPapers.length,
        `${failedPapers.length} paper(s) hit a rate limit — waiting ~50s, then retrying`);
      await window.Util.sleep(50000);
      const still = [];
      for (let i = 0; i < failedPapers.length; i++) {
        if (!(await processPaper(failedPapers[i], i, failedPapers.length))) still.push(failedPapers[i]);
      }
      failedPapers = still;
    }

    // NEVER present a rate-limited run as "0 citations".
    if (!citations.length && failedPapers.length) {
      throw new Error(
        'OpenAlex rate-limited the citation lookups for every paper, so no results could be fetched. ' +
        'Nothing was lost — wait 2–3 minutes and click “Run analysis” again.'
      );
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

    const summary = computeSummary(citations, perPaper, skipped);
    return { citations, perPaper, skipped: skipped.map((p) => ({ id: p.id, title: p.title, reason: p.resolveStatus })),
      fetchFailed: failedPapers.map((p) => ({ id: p.id, title: p.canonicalTitle || p.title })),
      summary, runAt: nowIso(), analyzedPaperCount: papers.length - failedPapers.length,
      impactIndexUsed: indexUsed, impactSource: indexUsed ? indexUsed.source : null };
  }

  function inc(map, key) { if (key == null || key === '') return; map[key] = (map[key] || 0) + 1; }

  /** Compute every requested breakdown from the citation list. */
  function computeSummary(citations, perPaper, skipped) {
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
      for (const a of (c.citingAuthorObjs || [])) {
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
    s.independentRatio = s.totalVerified ? s.totalIndependent / s.totalVerified : 0;
    s.perPaper = perPaper;
    s.highlyCitedThreshold = HIGHLY_CITED;
    return s;
  }

  /** Recompute classifications + summary after aliases/paper-authors/included-papers change,
   *  WITHOUT re-fetching (reuses stored citingAuthorObjs). */
  function reclassify(project, citations, impactIndex) {
    const matcher = new window.Names.NameMatcher(project.aliases || []);
    const paperById = {};
    for (const p of (project.papers || [])) paperById[p.id] = p;
    const activeCitations = [];
    for (const c of citations) {
      const paper = paperById[c.citedPaperId];
      // Drop citations belonging to papers the user removed or excluded in Step 3.
      if (paper && !paper.include) continue;
      if (!c.manualVerified && paper) {
        const citingWork = { authors: c.citingAuthorObjs || (c.citingAuthors || []).map((n) => ({ name: n })),
          type: c.type, publicationTypes: [] };
        const cls = classifyOne(paper, citingWork, matcher);
        c.citedPaperAuthors = (paper.authors || []).map((a) => a.name);
        c.classification = cls.classification;
        c.sharedAuthors = cls.sharedAuthors;
        c.justification = cls.justification;
        c.verifiedAuthorList = cls.verified;
      }
      if (impactIndex) impactIndex.apply(c);
      assignCategory(c);
      activeCitations.push(c);
    }
    const skipped = (project.papers || []).filter((p) => p.include && !(p.authorsVerified && p.openalexId));
    const perPaper = rebuildPerPaper(project, activeCitations);
    const analyzedPaperCount = (project.papers || []).filter((p) => p.include && p.authorsVerified && p.openalexId).length;
    return {
      citations: activeCitations,
      perPaper,
      skipped: skipped.map((p) => ({ id: p.id, title: p.title, reason: p.resolveStatus })),
      analyzedPaperCount,
      summary: computeSummary(activeCitations, perPaper, skipped),
      runAt: nowIso(),
    };
  }

  function rebuildPerPaper(project, citations) {
    const byId = {};
    for (const p of (project.papers || [])) {
      if (!p.include) continue;
      byId[p.id] = { paperId: p.id, title: p.canonicalTitle || p.title, year: p.year,
        total: 0, independent: 0, dependent: 0, unverified: 0, scholarCitedBy: p.scholarCitedBy,
        _analyzed: !!(p.authorsVerified && p.openalexId) };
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

  window.Independence = { analyze, computeSummary, reclassify, ifBucket, assignCategory, classifyOne, mergeCiting };
})();
