/*
 * impact.js — Journal Impact Factor ingestion & matching.
 *
 * Impact Factor is NEVER guessed. It is taken only from a user-uploaded table:
 *   - official Journal Citation Reports (JCR) export, or
 *   - a custom metrics table (journal name, ISSN, year, IF), or
 *   - a clearly-labelled proxy (CiteScore / SJR) if that is what the user
 *     uploads. The source label is carried on every matched record.
 * If no match is found, IF stays null and the bucket is "unknown".
 */
(function () {
  const { normTitle, normIssn } = window.Util;

  const RE = {
    metric: /(impact\s*factor|journal impact|\bjif\b|2[\s-]?year|citescore|\bsjr\b|^if$|^if\b|metric)/i,
    metricExclude: /(quartile|percentile|rank|without\s*self|5[\s-]?year|eigenfactor|immediacy)/i,
    journal: /(journal|full.?journal|source\s*title|publication|title|name)/i,
    issn: /issn/i,
    year: /year/i,
  };

  function detectColumns(headers) {
    const h = headers.map((x) => String(x == null ? '' : x).trim());
    let metric = -1, fallbackMetric = -1, journal = -1, issn = -1, year = -1, eissn = -1;
    h.forEach((name, i) => {
      const low = name.toLowerCase();
      if (RE.metric.test(low)) {
        if (!RE.metricExclude.test(low)) {
          if (metric < 0) metric = i;
        } else if (fallbackMetric < 0) {
          fallbackMetric = i;
        }
      }
      if (journal < 0 && RE.journal.test(low)) journal = i;
      if (RE.issn.test(low)) { if (/e[\s-]?issn|online/.test(low)) eissn = i; else if (issn < 0) issn = i; }
      if (year < 0 && RE.year.test(low)) year = i;
    });
    // Prefer an explicit plain JIF / Journal Impact Factor header over other metrics.
    const ifIdx = h.findIndex((n) => /(impact\s*factor|\bjif\b|journal impact)/i.test(n) && !RE.metricExclude.test(n));
    if (ifIdx >= 0) metric = ifIdx;
    else if (metric < 0) metric = fallbackMetric;
    return { metric, journal, issn, eissn, year, headers: h };
  }

  /** Locate the real header row, skipping JCR banner/filter rows at the top. */
  function findHeaderRow(rows) {
    const limit = Math.min(rows.length, 15);
    for (let i = 0; i < limit; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.filter((c) => String(c == null ? '' : c).trim()).length < 2) continue;
      const cols = detectColumns(row);
      if (cols.metric >= 0 && (cols.journal >= 0 || cols.issn >= 0 || cols.eissn >= 0)) {
        return { index: i, cols };
      }
    }
    return { index: 0, cols: detectColumns(rows[0] || []) };
  }

  function toFloat(v) {
    if (v == null) return null;
    const s = String(v).replace(/[, ]/g, '').trim();
    if (!s || /^</.test(s)) return null;
    const n = parseFloat(s);
    return isFinite(n) && n >= 0 ? n : null;
  }

  /**
   * Build an ImpactIndex from an uploaded file (CSV/XLSX ArrayBuffer or text).
   * @returns {ImpactIndex}
   */
  function fromWorkbookRows(rows, sourceLabel) {
    return new ImpactIndex(rows, sourceLabel);
  }

  class ImpactIndex {
    constructor(rows, sourceLabel) {
      this.byIssn = new Map();
      this.byName = new Map();
      this.source = sourceLabel || 'Uploaded journal metrics';
      this.count = 0;
      this.unmatchedSample = [];
      if (!rows || !rows.length) return;

      const { index: headerIdx, cols } = findHeaderRow(rows);
      this.columns = cols;
      this.headerRow = headerIdx;
      for (let r = headerIdx + 1; r < rows.length; r++) {
        const row = rows[r];
        if (!row || !row.length) continue;
        const name = cols.journal >= 0 ? row[cols.journal] : row[0];
        const metric = cols.metric >= 0 ? toFloat(row[cols.metric]) : null;
        const year = cols.year >= 0 ? row[cols.year] : null;
        if (metric == null && !name) continue;
        const entry = { impactFactor: metric, journal: name, year, source: this.source };

        const addIssn = (raw) => {
          const key = normIssn(raw);
          if (key && !this.byIssn.has(key)) this.byIssn.set(key, entry);
        };
        if (cols.issn >= 0) String(row[cols.issn] || '').split(/[;,/ ]+/).forEach(addIssn);
        if (cols.eissn >= 0) String(row[cols.eissn] || '').split(/[;,/ ]+/).forEach(addIssn);
        if (name) {
          const nk = normTitle(name);
          if (nk && !this.byName.has(nk)) this.byName.set(nk, entry);
        }
        if (metric != null) this.count++;
      }
    }

    /** Look up IF for a citation-like record with {issn_l, issn[], venue}. */
    lookup(rec) {
      const issns = [];
      if (rec.issn_l) issns.push(rec.issn_l);
      if (Array.isArray(rec.issn)) issns.push(...rec.issn);
      for (const s of issns) {
        const hit = this.byIssn.get(normIssn(s));
        if (hit && hit.impactFactor != null) return { if: hit.impactFactor, source: `${hit.source} (ISSN match)`, matched: 'issn' };
      }
      if (rec.venue) {
        const hit = this.byName.get(normTitle(rec.venue));
        if (hit && hit.impactFactor != null) return { if: hit.impactFactor, source: `${hit.source} (journal-name match)`, matched: 'name' };
      }
      return null;
    }

    /** Apply IF + bucket + source onto a citation record in place. */
    apply(rec) {
      const hit = this.lookup(rec);
      if (hit) {
        rec.impactFactor = hit.if;
        rec.impactFactorSource = hit.source;
      } else {
        rec.impactFactor = null;
        rec.impactFactorSource = this.isProxy
          ? 'Unknown, no match in OpenAlex metrics'
          : 'Unknown, no match in uploaded metrics';
      }
      rec.ifBucket = window.Independence.ifBucket(rec.impactFactor);
      return rec;
    }
  }

  /**
   * Parse an uploaded File into an array-of-arrays using SheetJS, then build
   * an ImpactIndex. Requires the global XLSX (loaded via CDN in index.html).
   */
  async function parseFile(file, sourceLabel) {
    if (typeof XLSX === 'undefined') {
      throw new Error('Spreadsheet library (SheetJS) not loaded. Check your internet connection.');
    }
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
    const label = sourceLabel || file.name || 'Uploaded journal metrics';
    return new ImpactIndex(rows, label);
  }

  /**
   * Build an ImpactIndex from OpenAlex source metrics (2-yr mean citedness).
   * Clearly labelled as a proxy, NOT the official Clarivate JIF.
   * @param {Array<{name,issn_l,issn,metric}>} sources
   */
  function fromOpenAlexSources(sources) {
    const rows = [['Journal', 'ISSN', 'Metric (OpenAlex 2yr mean citedness)']];
    for (const s of (sources || [])) {
      if (s.metric == null) continue;
      const allIssns = [...new Set([s.issn_l, ...(s.issn || [])].filter(Boolean))];
      rows.push([s.name || '', allIssns.join('; '), Math.round(s.metric * 100) / 100]);
    }
    const idx = new ImpactIndex(rows, 'OpenAlex 2-yr mean citedness (a proxy; this is not the official Journal Impact Factor)');
    idx.isProxy = true;
    return idx;
  }

  window.Impact = { ImpactIndex, parseFile, fromWorkbookRows, fromOpenAlexSources, detectColumns };
})();
