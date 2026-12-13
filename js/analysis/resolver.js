/*
 * resolver.js — resolve a Scholar publication (title/year/DOI) to a canonical
 * work with a verified full author list. Never trusts Scholar's author snippet.
 *
 * OpenAlex bills title searches at ten times the price of a list call and
 * serves single records for free, so the order is:
 *   1. DOI lookup on OpenAlex (free);
 *   2. the author's own OpenAlex works, fetched once and matched here by title;
 *   3. Crossref title search (free), then the DOI on OpenAlex (free);
 *   4. OpenAlex title search, only when the steps above found no clear match.
 */
(function () {
  const { titleSimilarity, normalizeDoi, normTitle, mapLimit, nowIso } = window.Util;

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
    paper.authorsTruncated = !!work.authorsTruncated;
    if (work.topic) paper.topic = work.topic;
    paper.sourceUrl = work.sourceUrl || (work.doi ? `https://doi.org/${work.doi}` : null);
    if (typeof work.citedByCount === 'number' && work.openalexId) paper.oaCitedBy = work.citedByCount;
    paper.resolvedAt = nowIso();
  }

  /** A work from a list response has at most 100 authors. Replace them with the full list. */
  async function withFullAuthors(work) {
    if (!work || !work.authorsTruncated || !work.openalexId) return work;
    try {
      const full = await window.OpenAlex.getFullAuthors(work.openalexId);
      if (full && full.length >= (work.authors || []).length) { work.authors = full; work.authorsTruncated = false; }
    } catch (e) { /* keep the first 100 */ }
    return work;
  }

  /* ---- the author's own OpenAlex works, matched locally ---- */

  function tokens(title) { return normTitle(title).split(' ').filter((t) => t.length > 2); }

  function buildWorkIndex(works) {
    const exact = new Map();
    const byToken = new Map();
    works.forEach((w, i) => {
      const nt = normTitle(w.title);
      if (!nt) return;
      if (exact.has(nt)) exact.get(nt).push(i); else exact.set(nt, [i]);
      for (const t of new Set(tokens(w.title))) {
        const arr = byToken.get(t);
        if (arr) arr.push(i); else byToken.set(t, [i]);
      }
    });
    return { works, exact, byToken };
  }

  /** Best match of a Scholar paper among the indexed works, or null. */
  function matchLocal(paper, index) {
    if (!index || !paper.title) return null;
    let pool = index.exact.get(normTitle(paper.title));
    if (!pool) {
      // Only works that share at least two title words are scored.
      const counts = new Map();
      for (const t of new Set(tokens(paper.title))) {
        const arr = index.byToken.get(t);
        if (!arr || arr.length > index.works.length * 0.3 + 5) continue;
        for (const i of arr) counts.set(i, (counts.get(i) || 0) + 1);
      }
      pool = [...counts.entries()].filter(([, n]) => n >= 2).map(([i]) => i);
    }
    let best = null, bestScore = 0;
    for (const i of pool) {
      const w = index.works[i];
      const sc = scoreCandidate(paper, w) + Math.min(w.citedByCount || 0, 1000) * 1e-6;
      if (sc > bestScore) { best = w; bestScore = sc; }
    }
    return best && bestScore >= AUTO_ACCEPT ? best : null;
  }

  /**
   * Other OpenAlex records of the same paper. OpenAlex often keeps a preprint
   * and its conference or journal version as separate works, each with its own
   * citing papers, where Google Scholar shows one merged entry.
   * @returns {Array<{openalexId, type, venue, year, citedByCount}>}
   */
  function findVersions(paper, index) {
    if (!index || !paper.openalexId) return [];
    const keys = new Set([normTitle(paper.canonicalTitle), normTitle(paper.title)].filter(Boolean));
    const out = [];
    const seen = new Set([paper.openalexId]);
    for (const k of keys) {
      for (const i of (index.exact.get(k) || [])) {
        const w = index.works[i];
        if (!w.openalexId || seen.has(w.openalexId)) continue;
        if (paper.year && w.year && Math.abs(paper.year - w.year) > 3) continue;
        seen.add(w.openalexId);
        out.push({ openalexId: w.openalexId, type: w.type || null, venue: w.venue || null, year: w.year || null,
          citedByCount: typeof w.citedByCount === 'number' ? w.citedByCount : null });
      }
    }
    return out;
  }

  /** The bare OpenAlex work id of an id or its URL. */
  function workKey(id) {
    const m = String(id || '').match(/W\d+$/i);
    return m ? m[0].toUpperCase() : null;
  }

  /**
   * A Google Scholar profile can list one paper several times: a second entry
   * with a cut title, the preprint, a conference abstract. Entries that
   * resolve to the same OpenAlex record are one paper, and its citing papers
   * must be counted once. The entry with the most Scholar citations stays; the
   * others get `duplicateOf` (its id) and are left out of the analysis, and
   * their records are read with it as versions.
   * @returns {number} how many entries are marked as duplicates
   */
  function linkDuplicates(papers) {
    // A tentative match is not proof that two entries are one paper.
    const list = (papers || []).filter((p) => p && p.include && p.resolveStatus !== 'ambiguous' && workKey(p.openalexId));
    const records = (p) => [workKey(p.openalexId), ...(p.versions || []).map((v) => workKey(v.openalexId))].filter(Boolean);
    const parent = new Map(list.map((p) => [p, p]));
    const find = (p) => { while (parent.get(p) !== p) { parent.set(p, parent.get(parent.get(p))); p = parent.get(p); } return p; };
    const owner = new Map();   // record id -> an entry that has it
    for (const p of list) {
      for (const r of records(p)) {
        const q = owner.get(r);
        if (q) parent.set(find(p), find(q)); else owner.set(r, p);
      }
    }
    const groups = new Map();
    for (const p of list) { const r = find(p); const g = groups.get(r); if (g) g.push(p); else groups.set(r, [p]); }
    for (const p of (papers || [])) if (p) delete p.duplicateOf;
    let marked = 0;
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const main = g.slice().sort((x, y) => (y.scholarCitedBy || 0) - (x.scholarCitedBy || 0) || (y.oaCitedBy || 0) - (x.oaCitedBy || 0))[0];
      const have = new Set(records(main));
      main.versions = (main.versions || []).slice();
      for (const p of g) {
        if (p === main) continue;
        p.duplicateOf = main.id;
        marked++;
        const own = { openalexId: p.openalexId, type: p.type || null, venue: p.venue || null, year: p.year || null,
          citedByCount: typeof p.oaCitedBy === 'number' ? p.oaCitedBy : null };
        for (const v of [own, ...(p.versions || [])]) {
          const k = workKey(v.openalexId);
          if (k && !have.has(k)) { have.add(k); main.versions.push(v); }
        }
      }
    }
    return marked;
  }

  /**
   * Group a list of OpenAlex works so that records of the same paper come
   * together: the most cited record leads and the others are its versions.
   * @returns {Array<{main:object, versions:Array}>}
   */
  function groupVersions(works) {
    const groups = new Map();
    const order = [];
    for (const w of works) {
      const nt = normTitle(w.title);
      const list = nt ? groups.get(nt) : null;
      const g = list && list.find((x) => !x.main.year || !w.year || Math.abs(x.main.year - w.year) <= 3);
      if (g) {
        if ((w.citedByCount || 0) > (g.main.citedByCount || 0)) { g.rest.push(g.main); g.main = w; } else g.rest.push(w);
        continue;
      }
      const fresh = { main: w, rest: [] };
      order.push(fresh);
      if (nt) { if (list) list.push(fresh); else groups.set(nt, [fresh]); }
    }
    return order.map((g) => ({
      main: g.main,
      versions: g.rest.filter((w) => w.openalexId).map((w) => ({ openalexId: w.openalexId, type: w.type || null,
        venue: w.venue || null, year: w.year || null, citedByCount: typeof w.citedByCount === 'number' ? w.citedByCount : null })),
    }));
  }

  /**
   * Find the profile owner's OpenAlex author id(s) from a few resolved papers
   * and fetch all of their works: one list call per 200 works.
   * @param {Array} papers  the profile's papers (a few get resolved here)
   * @param {string[]} me   the owner's name and its variants
   */
  async function discoverAuthorIndex(papers, me, onStatus = () => {}, ctx = undefined) {
    const names = (me || []).filter(Boolean);
    if (!names.length) return null;
    const matcher = new window.Names.NameMatcher([]);
    const sample = papers.filter((p) => p.title)
      .slice().sort((a, b) => (b.scholarCitedBy || 0) - (a.scholarCitedBy || 0)).slice(0, 6);
    const tally = new Map();
    let resolved = 0;
    for (const p of sample) {
      if (p.resolveStatus !== 'resolved') await resolvePaper(p, ctx);
      if (p.resolveStatus !== 'resolved') continue;
      resolved++;
      const ids = new Set((p.authors || [])
        .filter((a) => a.openalexId && names.some((n) => matcher.same(n, a.name))).map((a) => a.openalexId));
      for (const id of ids) tally.set(id, (tally.get(id) || 0) + 1);
      onStatus(`Finding the author on OpenAlex (${resolved}/${sample.length})`);
    }
    const need = resolved >= 3 ? 2 : 1;
    const ids = [...tally.entries()].filter(([, n]) => n >= need).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => id);
    if (!ids.length) return null;
    const works = [];
    const seen = new Set();
    for (const id of ids) {
      const list = await window.OpenAlex.getAuthorWorks(id, (n, total) =>
        onStatus(`Reading the author's works from OpenAlex (${n}${total ? ' of ' + total : ''})`));
      for (const w of list) if (w && w.openalexId && !seen.has(w.openalexId)) { seen.add(w.openalexId); works.push(w); }
    }
    return works.length ? Object.assign(buildWorkIndex(works), { authorIds: ids }) : null;
  }

  /**
   * How many OpenAlex title searches a bulk run may make. A search costs 10
   * credits and is tried with and without the year, and most of the day's
   * allowance has to be left for the citation lists.
   */
  let indexCache = null;   // { key, index } of the last author whose works were read

  function searchAllowance() {
    const b = window.Util.oaBudget || {};
    const hasKey = window.OpenAlex.hasKey();
    if (b.spent) return 0;
    const remaining = b.remaining != null ? b.remaining : (hasKey ? 10000 : 1000);
    return Math.floor(remaining * (hasKey ? 0.5 : 0.25) / 20);
  }

  /** A bulk run searches only for cited papers, and only while its ration lasts. */
  function mayUseSearch(paper, ctx) {
    if (!ctx.paid) return true;                  // a single paper the user asked for
    if (paper.scholarCitedBy === 0) return false; // nothing to count for this paper
    if (ctx.paid.left <= 0) return false;
    ctx.paid.left--;
    return true;
  }

  /**
   * Resolve one paper in place. Returns the (mutated) paper.
   * @param {object} ctx  optional { authorIndex } from discoverAuthorIndex() and
   *                      { paid } from resolveAll(), the ration of title searches
   */
  async function resolvePaper(paper, ctx = {}) {
    try {
      delete paper.resolveError;
      // 1. Direct DOI lookup wins.
      if (paper.doi) {
        let w = await window.OpenAlex.getByDoi(paper.doi);
        if (!w || !(w.authors || []).length) {
          const c = await window.Crossref.getByDoi(paper.doi);
          if (c && c.authors.length) {
            if (w && w.openalexId) { c.openalexId = w.openalexId; c.citedByCount = w.citedByCount; }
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

      // 2. The author's own works on OpenAlex, matched here by title.
      const local = matchLocal(paper, ctx.authorIndex);
      if (local) {
        applyCanonical(paper, await withFullAuthors(local), 'OpenAlex');
        paper.candidates = [];
        paper.resolveStatus = paper.authorsVerified ? 'resolved' : 'unresolved';
        return paper;
      }

      // 3. Crossref title search (never let a query error abort the resolve).
      let scored = [];
      try {
        const crCandidates = await window.Crossref.searchByTitle(paper.title, 6);
        scored = crCandidates.map((c) => ({ work: c, score: scoreCandidate(paper, c), src: 'Crossref' }));
        scored.sort((a, b) => b.score - a.score);
      } catch (e) { scored = []; }

      // 4. OpenAlex title search when Crossref found nothing or only weak matches.
      // This is the one paid lookup (10 credits a call), so a bulk run rations it.
      delete paper.searchSkipped;
      const weak = !scored.length || scored[0].score < AUTO_ACCEPT;
      if (weak && !mayUseSearch(paper, ctx)) paper.searchSkipped = true;
      if (weak && !paper.searchSkipped) {
        let oaCandidates = [];
        try {
          oaCandidates = await window.OpenAlex.searchByTitle(paper.title, paper.year, 8);
          // Retry once without the year constraint if nothing came back.
          if (!oaCandidates.length && paper.year) oaCandidates = await window.OpenAlex.searchByTitle(paper.title, null, 8);
        } catch (e) {
          if (e && (e.__budget || e.__auth)) { paper.resolveError = e.message; if (ctx.paid) ctx.paid.left = 0; }
        }
        const oaScored = oaCandidates.map((c) => ({ work: c, score: scoreCandidate(paper, c), src: 'OpenAlex' }));
        scored = scored.concat(oaScored).sort((a, b) => b.score - a.score);
      }

      if (scored.length && scored[0].src === 'OpenAlex') await withFullAuthors(scored[0].work);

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
        // The best candidate is shown, and it is left out of the analysis until the
        // user confirms it: a look-alike title can belong to another paper.
        applyCanonical(paper, scored[0].work, scored[0].src);
        paper.resolveStatus = 'ambiguous';
        paper.authorsVerified = false;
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
            if (typeof w.citedByCount === 'number') paper.oaCitedBy = w.citedByCount;
            if (w.topic) paper.topic = w.topic;
            if ((w.authors || []).length) {
              paper.authors = w.authors; paper.authorsVerified = paper.resolveStatus !== 'ambiguous';
              paper.authorsSource = 'OpenAlex (via DOI)';
            }
            if (paper.authorsVerified) paper.resolveStatus = 'resolved';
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

  /**
   * Resolve a list of papers with bounded concurrency and progress.
   * @param {{me?:string[], onStatus?:(msg:string)=>void}} opts  `me` is the
   *   profile owner's name forms; with it the author's works are fetched once
   *   and most papers are matched without a search.
   */
  async function resolveAll(papers, onProgress, opts = {}) {
    const ctx = { paid: { left: searchAllowance() } };
    const open = papers.filter((p) => !p.doi && p.resolveStatus !== 'resolved');
    const me = (opts.me || []).filter(Boolean);
    if (me.length && open.length >= 3) {
      // The author's works are read once and kept for later lookups of the same person.
      const key = me.join('|').toLowerCase();
      if (indexCache && indexCache.key === key) ctx.authorIndex = indexCache.index;
      else {
        try {
          const authorIndex = await discoverAuthorIndex(open, me, opts.onStatus, { paid: ctx.paid });
          if (authorIndex) { ctx.authorIndex = authorIndex; indexCache = { key, index: authorIndex }; }
        } catch (e) { /* fall back to one lookup per paper */ }
      }
    }
    // The most cited papers go first, so the rationed searches go to them.
    const todo = papers.filter((p) => p.resolveStatus !== 'resolved')
      .sort((x, y) => (y.scholarCitedBy || 0) - (x.scholarCitedBy || 0));
    const already = papers.length - todo.length;
    if (onProgress && already) onProgress(already, papers.length);
    await mapLimit(todo, (p) => resolvePaper(p, ctx), {
      concurrency: 3,
      onProgress: onProgress ? (d) => onProgress(already + d, papers.length) : undefined,
    });
    // Preprint and published records of one paper are read together in the analysis.
    if (ctx.authorIndex) {
      for (const p of papers) if (p.resolveStatus === 'resolved') p.versions = findVersions(p, ctx.authorIndex);
    }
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

  window.Resolver = { resolvePaper, resolveManual, resolveAll, chooseCandidate, buildWorkIndex, matchLocal, discoverAuthorIndex, searchAllowance, findVersions, groupVersions, linkDuplicates };
})();
