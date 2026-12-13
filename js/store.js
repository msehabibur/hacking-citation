/*
 * store.js — in-memory project state with best-effort localStorage autosave
 * and explicit project JSON save/load (durable, storage-limit-free).
 */
(function () {
  const { uid, nowIso, AppConfig } = window.Util;
  const LS_KEY = 'icr_project_v1';

  function blankProject() {
    return {
      id: uid('proj'),
      meta: {
        createdAt: nowIso(),
        appVersion: AppConfig.version,
        scholarProfileUrl: '',
        scholarImportedAt: '',
        authorConfirmedName: '',
        authorNameVariants: [],
        affiliation: '',
      },
      papers: [],
      aliases: [],          // [{id, label, names:[]}]
      ignoredCoauthors: [], // OpenAlex ids / rep names removed from the pool
      impact: null,         // {source, uploadedAt, count} (index kept separately, not serialized)
      analysis: null,       // {citations, perPaper, summary, runAt, ...}
      manualLog: [],
    };
  }

  let project = blankProject();
  let impactIndex = null;   // ImpactIndex instance (not serialized into project)

  function get() { return project; }
  function set(p) { project = p; autosave(); }

  function getImpactIndex() { return impactIndex; }
  function setImpactIndex(idx, sourceLabel) {
    impactIndex = idx;
    project.impact = idx ? { source: idx.source, uploadedAt: nowIso(), count: idx.count } : null;
    autosave();
  }

  function log(action, detail) {
    project.manualLog.push({ at: nowIso(), action, detail: detail || '' });
    autosave();
  }

  function autosave() {
    try {
      // citingAuthorObjs can be large; keep them (needed for reclassify) but
      // guard against quota errors by falling back to a slim save.
      localStorage.setItem(LS_KEY, JSON.stringify(project));
    } catch (e) {
      try {
        const slim = JSON.parse(JSON.stringify(project));
        if (slim.analysis && slim.analysis.citations) {
          slim.analysis.citations.forEach((c) => { delete c.citingAuthorObjs; });
        }
        localStorage.setItem(LS_KEY, JSON.stringify(slim));
      } catch (_) { /* give up silently; JSON export remains available */ }
    }
  }

  function normalizeProject(p) {
    const base = blankProject();
    const out = Object.assign(base, p || {});
    out.meta = Object.assign(base.meta, (p && p.meta) || {});
    if (!Array.isArray(out.meta.authorNameVariants)) out.meta.authorNameVariants = [];
    if (!Array.isArray(out.papers)) out.papers = [];
    if (!Array.isArray(out.aliases)) out.aliases = [];
    if (!Array.isArray(out.ignoredCoauthors)) out.ignoredCoauthors = [];
    if (!Array.isArray(out.manualLog)) out.manualLog = [];
    return out;
  }

  function restore() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) { project = normalizeProject(JSON.parse(raw)); return true; }
    } catch (e) { /* ignore */ }
    return false;
  }

  function reset() { project = blankProject(); impactIndex = null; autosave(); }

  function saveToFile() {
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `citation-project_${(project.meta.authorConfirmedName || 'author').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.json`;
    document.body.appendChild(a); a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 400);
  }

  async function loadFromFile(file) {
    const text = await file.text();
    const p = JSON.parse(text);
    if (!p || !p.meta || !Array.isArray(p.papers)) throw new Error('Not a valid project file.');
    project = normalizeProject(p);
    impactIndex = null; // metrics index must be re-uploaded (not serialized)
    autosave();
    return project;
  }

  window.Store = {
    get, set, getImpactIndex, setImpactIndex, log, autosave, restore, reset,
    saveToFile, loadFromFile, blankProject,
  };
})();
