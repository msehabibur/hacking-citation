/*
 * semanticscholar.js — Semantic Scholar Graph API client (CORS-enabled).
 * Used as a SECONDARY source: to find additional citing works not in OpenAlex,
 * and to cross-check author lists. No API key required (rate-limited).
 */
(function () {
  const { AppConfig, fetchJSON, normalizeDoi, isValidDoi, sleep } = window.Util;

  /** Format a Semantic Scholar paper identifier; return null for unsupported URLs (e.g. OpenAlex). */
  function toS2PaperId(idOrDoi) {
    if (!idOrDoi) return null;
    const raw = String(idOrDoi).trim();
    if (!raw || /^https?:\/\/openalex\.org\//i.test(raw)) return null;
    if (/^(DOI|ARXIV|MAG|ACL|PMID|PMCID|CorpusId):/i.test(raw)) return raw;
    if (isValidDoi(raw)) return `DOI:${normalizeDoi(raw)}`;
    return raw;
  }

  function authHeaders() {
    const key = AppConfig.s2ApiKey;
    return key ? { 'x-api-key': key } : {};
  }

  function shapePaper(p) {
    if (!p) return null;
    const authors = (p.authors || []).map((a) => ({
      name: window.Util.cleanText(a.name || ''), rawName: a.name || '',
      openalexId: null, s2Id: a.authorId || null, institutions: [],
    })).filter((x) => x.name);
    const ext = p.externalIds || {};
    return {
      openalexId: null,
      s2Id: p.paperId || null,
      doi: normalizeDoi(ext.DOI),
      title: window.Util.cleanText(p.title || ''),
      year: p.year || null,
      type: (p.publicationTypes && p.publicationTypes[0]) || null,
      publicationTypes: p.publicationTypes || [],
      citedByCount: typeof p.citationCount === 'number' ? p.citationCount : null,
      authors,
      venue: window.Util.cleanText(p.venue || (p.journal && p.journal.name) || null),
      issn_l: null,
      issn: [],
      publisher: null,
      landingUrl: p.url || null,
      sourceUrl: p.paperId ? `https://www.semanticscholar.org/paper/${p.paperId}` : (p.url || null),
    };
  }

  const PAPER_FIELDS = 'title,year,venue,journal,externalIds,citationCount,publicationTypes,url,authors';

  /** Resolve a paper id: accepts "DOI:...", "10.x/..." or an S2 paperId. */
  async function getPaper(idOrDoi) {
    const id = toS2PaperId(idOrDoi);
    if (!id) return null;
    const url = `${AppConfig.s2Base}/paper/${encodeURIComponent(id)}?fields=${PAPER_FIELDS}`;
    const res = await fetchJSON(url, { headers: authHeaders() });
    return shapePaper(res);
  }

  /**
   * Fetch citing papers for an S2 paper id (or DOI). Paged (offset/limit).
   * S2 is aggressively rate-limited without a key, so this throttles.
   */
  async function getCitingPapers(idOrDoi, onProgress, maxPages = 20) {
    const id = toS2PaperId(idOrDoi);
    if (!id) return [];
    const out = [];
    let offset = 0;
    const limit = 100;
    for (let page = 0; page < maxPages; page++) {
      const url = `${AppConfig.s2Base}/paper/${encodeURIComponent(id)}/citations` +
        `?fields=${PAPER_FIELDS}&offset=${offset}&limit=${limit}`;
      let res;
      try {
        res = await fetchJSON(url, { retries: 2, headers: authHeaders() });
      } catch (e) {
        break; // S2 is optional; fail soft.
      }
      if (!res) break;
      const data = res.data || [];
      for (const row of data) {
        const p = shapePaper(row.citingPaper);
        if (p) out.push(p);
      }
      if (onProgress) onProgress(out.length);
      if (data.length < limit || res.next == null) break;
      offset = res.next;
      await sleep(AppConfig.s2ApiKey ? 350 : 1200);
    }
    return out;
  }

  /**
   * Fetch citing papers WITH citation context: the sentence(s) where the cited
   * paper is referenced, the citation intent, and S2's "influential" flag.
   * @returns {Promise<Array<{doi, title, s2Id, contexts:string[], intents:string[], isInfluential:boolean}>>}
   */
  async function getCitationContexts(idOrDoi, onProgress, maxPages = 30) {
    const id = toS2PaperId(idOrDoi);
    if (!id) return [];
    const fields = 'contexts,intents,isInfluential,' + PAPER_FIELDS;
    const out = [];
    let offset = 0; const limit = 100;
    for (let page = 0; page < maxPages; page++) {
      const url = `${AppConfig.s2Base}/paper/${encodeURIComponent(id)}/citations` +
        `?fields=${fields}&offset=${offset}&limit=${limit}`;
      let res;
      try { res = await fetchJSON(url, { retries: 3, headers: authHeaders() }); }
      catch (e) { break; }
      if (!res) break;
      const data = res.data || [];
      for (const row of data) {
        const cp = shapePaper(row.citingPaper) || {};
        out.push({
          doi: cp.doi || null,
          title: cp.title || '',
          s2Id: cp.s2Id || null,
          contexts: row.contexts || [],
          intents: row.intents || [],
          isInfluential: !!row.isInfluential,
        });
      }
      if (onProgress) onProgress(out.length);
      if (data.length < limit || res.next == null) break;
      offset = res.next;
      // With a key S2 allows ~1 req/s; without, be very gentle.
      await sleep(AppConfig.s2ApiKey ? 350 : 1500);
    }
    return out;
  }

  /** Search author profiles by name (fallback source when OpenAlex is throttled). */
  async function searchAuthors(name, limit = 8) {
    if (!name) return [];
    const url = `${AppConfig.s2Base}/author/search?query=${encodeURIComponent(name)}` +
      `&fields=name,affiliations,paperCount,citationCount&limit=${limit}`;
    // Keyless S2 shares a global pool that 429s in bursts — retry patiently.
    const res = await fetchJSON(url, { retries: 5, headers: authHeaders() });
    return ((res && res.data) || []).map((a) => ({
      s2Id: a.authorId,
      name: a.name,
      topInstitution: (a.affiliations && a.affiliations[0]) || null,
      worksCount: a.paperCount,
      citedByCount: a.citationCount,
    }));
  }

  /** Fetch all papers for an S2 author id (paged), shaped like works. */
  async function getAuthorPapers(authorId, onProgress, maxPages = 20) {
    if (!authorId) return [];
    const out = [];
    let offset = 0; const limit = 100;
    for (let page = 0; page < maxPages; page++) {
      const url = `${AppConfig.s2Base}/author/${encodeURIComponent(authorId)}/papers` +
        `?fields=${PAPER_FIELDS}&offset=${offset}&limit=${limit}`;
      let res;
      try { res = await fetchJSON(url, { retries: 2, headers: authHeaders() }); }
      catch (e) { break; }
      if (!res) break;
      const data = res.data || [];
      for (const p of data) { const sp = shapePaper(p); if (sp) out.push(sp); }
      if (onProgress) onProgress(out.length);
      if (data.length < limit || res.next == null) break;
      offset = res.next;
      await sleep(AppConfig.s2ApiKey ? 350 : 1200);
    }
    return out;
  }

  window.SemanticScholar = { getPaper, getCitingPapers, getCitationContexts, searchAuthors, getAuthorPapers, shapePaper, toS2PaperId };
})();
