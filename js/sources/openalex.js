/*
 * openalex.js — OpenAlex API client (CORS-enabled, free, no key).
 * OpenAlex is the PRIMARY source for verified author lists and citing works.
 * Docs: https://docs.openalex.org
 */
(function () {
  const { AppConfig, fetchJSON, normalizeDoi, sleep } = window.Util;

  function mailtoParam() {
    // api_key is the user's own free OpenAlex key (10,000 credits a day and
    // cursor paging). Without it the app pages by page number.
    let s = `mailto=${encodeURIComponent(AppConfig.mailto || '')}`;
    if (AppConfig.openAlexApiKey) s += `&api_key=${encodeURIComponent(AppConfig.openAlexApiKey)}`;
    return s;
  }

  // Only request the fields we use, to keep payloads small.
  const WORK_SELECT = [
    'id', 'doi', 'title', 'display_name', 'publication_year', 'type',
    'cited_by_count', 'authorships', 'primary_location', 'is_retracted', 'is_authors_truncated', 'primary_topic',
  ].join(',');

  const PER_PAGE = 200;          // the largest page OpenAlex accepts
  const KEYLESS_WINDOW = 10000;  // page-number paging stops at 10,000 results

  function hasKey() { return !!AppConfig.openAlexApiKey; }

  function extractAuthors(work) {
    const a = (work && work.authorships) || [];
    const normOrcid = window.Names && window.Names.normalizeOrcid;
    const named = (au) => (au.institutions || []).filter((i) => i && i.display_name);
    return a.map((au) => ({
      name: window.Util.cleanText((au.author && au.author.display_name) || au.raw_author_name || ''),
      rawName: au.raw_author_name || '',
      openalexId: (au.author && au.author.id) || null,
      orcid: normOrcid ? normOrcid(au.author && au.author.orcid) : ((au.author && au.author.orcid) || null),
      institutions: named(au).map((i) => i.display_name),
      institutionCountries: named(au).map((i) => i.country_code || null),   // same order as institutions
      countries: (au.countries || []).filter(Boolean),
    })).filter((x) => x.name);
  }

  /** The research area OpenAlex assigns to a work: topic, subfield, field, domain. */
  function extractTopic(work) {
    const t = work && work.primary_topic;
    if (!t || !t.display_name) return null;
    return {
      topic: t.display_name,
      subfield: (t.subfield && t.subfield.display_name) || null,
      field: (t.field && t.field.display_name) || null,
      domain: (t.domain && t.domain.display_name) || null,
    };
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
      topic: extractTopic(work),
      // List responses carry at most 100 authors; the single-record lookup has all of them.
      authorsTruncated: !!work.is_authors_truncated,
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

  /** The bare OpenAlex work id ("W2741809807") of an id or its URL. */
  function bareWork(id) {
    const m = String(id || '').match(/W\d+$/i);
    return m ? m[0].toUpperCase() : null;
  }

  const KEYWORDS_KEPT = 6;         // per paper, the ones OpenAlex scores highest
  const KEYWORD_MIN_SCORE = 0.3;   // below this OpenAlex itself is unsure

  /** The keywords OpenAlex assigns to a work, best score first. */
  function extractKeywords(work) {
    return ((work && work.keywords) || [])
      .filter((k) => k && k.display_name && !(typeof k.score === 'number' && k.score < KEYWORD_MIN_SCORE))
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, KEYWORDS_KEPT)
      .map((k) => window.Util.cleanText(k.display_name))
      .filter(Boolean);
  }

  /**
   * Keywords, research area and reference list of one work. A single-record
   * lookup, which OpenAlex serves free of charge.
   * @returns {Promise<{topic, keywords:string[], refs:string[]}|null>} null when OpenAlex has no such work
   */
  async function getExtras(id) {
    const bare = bareWork(id);
    if (!bare) return null;
    const url = `${AppConfig.openAlexBase}/works/${bare}?select=id,primary_topic,keywords,referenced_works&${mailtoParam()}`;
    const w = await fetchJSON(url, { retries: 2 });
    if (!w) return null;
    return {
      topic: extractTopic(w),
      keywords: extractKeywords(w),
      refs: [...new Set((w.referenced_works || []).map(bareWork).filter(Boolean))],
    };
  }

  /** One author record by ORCID or OpenAlex author id. A single-record lookup, free of charge. */
  async function getAuthor(idOrOrcid) {
    const s = String(idOrOrcid || '').trim();
    const orcid = s.match(/\d{4}-\d{4}-\d{4}-\d{3}[\dX]/i);
    const id = s.match(/A\d+$/i);
    if (!orcid && !id) return null;
    const key = orcid ? 'orcid:' + orcid[0].toUpperCase() : id[0].toUpperCase();
    const a = await fetchJSON(`${AppConfig.openAlexBase}/authors/${key}?${mailtoParam()}`, { retries: 1, bypassCircuit: true, quick: true });
    if (!a || !a.id) return null;
    return { openalexId: a.id, name: a.display_name || '', worksCount: a.works_count || 0, citedByCount: a.cited_by_count || 0 };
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

  /** One page of a list, retried through short outages. Budget and key errors pass straight up. */
  async function fetchPage(url) {
    let lastErr;
    for (let round = 0; round < 3; round++) {
      try { return await fetchJSON(url, { patient: true }); }
      catch (e) {
        if (e && (e.__budget || e.__auth || e.__noRetry)) throw e;
        lastErr = e;
        await sleep(6000 * (round + 1));
      }
    }
    throw lastErr;
  }

  function listUrl(filter) {
    return `${AppConfig.openAlexBase}/works?filter=${filter}&per-page=${PER_PAGE}&select=${WORK_SELECT}&${mailtoParam()}`;
  }

  /** With a key: cursor paging, no upper bound. */
  async function pageByCursor(filter, onPage, onProgress) {
    let cursor = '*', total = null, fetched = 0;
    for (let guard = 0; cursor && guard < 20000; guard++) {
      const res = await fetchPage(`${listUrl(filter)}&cursor=${encodeURIComponent(cursor)}`);
      if (!res) break;
      if (total == null) total = (res.meta && res.meta.count) || 0;
      const results = res.results || [];
      fetched += results.length;
      if (results.length) await onPage(results.map(shapeWork));
      if (onProgress) onProgress(fetched, total);
      cursor = res.meta && res.meta.next_cursor;
      if (!results.length) break;
    }
    return { total: total || 0, fetched };
  }

  /** Without a key: page numbers, which reach the first 10,000 results of a query. */
  async function pageByNumber(filter, onPage, onProgress, base = 0) {
    let total = null, fetched = 0;
    for (let page = 1; page <= KEYLESS_WINDOW / PER_PAGE; page++) {
      const res = await fetchPage(`${listUrl(filter)}&page=${page}`);
      if (!res) break;
      if (total == null) {
        total = (res.meta && res.meta.count) || 0;
        if (total > KEYLESS_WINDOW) return { total, fetched: 0, tooMany: true };
      }
      const results = res.results || [];
      fetched += results.length;
      if (results.length) await onPage(results.map(shapeWork));
      if (onProgress) onProgress(base + fetched, total);
      if (!results.length || fetched >= total) break;
    }
    return { total: total || 0, fetched };
  }

  /**
   * Page through every work that matches a filter and hand each page to onPage.
   * Without a key, a query above 10,000 results is split by publication year.
   * @returns {Promise<{total:number, fetched:number}>}
   */
  async function pageAll(filter, onPage, onProgress) {
    if (hasKey()) return pageByCursor(filter, onPage, onProgress);
    const first = await pageByNumber(filter, onPage, onProgress);
    if (!first.tooMany) return first;
    const total = first.total;
    const url = `${AppConfig.openAlexBase}/works?filter=${filter}&group_by=publication_year&per-page=${PER_PAGE}&${mailtoParam()}`;
    const grouped = await fetchPage(url);
    const years = ((grouped && grouped.group_by) || []).filter((g) => g.count > 0 && /^\d{4}$/.test(String(g.key)));
    let fetched = 0;
    for (const g of years) {
      const part = await pageByNumber(`${filter},publication_year:${g.key}`, onPage,
        (f) => onProgress && onProgress(f, total), fetched);
      if (part.tooMany) {
        const e = new Error(`More than 10,000 citing papers in ${g.key} alone. OpenAlex serves a list that long only with a free API key. Add one in step 1.`);
        e.__auth = true; e.__noRetry = true;
        throw e;
      }
      fetched += part.fetched;
    }
    return { total, fetched };
  }

  /**
   * Fetch every citing work of an OpenAlex work.
   * Pass onPage to receive the works page by page (nothing is kept here);
   * without it the full list comes back as `works`.
   * @param {string} workId  OpenAlex id (URL or bare W-id)
   * @param {{onPage?:(works:Array)=>void, onProgress?:(fetched:number,total:number)=>void}|Function} opts
   * @returns {Promise<{total:number, fetched:number, works?:Array}>}
   */
  async function getCitingWorks(workId, opts = {}) {
    if (!workId) return { total: 0, fetched: 0, works: [] };
    if (typeof opts === 'function') opts = { onProgress: opts };
    const bare = String(workId).replace(/^https?:\/\/openalex\.org\//i, '');
    const works = opts.onPage ? null : [];
    const stats = await pageAll(`cites:${encodeURIComponent(bare)}`,
      opts.onPage || ((page) => { for (const w of page) works.push(w); }), opts.onProgress);
    if (works) stats.works = works;
    return stats;
  }

  /**
   * Fetch every work of an OpenAlex author. Each work arrives with its author
   * list (the first 100 names), so papers imported this way are already resolved.
   */
  async function getAuthorWorks(authorId, onProgress) {
    if (!authorId) return [];
    const bare = String(authorId).replace(/^https?:\/\/openalex\.org\//i, '');
    const out = [];
    await pageAll(`author.id:${encodeURIComponent(bare)}`, (page) => { for (const w of page) out.push(w); }, onProgress);
    return out;
  }

  /** The complete author list of one work. Single-record lookups are free on OpenAlex. */
  async function getFullAuthors(workId) {
    if (!workId) return null;
    const bare = String(workId).replace(/^https?:\/\/openalex\.org\//i, '');
    const url = `${AppConfig.openAlexBase}/works/${encodeURIComponent(bare)}?select=id,authorships&${mailtoParam()}`;
    const w = await fetchJSON(url, { retries: 3 });
    return w ? extractAuthors(w) : null;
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
   * Author names that start with the typed text. The autocomplete endpoint is free, so it
   * answers when the daily budget is used up. It matches from the start of a name, so
   * "md habibur" is also asked as "md. habibur" and the two lists are joined.
   */
  async function autocompleteAuthors(text, limit = 10) {
    const q = String(text || '').trim().replace(/\s+/g, ' ');
    if (q.length < 2) return [];
    const forms = [q];
    const dotted = q.replace(/^([A-Za-z]{1,3})\s/, '$1. ');
    if (dotted !== q) forms.push(dotted);
    const undotted = q.replace(/^([A-Za-z]{1,3})\.\s*/, '$1 ');
    if (undotted !== q) forms.push(undotted);
    const lists = await Promise.all(forms.map((f) => fetchJSON(
      `${AppConfig.openAlexBase}/autocomplete/authors?q=${encodeURIComponent(f)}&${mailtoParam()}`,
      { retries: 1, bypassCircuit: true, quick: true }).then((r) => (r && r.results) || [], () => null)));
    if (lists.every((l) => l === null)) throw new Error('OpenAlex did not answer');
    const seen = new Set();
    const out = [];
    for (const a of lists.flat()) {
      if (!a || !a.id || seen.has(a.id)) continue;
      seen.add(a.id);
      out.push({
        openalexId: a.id, name: a.display_name || '', topInstitution: a.hint || null,
        worksCount: a.works_count || 0, citedByCount: a.cited_by_count || 0,
        orcid: a.external_id && /orcid\.org/.test(a.external_id) ? a.external_id : null,
      });
    }
    // The longer records first: they are most often the profile that is looked for.
    return out.sort((x, y) => y.worksCount - x.worksCount).slice(0, limit);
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
    const CHUNK = 100; // OpenAlex takes up to 100 values in one OR filter
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const url = `${AppConfig.openAlexBase}/sources?filter=openalex_id:${chunk.join('|')}` +
        `&per-page=${CHUNK}&select=id,display_name,issn_l,issn,summary_stats&${mailtoParam()}`;
      const res = await fetchJSON(url, { patient: true });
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
    getByDoi, getById, searchByTitle, getCitingWorks, getAuthorWorks, getFullAuthors, searchAuthors, autocompleteAuthors, getSources,
    shapeWork, extractAuthors, extractKeywords, getExtras, getAuthor, hasKey,
  };
})();
