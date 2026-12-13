/*
 * crossref.js — Crossref REST API client (CORS-enabled).
 * Used as a secondary source to verify author lists by DOI/title.
 */
(function () {
  const { AppConfig, fetchJSON, normalizeDoi } = window.Util;

  function shapeItem(item) {
    if (!item) return null;
    const normOrcid = window.Names && window.Names.normalizeOrcid;
    const authors = (item.author || []).map((a) => {
      const given = a.given || '';
      const family = a.family || '';
      const name = window.Util.cleanText((a.name || `${given} ${family}`).trim());
      return { name, rawName: name, openalexId: null,
        orcid: normOrcid ? normOrcid(a.ORCID) : (a.ORCID || null),
        institutions: (a.affiliation || []).map((x) => x.name).filter(Boolean) };
    }).filter((x) => x.name);
    const issn = item.ISSN || [];
    return {
      openalexId: null,
      doi: normalizeDoi(item.DOI),
      title: window.Util.cleanText((item.title && item.title[0]) || ''),
      year: (item.issued && item.issued['date-parts'] && item.issued['date-parts'][0]
        && item.issued['date-parts'][0][0]) || null,
      type: item.type || null,
      citedByCount: typeof item['is-referenced-by-count'] === 'number' ? item['is-referenced-by-count'] : null,
      authors,
      venue: window.Util.cleanText((item['container-title'] && item['container-title'][0]) || null),
      issn_l: issn[0] || null,
      issn,
      publisher: item.publisher || null,
      landingUrl: item.URL || null,
      sourceUrl: item.DOI ? `https://doi.org/${normalizeDoi(item.DOI)}` : null,
    };
  }

  async function getByDoi(doi) {
    const d = normalizeDoi(doi);
    if (!d) return null;
    const url = `${AppConfig.crossrefBase}/works/${encodeURIComponent(d)}?mailto=${encodeURIComponent(AppConfig.mailto)}`;
    const res = await fetchJSON(url);
    return res && res.message ? shapeItem(res.message) : null;
  }

  async function searchByTitle(title, rows = 5) {
    if (!title) return [];
    const url = `${AppConfig.crossrefBase}/works?query.bibliographic=${encodeURIComponent(title)}&rows=${rows}&mailto=${encodeURIComponent(AppConfig.mailto)}`;
    const res = await fetchJSON(url);
    const items = (res && res.message && res.message.items) || [];
    return items.map(shapeItem).filter(Boolean);
  }

  window.Crossref = { getByDoi, searchByTitle, shapeItem };
})();
