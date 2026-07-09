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
    metric: /(impact\s*factor|journal impact|^jif$|jif|2[\s-]?year|citescore|^sjr$|sjr|^if$|^if\b|metric)/i,
    journal: /(journal|full.?journal|source\s*title|publication|title|name)/i,
    issn: /issn/i,
    year: /year/i,
  };

  function detectColumns(headers) {
    const h = headers.map((x) => String(x == null ? '' : x).trim());
    let metric = -1, journal = -1, issn = -1, year = -1, eissn = -1;
    h.forEach((name, i) => {
      const low = name.toLowerCase();
      if (metric < 0 && RE.metric.test(low)) metric = i;
      if (journal < 0 && RE.journal.test(low)) journal = i;
      if (RE.issn.test(low)) { if (/e[\s-]?issn|online/.test(low)) eissn = i; else if (issn < 0) issn = i; }
      if (year < 0 && RE.year.test(low)) year = i;
    });
    // If several numeric-looking metric columns exist, prefer an explicit IF header.
    const ifIdx = h.findIndex((n) => /impact\s*factor|^jif$|journal impact/i.test(n));
    if (ifIdx >= 0) metric = ifIdx;
    return { metric, journal, issn, eissn, year, headers: h };
  }

  function toFloat(v) {
    if (v == null) return null;
    const n = parseFloat(String(v).replace(/[, ]/g, ''));
    return isFinite(n) ? n : null;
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

      const headers = rows[0];
      const cols = detectColumns(headers);
      this.columns = cols;
      for (let r = 1; r < rows.length; r++) {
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
        rec.impactFactorSource = 'Unknown — no match in uploaded metrics';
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
      throw new Error('Spreadsheet library (SheetJS) not loaded — check your internet connection.');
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
      const issn = s.issn_l || (s.issn && s.issn[0]) || '';
      rows.push([s.name || '', issn, Math.round(s.metric * 100) / 100]);
      // Also index every alternate ISSN by pushing extra rows sharing the metric.
      (s.issn || []).slice(1).forEach((x) => rows.push([s.name || '', x, Math.round(s.metric * 100) / 100]));
    }
    const idx = new ImpactIndex(rows, 'OpenAlex 2-yr mean citedness (proxy — NOT official Journal Impact Factor)');
    idx.isProxy = true;
    return idx;
  }

  window.Impact = { ImpactIndex, parseFile, fromWorkbookRows, fromOpenAlexSources, detectColumns };
})();
