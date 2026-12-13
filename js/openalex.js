/*
 * openalex.js — OpenAlex API client (CORS-enabled, free, no key).
 * OpenAlex is the PRIMARY source for verified author lists and citing works.
 * Docs: https://docs.openalex.org
 */
(function () {
  const { AppConfig, fetchJSON, normalizeDoi } = window.Util;

  function mailtoParam() {
    // mailto => OpenAlex "polite pool" (free, higher limits). api_key => OpenAlex
    // Premium (paid) for even higher caps; appended only if the user set one.
    let s = `mailto=${encodeURIComponent(AppConfig.mailto || '')}`;
    if (AppConfig.openAlexApiKey) s += `&api_key=${encodeURIComponent(AppConfig.openAlexApiKey)}`;
    return s;
  }

  // Only request the fields we use, to keep payloads small.
  const WORK_SELECT = [
    'id', 'doi', 'title', 'display_name', 'publication_year', 'type',
    'cited_by_count', 'authorships', 'primary_location', 'is_retracted',
  ].join(',');

  function extractAuthors(work) {
    const a = (work && work.authorships) || [];
    const normOrcid = window.Names && window.Names.normalizeOrcid;
    return a.map((au) => ({
      name: window.Util.cleanText((au.author && au.author.display_name) || au.raw_author_name || ''),
      rawName: au.raw_author_name || '',
      openalexId: (au.author && au.author.id) || null,
      orcid: normOrcid ? normOrcid(au.author && au.author.orcid) : ((au.author && au.author.orcid) || null),
      institutions: (au.institutions || []).map((i) => i.display_name).filter(Boolean),
      countries: (au.countries || []).filter(Boolean),
    })).filter((x) => x.name);
  }

  function extractVenue(work) {
    const loc = work && work.primary_location;
    const src = loc && loc.source;
    return {
      venue: window.Util.cleanText((src && src.display_name) || null),
      issn_l: (src && src.issn_l) || null,
      issn: (src && src.issn) || [],
      sourceId: (src && src.id) || null,
      publisher: (src && src.host_organization_name) || null,
      landingUrl: (loc && loc.landing_page_url) || null,
    };
  }

  function shapeWork(work) {
    if (!work) return null;
    const venue = extractVenue(work);
    return {
      openalexId: work.id || null,
      doi: normalizeDoi(work.doi),
      title: window.Util.cleanText(work.title || work.display_name || ''),
      year: work.publication_year || null,
      type: work.type || null,
      citedByCount: typeof work.cited_by_count === 'number' ? work.cited_by_count : null,
      isRetracted: !!work.is_retracted,
      authors: extractAuthors(work),
      venue: venue.venue,
      issn_l: venue.issn_l,
      issn: venue.issn,
      sourceId: venue.sourceId,
      publisher: venue.publisher,
      landingUrl: venue.landingUrl,
      sourceUrl: work.id ? work.id.replace('https://openalex.org/', 'https://openalex.org/') : null,
    };
  }

  /** Look up a single work by DOI. Returns shaped work or null. */
  async function getByDoi(doi) {
    const d = normalizeDoi(doi);
    if (!d) return null;
    const url = `${AppConfig.openAlexBase}/works/doi:${encodeURIComponent(d)}?select=${WORK_SELECT}&${mailtoParam()}`;
    const w = await fetchJSON(url);
    return shapeWork(w);
  }

  /** Look up by OpenAlex work id (full URL or bare W-id). */
  async function getById(id) {
    if (!id) return null;
    const bare = String(id).replace(/^https?:\/\/openalex\.org\//i, '');
    const url = `${AppConfig.openAlexBase}/works/${encodeURIComponent(bare)}?select=${WORK_SELECT}&${mailtoParam()}`;
    const w = await fetchJSON(url);
    return shapeWork(w);
  }

  /** Search works by title (optionally constrained by year). Returns shaped candidates. */
  async function searchByTitle(title, year, perPage = 10) {
    if (!title) return [];
    // Commas/colons/parentheses/exclamation marks break OpenAlex's filter syntax,
    // so strip them — title.search matches tokens anyway.
    const clean = String(title)
      .replace(/[,:|()<>=\[\]{}"!]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 280);
    if (!clean) return [];
    let filter = `title.search:${encodeURIComponent(clean)}`;
    if (year) filter += `,publication_year:${year}`;
    const url = `${AppConfig.openAlexBase}/works?filter=${filter}&per-page=${perPage}&select=${WORK_SELECT}&${mailtoParam()}`;
    const res = await fetchJSON(url);
    const results = (res && res.results) || [];
    return results.map(shapeWork).filter(Boolean);
  }

  /**
   * Fetch ALL citing works for a given OpenAlex work id, via cursor paging.
   * @param {string} workId  OpenAlex id (URL or bare W-id)
   * @param {(fetched, total)=>void} onProgress
   * @returns {Promise<Array>} shaped citing works
   */
  async function getCitingWorks(workId, onProgress) {
    if (!workId) return [];
    const bare = String(workId).replace(/^https?:\/\/openalex\.org\//i, '');
    let cursor = '*';
    const out = [];
    let total = null;
    let guard = 0;
    while (cursor && guard < 500) {
      guard++;
      const url = `${AppConfig.openAlexBase}/works?filter=cites:${encodeURIComponent(bare)}` +
        `&per-page=200&cursor=${encodeURIComponent(cursor)}&select=${WORK_SELECT}&${mailtoParam()}`;
      const res = await fetchJSON(url);
      if (!res) break;
      if (total == null) total = (res.meta && res.meta.count) || 0;
      const results = res.results || [];
      for (const w of results) out.push(shapeWork(w));
      if (onProgress) onProgress(out.length, total);
      cursor = res.meta && res.meta.next_cursor;
      if (!results.length) break;
    }
    return out;
  }

  /**
   * Fetch ALL works for an OpenAlex author id, via cursor paging. Each work
   * arrives with its full authorship list, so papers imported this way are
   * already "resolved" — no separate verification round-trips needed.
   */
  async function getAuthorWorks(authorId, onProgress) {
    if (!authorId) return [];
    const bare = String(authorId).replace(/^https?:\/\/openalex\.org\//i, '');
    let cursor = '*';
    const out = [];
    let total = null;
    let guard = 0;
    while (cursor && guard < 100) {
      guard++;
      const url = `${AppConfig.openAlexBase}/works?filter=author.id:${encodeURIComponent(bare)}` +
        `&per-page=200&cursor=${encodeURIComponent(cursor)}&select=${WORK_SELECT}&${mailtoParam()}`;
      const res = await fetchJSON(url);
      if (!res) break;
      if (total == null) total = (res.meta && res.meta.count) || 0;
      const results = res.results || [];
      for (const w of results) out.push(shapeWork(w));
      if (onProgress) onProgress(out.length, total);
      cursor = res.meta && res.meta.next_cursor;
      if (!results.length) break;
    }
    return out;
  }

  /** Search author profiles by name (used to help identity confirmation). */
  async function searchAuthors(name, perPage = 10) {
    if (!name) return [];
    const url = `${AppConfig.openAlexBase}/authors?search=${encodeURIComponent(name)}&per-page=${perPage}&${mailtoParam()}`;
    // bypassCircuit: user-clicked search — always attempt for real, but quick:
    // cap backoff waits so the UI can fall back to Semantic Scholar fast.
    const res = await fetchJSON(url, { retries: 1, bypassCircuit: true, quick: true });
    const results = (res && res.results) || [];
    return results.map((a) => ({
      openalexId: a.id,
      name: a.display_name,
      altNames: a.display_name_alternatives || [],
      worksCount: a.works_count,
      citedByCount: a.cited_by_count,
      topInstitution: a.last_known_institutions && a.last_known_institutions[0]
        ? a.last_known_institutions[0].display_name : (a.last_known_institution && a.last_known_institution.display_name) || null,
      orcid: a.orcid || null,
    }));
  }

  /**
   * Fetch journal-level metrics for a set of OpenAlex source ids.
   * Returns [{sourceId, name, issn_l, issn, metric}] where metric is
   * summary_stats.2yr_mean_citedness — a free, CiteScore/JIF-like proxy.
   * @param {(done,total)=>void} onProgress
   */
  async function getSources(sourceIds, onProgress) {
    const ids = [...new Set((sourceIds || []).filter(Boolean).map((s) => String(s).replace(/^https?:\/\/openalex\.org\//i, '')))];
    const out = [];
    const CHUNK = 50; // OpenAlex OR-filter cap
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const url = `${AppConfig.openAlexBase}/sources?filter=openalex_id:${chunk.join('|')}` +
        `&per-page=${CHUNK}&select=id,display_name,issn_l,issn,summary_stats&${mailtoParam()}`;
      const res = await fetchJSON(url);
      for (const s of ((res && res.results) || [])) {
        out.push({
          sourceId: s.id,
          name: s.display_name || null,
          issn_l: s.issn_l || null,
          issn: s.issn || [],
          metric: s.summary_stats ? s.summary_stats['2yr_mean_citedness'] : null,
        });
      }
      if (onProgress) onProgress(Math.min(i + CHUNK, ids.length), ids.length);
    }
    return out;
  }

  window.OpenAlex = {
    getByDoi, getById, searchByTitle, getCitingWorks, getAuthorWorks, searchAuthors, getSources, shapeWork, extractAuthors,
  };
})();
