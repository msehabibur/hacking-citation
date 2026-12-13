/*
 * resolver.js — resolve a Scholar publication (title/year/DOI) to a canonical
 * work with a VERIFIED full author list from OpenAlex (primary) or Crossref
 * (fallback). Never trusts Scholar's author snippet.
 */
(function () {
  const { titleSimilarity, normalizeDoi, mapLimit, nowIso } = window.Util;

  const AUTO_ACCEPT = 0.72;   // similarity at/above this => auto-resolved
  const AMBIGUOUS_MIN = 0.45; // between this and AUTO_ACCEPT => needs review

  function scholarAuthorOverlap(scholarAuthors, candAuthors) {
    if (!scholarAuthors || !candAuthors || !candAuthors.length || !window.Names) return false;
    const rawList = String(scholarAuthors).split(',').map((s) => s.trim()).filter((s) => s && s !== '...');
    const candNames = candAuthors.map((a) => a.name).filter(Boolean);
    if (!rawList.length || !candNames.length) return false;
    const matcher = new window.Names.NameMatcher([]);
    return rawList.some((r) => candNames.some((c) => matcher.same(r, c)));
  }

  function scoreCandidate(paper, cand) {
    let s = titleSimilarity(paper.title, cand.title);
    if (paper.year && cand.year) {
      const dy = Math.abs(paper.year - cand.year);
      if (dy === 0) s += 0.05;
      else if (dy > 2) s -= 0.15;
    }
    // Small tie-breaker when a Scholar snippet author overlaps the candidate's author list.
    if (s >= 0.35 && scholarAuthorOverlap(paper.scholarAuthors, cand.authors)) {
      s += 0.06;
    }
    return Math.max(0, Math.min(1, s));
  }

  function applyCanonical(paper, work, source) {
    paper.openalexId = work.openalexId || paper.openalexId;
    paper.doi = work.doi || paper.doi;
    paper.canonicalTitle = work.title;
    paper.venue = work.venue || paper.venue;
    paper.issn_l = work.issn_l || null;
    paper.issn = work.issn || [];
    paper.publisher = work.publisher || null;
    paper.type = work.type || null;
    paper.year = work.year || paper.year;
    paper.authors = work.authors || [];
    paper.authorsSource = source;
    paper.authorsVerified = (work.authors || []).length > 0;
    paper.sourceUrl = work.sourceUrl || (work.doi ? `https://doi.org/${work.doi}` : null);
    paper.resolvedAt = nowIso();
  }

  /** Resolve one paper in place. Returns the (mutated) paper. */
  async function resolvePaper(paper) {
    try {
      // 1. Direct DOI lookup wins.
      if (paper.doi) {
        let w = await window.OpenAlex.getByDoi(paper.doi);
        if (!w || !(w.authors || []).length) {
          const c = await window.Crossref.getByDoi(paper.doi);
          if (c && c.authors.length) {
            if (w && w.openalexId) c.openalexId = w.openalexId;
            applyCanonical(paper, c, 'Crossref');
            paper.resolveStatus = 'resolved';
            return paper;
          }
        }
        if (w) {
          applyCanonical(paper, w, 'OpenAlex');
          paper.resolveStatus = w.authors.length ? 'resolved' : 'unresolved';
          return paper;
        }
      }

      // 2. Title search on OpenAlex (never let a query error abort the resolve).
      let oaCandidates = [];
      try { oaCandidates = await window.OpenAlex.searchByTitle(paper.title, paper.year, 8); }
      catch (e) { oaCandidates = []; }
      // Retry once without the year constraint if nothing came back.
      if (!oaCandidates.length) {
        try { oaCandidates = await window.OpenAlex.searchByTitle(paper.title, null, 8); } catch (e) { /* fall through */ }
      }

      let scored = oaCandidates.map((c) => ({ work: c, score: scoreCandidate(paper, c), src: 'OpenAlex' }));
      scored.sort((a, b) => b.score - a.score);

      // 3. Fallback to Crossref if OpenAlex found nothing OR only weak matches.
      if (!scored.length || scored[0].score < AUTO_ACCEPT) {
        try {
          const crCandidates = await window.Crossref.searchByTitle(paper.title, 6);
          const crScored = crCandidates.map((c) => ({ work: c, score: scoreCandidate(paper, c), src: 'Crossref' }));
          scored = scored.concat(crScored).sort((a, b) => b.score - a.score);
        } catch (e) { /* keep OpenAlex candidates */ }
      }

      paper.candidates = scored.slice(0, 6).map((s) => ({
        openalexId: s.work.openalexId,
        doi: s.work.doi,
        title: s.work.title,
        year: s.work.year,
        venue: s.work.venue,
        authors: s.work.authors,
        score: Math.round(s.score * 100) / 100,
        source: s.src,
        __work: s.work,
      }));

      if (scored.length && scored[0].score >= AUTO_ACCEPT) {
        applyCanonical(paper, scored[0].work, scored[0].src);
        paper.resolveStatus = paper.authorsVerified ? 'resolved' : 'unresolved';
      } else if (scored.length && scored[0].score >= AMBIGUOUS_MIN) {
        // Tentatively apply best but flag for review.
        applyCanonical(paper, scored[0].work, scored[0].src);
        paper.resolveStatus = 'ambiguous';
      } else {
        paper.resolveStatus = 'unresolved';
        paper.authorsVerified = false;
      }

      // Rescue: an OpenAlex id is required to fetch citing works. If we resolved
      // via Crossref (DOI but no OpenAlex id), look the DOI up in OpenAlex to
      // obtain the id (and prefer OpenAlex's author list when available).
      if (paper.doi && !paper.openalexId) {
        try {
          const w = await window.OpenAlex.getByDoi(paper.doi);
          if (w && w.openalexId) {
            paper.openalexId = w.openalexId;
            if ((w.authors || []).length) {
              paper.authors = w.authors; paper.authorsVerified = true;
              paper.authorsSource = 'OpenAlex (via DOI)';
            }
            if (paper.authorsVerified && paper.resolveStatus !== 'ambiguous') paper.resolveStatus = 'resolved';
          }
        } catch (e) { /* keep prior status */ }
      }
    } catch (e) {
      paper.resolveStatus = 'error';
      paper.resolveError = String(e && e.message ? e.message : e);
    }
    return paper;
  }

  /** Resolve a manually-entered paper (by DOI, or by title). */
  async function resolveManual({ doi, title, year }) {
    const { uid } = window.Util;
    const paper = {
      id: uid('paper'), title: title || '', year: year || null, venue: '',
      scholarAuthors: '', scholarCitedBy: null, scholarUrl: null,
      doi: normalizeDoi(doi), openalexId: null, authors: [], authorsSource: null,
      authorsVerified: false, resolveStatus: 'pending', candidates: [],
      include: true, manual: true,
    };
    await resolvePaper(paper);
    return paper;
  }

  /** Resolve a list of papers with bounded concurrency + progress. */
  async function resolveAll(papers, onProgress) {
    // Concurrency 2 keeps us gentle on OpenAlex's rate limits.
    await mapLimit(papers, (p) => resolvePaper(p), { concurrency: 2, onProgress });
    return papers;
  }

  /** Apply a user-chosen candidate to a paper. */
  function chooseCandidate(paper, candidate) {
    const oaUrl = candidate.openalexId
      ? (/^https?:\/\//i.test(candidate.openalexId) ? candidate.openalexId : `https://openalex.org/${candidate.openalexId}`)
      : null;
    const work = candidate.__work || {
      openalexId: oaUrl, doi: candidate.doi, title: candidate.title,
      year: candidate.year, venue: candidate.venue, authors: candidate.authors || [],
      issn_l: null, issn: [], publisher: null, type: null,
      sourceUrl: oaUrl || (candidate.doi ? `https://doi.org/${candidate.doi}` : null),
    };
    applyCanonical(paper, work, candidate.source || 'OpenAlex');
    paper.resolveStatus = paper.authorsVerified ? 'resolved' : 'unresolved';
    return paper;
  }

  window.Resolver = { resolvePaper, resolveManual, resolveAll, chooseCandidate };
})();
