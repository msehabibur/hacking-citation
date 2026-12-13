/*
 * contexts.js — enrich citation records with citation context from Semantic
 * Scholar: the actual sentence(s) where the citing paper references the cited
 * paper, the citation intent, and S2's "influential" flag. From these we
 * derive a "notability" label (Built upon vs. Mentioned) — no LLM, no data
 * leaving the machine beyond the S2 lookups themselves.
 */
(function () {
  const { normalizeDoi, normTitle, nowIso } = window.Util;

  /** Derive a notability label + reason from S2 signals. */
  function notability(rec) {
    const intents = rec.intents || [];
    if (rec.isInfluential) {
      return { label: 'Built upon', reason: 'Semantic Scholar flags this as an influential citation (the citing work relies on it significantly).' };
    }
    if (intents.includes('methodology') || intents.includes('result')) {
      return { label: 'Built upon', reason: `Citation intent = ${intents.join(', ')} (used in the citing work's methods/results).` };
    }
    if (intents.includes('background')) {
      return { label: 'Mentioned', reason: 'Citation intent = background (referenced for context, not built upon).' };
    }
    if ((rec.contexts || []).length) {
      return { label: 'Cited', reason: 'Citing sentence available; no strong build-upon signal from Semantic Scholar.' };
    }
    return { label: 'Unknown', reason: 'No citation context available from Semantic Scholar for this citing paper.' };
  }

  /**
   * Enrich an existing analysis's citations with S2 context, matching by DOI
   * (fallback: normalized title). Mutates citation records in place.
   * @param {object} project
   * @param {(phase,done,total,label)=>void} onProgress
   */
  async function enrich(project, onProgress = () => {}) {
    const a = project.analysis;
    if (!a || !a.citations) throw new Error('Run the analysis first.');
    const papers = (project.papers || []).filter((p) => window.Util.counted(p) && p.doi);

    // Index citations by cited paper for quick merge.
    const byCited = {};
    for (const c of a.citations) {
      (byCited[c.citedPaperId] = byCited[c.citedPaperId] || []).push(c);
    }

    let matched = 0, withContext = 0;
    const matchedIds = new Set();
    for (let i = 0; i < papers.length; i++) {
      const paper = papers[i];
      onProgress('paper', i, papers.length, paper.canonicalTitle || paper.title);
      let ctxList = [];
      try {
        ctxList = await window.SemanticScholar.getCitationContexts(
          paper.doi, (n) => onProgress('ctx', n, null, paper.title));
      } catch (e) { continue; }

      // Build lookup maps for this paper's citations.
      const targets = byCited[paper.id] || [];
      const byDoi = {}; const byTitle = {};
      for (const c of targets) {
        if (c.doi) byDoi[normalizeDoi(c.doi)] = c;
        const tKey = normTitle(c.citingTitle);
        if (tKey) byTitle[tKey] = c;
      }
      for (const ctx of ctxList) {
        const ctxTitle = normTitle(ctx.title);
        let rec = (ctx.doi && byDoi[normalizeDoi(ctx.doi)]) || (ctxTitle && byTitle[ctxTitle]);
        if (!rec) continue;
        // Avoid letting a duplicate empty S2 row overwrite already-populated contexts.
        const incomingCtx = ctx.contexts || [];
        if (incomingCtx.length || !(rec.contexts && rec.contexts.length)) {
          rec.contexts = incomingCtx;
        }
        const incomingIntents = ctx.intents || [];
        if (incomingIntents.length || !(rec.intents && rec.intents.length)) {
          rec.intents = incomingIntents;
        }
        rec.isInfluential = !!(rec.isInfluential || ctx.isInfluential);
        const n = notability(rec);
        rec.notability = n.label;
        rec.notabilityReason = n.reason;
        if (!matchedIds.has(rec.id)) {
          matchedIds.add(rec.id);
          matched++;
        }
      }
    }
    withContext = a.citations.filter((c) => c.contexts && c.contexts.length).length;

    // Any citation not touched gets an Unknown notability so the column is complete.
    for (const c of a.citations) {
      if (!c.notability) { const n = notability(c); c.notability = n.label; c.notabilityReason = n.reason; }
    }
    a.contextsFetchedAt = nowIso();
    a.contextStats = { matched, withContext, source: 'Semantic Scholar' };
    return a.contextStats;
  }

  /** Build a one-click institutional (EZproxy) URL for a citing paper. */
  function institutionalUrl(rec) {
    const prefix = window.Util.AppConfig.institutionalProxy;
    const target = rec.doi ? `https://doi.org/${rec.doi}` : (rec.sourceUrl || null);
    if (!target) return null;
    if (!prefix) return target; // no proxy configured → plain link
    // Common EZproxy forms accept the target after ?url= or ?qurl=, or appended.
    if (/[?&](q?url)=$/.test(prefix)) return prefix + encodeURIComponent(target);
    if (prefix.includes('=')) return prefix + encodeURIComponent(target);
    return prefix.replace(/\/$/, '') + '/login?url=' + encodeURIComponent(target);
  }

  window.Contexts = { enrich, notability, institutionalUrl };
})();
