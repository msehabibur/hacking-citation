/*
 * store.js — in-memory project state, autosaved to IndexedDB, with explicit
 * project JSON save/load.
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
  function set(p) { project = p; citationsDirty = true; autosave(); }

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

  /* ---- persistence ----
   * The project is kept in IndexedDB, which has no 5 MB ceiling: a record with
   * tens of thousands of citations does not fit in localStorage. The citation
   * list is written separately and only when it changed. localStorage is the
   * fallback where IndexedDB is not available.
   */
  const DB_NAME = 'icr';
  const DB_STORE = 'kv';
  let dbPromise = null;
  let saveTimer = null;
  let citationsDirty = false;

  function db() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is not available')); return; }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }
  async function dbPut(key, value) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  async function dbGet(key) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const req = d.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /** The project without its citation list. */
  function light(p) {
    if (!p.analysis || !p.analysis.citations) return p;
    return { ...p, analysis: { ...p.analysis, citations: null, impactIndexUsed: null } };
  }

  /** Citation records as stored: the cited paper's author list is dropped (it is on the paper). */
  function packCitation(c) {
    const { citedPaperAuthors, ...rest } = c;
    return rest;
  }

  /** Give stored citation records their cited paper's author list back (one shared array per paper). */
  function rehydrate(p) {
    const cites = p.analysis && p.analysis.citations;
    if (!Array.isArray(cites)) return p;
    const names = new Map();
    for (const paper of (p.papers || [])) names.set(paper.id, (paper.authors || []).map((a) => a.name));
    for (const c of cites) {
      if (!Array.isArray(c.citedPaperAuthors)) c.citedPaperAuthors = names.get(c.citedPaperId) || [];
    }
    return p;
  }

  /** Call after the citation list changed (analysis, reclassify, contexts). */
  function markCitationsDirty() { citationsDirty = true; autosave(); }

  function autosave() {
    if (typeof indexedDB === 'undefined') { saveLocal(); return; }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 700);
  }

  async function flush() {
    clearTimeout(saveTimer); saveTimer = null;
    const writeCitations = citationsDirty;
    citationsDirty = false;
    try {
      await dbPut('project', light(project));
      if (writeCitations) {
        const cites = project.analysis && project.analysis.citations;
        await dbPut('citations', Array.isArray(cites) ? cites.map(packCitation) : null);
      }
      try { localStorage.removeItem(LS_KEY); } catch (_) { /* ignore */ }
    } catch (e) {
      if (writeCitations) citationsDirty = true;
      saveLocal();
    }
  }

  function saveLocal() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(project, (k, v) => (k === 'impactIndexUsed' ? undefined : v)));
    } catch (e) {
      try { localStorage.setItem(LS_KEY, JSON.stringify(light(project))); }
      catch (_) { /* give up silently; the project file export remains available */ }
    }
  }

  const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const strings = (list) => (Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x.trim());

  /** Author entries as objects with a name; their lists of institutions and countries as lists. */
  function cleanAuthors(list) {
    return (Array.isArray(list) ? list : [])
      .map((a) => (typeof a === 'string' ? { name: a } : a))
      .filter((a) => isObject(a) && typeof a.name === 'string' && a.name.trim())
      .map((a) => {
        for (const k of ['institutions', 'countries', 'institutionCountries']) if (a[k] != null && !Array.isArray(a[k])) delete a[k];
        return a;
      });
  }

  /** One paper of a saved project in the shape the app expects, or null when it is no paper. */
  function cleanPaper(p, ids) {
    if (!isObject(p)) return null;
    p.id = p.id == null || p.id === '' || ids.has(String(p.id)) ? uid('paper') : String(p.id);
    ids.add(p.id);
    p.title = p.title == null ? '' : String(p.title);
    p.include = p.include !== false;
    p.authors = cleanAuthors(p.authors);
    // A tentative match waits for the user's confirmation (see Util.ready).
    if (!p.authors.length || p.resolveStatus === 'ambiguous') p.authorsVerified = false;
    const year = parseInt(p.year, 10);
    p.year = year > 1000 && year < 3000 ? year : null;
    p.candidates = (Array.isArray(p.candidates) ? p.candidates : []).filter(isObject);
    p.versions = (Array.isArray(p.versions) ? p.versions : []).filter(isObject);
    if (p.topic !== undefined && !(isObject(p.topic) && typeof p.topic.topic === 'string')) p.topic = null;
    if (p.keywords !== undefined) p.keywords = strings(p.keywords);
    if (p.refs !== undefined) p.refs = strings(p.refs);
    if (typeof p.resolveStatus !== 'string') p.resolveStatus = 'pending';
    return p;
  }

  /** A saved project in the shape the app expects, whatever an older version or a hand-edited file holds. */
  function normalizeProject(p) {
    const base = blankProject();
    const out = Object.assign(base, isObject(p) ? p : {});
    out.meta = Object.assign(base.meta, (p && isObject(p.meta)) ? p.meta : {});
    out.meta.authorNameVariants = strings(out.meta.authorNameVariants);
    out.meta.authorConfirmedName = typeof out.meta.authorConfirmedName === 'string' ? out.meta.authorConfirmedName : '';
    const ids = new Set();
    out.papers = (Array.isArray(out.papers) ? out.papers : []).map((x) => cleanPaper(x, ids)).filter(Boolean);
    out.aliases = (Array.isArray(out.aliases) ? out.aliases : []).filter(isObject)
      .map((g) => ({ ...g, id: g.id ? String(g.id) : uid('alias'), names: strings(g.names) }));
    out.ignoredCoauthors = strings(out.ignoredCoauthors);
    out.manualLog = (Array.isArray(out.manualLog) ? out.manualLog : []).filter(isObject);
    if (!isObject(out.analysis)) out.analysis = null;
    if (!isObject(out.impact)) out.impact = null;
    return out;
  }

  /** A saved analysis needs its citation list; records that are no objects are left out. */
  function cleanAnalysis(p) {
    const a = p.analysis;
    if (!a) return p;
    if (!Array.isArray(a.citations)) { p.analysis = null; return p; }
    a.citations = a.citations.filter((c) => isObject(c) && c.citedPaperId != null);
    for (const c of a.citations) {
      c.citingAuthors = strings(c.citingAuthors);
      c.citingAuthorObjs = cleanAuthors(c.citingAuthorObjs);
      for (const k of ['sharedAuthors', 'sharedBeyond', 'contexts', 'intents', 'issn', 'citingAuthorsRest']) if (c[k] != null && !Array.isArray(c[k])) delete c[k];
    }
    if (!isObject(a.stopped)) delete a.stopped;
    for (const k of ['fetchFailed', 'incomplete', 'donePaperIds', 'skipped', 'perPaper']) if (a[k] != null && !Array.isArray(a[k])) delete a[k];
    // Without its summary the analysis is counted again from the records (see App.init).
    if (!isObject(a.summary) || !Array.isArray(a.summary.perPaper)) a.summary = null;
    return p;
  }

  /** Load the last session: IndexedDB first, then the older localStorage copy. */
  async function restore() {
    try {
      const saved = await dbGet('project');
      if (saved) {
        project = normalizeProject(saved);
        if (project.analysis) {
          const cites = await dbGet('citations');
          if (Array.isArray(cites)) project.analysis.citations = cites;
          else project.analysis = null;
        }
        rehydrate(cleanAnalysis(project));
        return true;
      }
    } catch (e) { /* fall through to localStorage */ }
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) {
        project = normalizeProject(JSON.parse(raw));
        rehydrate(cleanAnalysis(project));
        citationsDirty = true;
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function reset() { project = blankProject(); impactIndex = null; citationsDirty = true; autosave(); }

  /** The project file as text parts. A long citation list is written record by
   *  record, so no single string has to hold all of it. */
  function fileParts(p) {
    const cites = p.analysis && p.analysis.citations;
    if (!Array.isArray(cites)) return [JSON.stringify(light(p), null, 2)];
    const MARK = '"@@citations@@"';
    const head = JSON.stringify({ ...p, analysis: { ...p.analysis, citations: '@@citations@@', impactIndexUsed: null } },
      null, cites.length > 2000 ? 0 : 2);
    const cut = head.indexOf(MARK);
    const parts = [head.slice(0, cut), '['];
    cites.forEach((c, i) => parts.push((i ? ',\n' : '\n') + JSON.stringify(packCitation(c))));
    parts.push('\n]', head.slice(cut + MARK.length));
    return parts;
  }

  function saveToFile() {
    const blob = new Blob(fileParts(project), { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `citation-project_${(project.meta.authorConfirmedName || 'author').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.json`;
    document.body.appendChild(a); a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 400);
  }

  async function loadFromFile(file) {
    const text = await file.text();
    let p;
    try { p = JSON.parse(text); } catch (e) { throw new Error('This file is not a project file: it is no valid JSON.'); }
    if (!isObject(p) || !isObject(p.meta) || !Array.isArray(p.papers)) {
      throw new Error('This is not a project file of this tool. Choose a file saved with “Save project”.');
    }
    project = rehydrate(cleanAnalysis(normalizeProject(p)));
    impactIndex = null; // metrics index must be re-uploaded (not serialized)
    citationsDirty = true;
    autosave();
    return project;
  }

  /** Replace the project with a parsed project object (the sample report). Nothing is fetched. */
  function loadProject(p) {
    project = rehydrate(cleanAnalysis(normalizeProject(p)));
    impactIndex = null;
    citationsDirty = true;
    autosave();
    return project;
  }

  window.Store = {
    get, set, getImpactIndex, setImpactIndex, log, autosave, markCitationsDirty, flush, restore, reset,
    saveToFile, loadFromFile, loadProject, blankProject, fileParts, rehydrate,
  };
})();
