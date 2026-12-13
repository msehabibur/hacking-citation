/*
 * ui.js — pure rendering helpers. Reads Store.get(); emits markup with
 * data-action / data-id hooks that app.js wires up via event delegation.
 */
(function () {
  const { escapeHtml, cleanText, fmtInt } = window.Util;
  const esc = (s) => escapeHtml(cleanText(s == null ? '' : s));  // clean metadata + escape for HTML
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  let toastTimer = null;
  function toast(msg, ms = 2600) {
    const el = $('#toast');
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  function setStep(n) {
    $$('.panel').forEach((p) => { p.hidden = String(p.dataset.panel) !== String(n); });
    $$('.step').forEach((b) => b.classList.toggle('active', String(b.dataset.step) === String(n)));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function markStepDone(n, done = true) {
    const b = $(`.step[data-step="${n}"]`);
    if (b) b.classList.toggle('done', done);
  }

  /** "101 to 200 of 48,213 citations" with Previous / Next buttons (data-page). */
  function pagerHtml(total, page, size, what) {
    const pages = Math.max(1, Math.ceil(total / size));
    const from = total ? page * size + 1 : 0;
    const to = Math.min(total, (page + 1) * size);
    return `<div class="pager"><span class="muted">${fmtInt(from)} to ${fmtInt(to)} of ${fmtInt(total)} ${what}</span>
      <span class="spacer"></span>
      <button class="btn ghost" data-page="${page - 1}" ${page <= 0 ? 'disabled' : ''}>Previous</button>
      <span class="muted">Page ${fmtInt(page + 1)} of ${fmtInt(pages)}</span>
      <button class="btn ghost" data-page="${page + 1}" ${page >= pages - 1 ? 'disabled' : ''}>Next</button></div>`;
  }
  const clampPage = (page, total, size) => Math.max(0, Math.min(page || 0, Math.max(0, Math.ceil(total / size) - 1)));

  function status(id, msg, cls = '') {
    const el = $(id);
    if (el) { el.className = 'status ' + cls; el.textContent = msg; }
  }

  /* ---- Step 2: author identity ---- */
  function renderVariants() {
    const p = window.Store.get();
    const el = $('#variantList');
    el.innerHTML = (p.meta.authorNameVariants || []).map((v, i) =>
      `<span class="chip">${escapeHtml(v)} <button data-action="del-variant" data-i="${i}" title="Remove">✕</button></span>`
    ).join('') || '<span class="muted">No variants yet.</span>';
    $('#authorName').value = p.meta.authorConfirmedName || '';
  }

  function renderAuthorMatches(list) {
    const el = $('#authorMatches');
    if (!list || !list.length) { el.innerHTML = '<p class="muted">No matches.</p>'; return; }
    el.innerHTML = list.map((a) => `
      <div class="match">
        <div>
          <strong>${escapeHtml(a.name)}</strong>
          <div class="muted">${escapeHtml(a.topInstitution || '')} · ${a.worksCount || 0} works · ${a.citedByCount || 0} citations
          ${a.orcid ? '· ORCID ' + escapeHtml(a.orcid.replace('https://orcid.org/', '')) : ''}</div>
          ${a.altNames && a.altNames.length ? `<div class="muted">aka: ${escapeHtml(a.altNames.slice(0, 6).join(', '))}</div>` : ''}
        </div>
        <button class="btn ghost" data-action="use-author-variants" data-id="${escapeHtml(a.openalexId)}">Add these name forms</button>
      </div>`).join('');
  }

  /* ---- Step 3: papers ---- */
  function paperStatusBadge(p) {
    const map = { resolved: 'resolved', ambiguous: 'ambiguous', unresolved: 'unresolved',
      error: 'error', pending: 'pending', manual: 'manual' };
    const cls = map[p.resolveStatus] || 'pending';
    const label = p.manual && p.resolveStatus === 'resolved' ? 'manual · resolved' : p.resolveStatus;
    return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
  }

  const PAPERS_PER_PAGE = 50;
  const paperView = { page: 0, q: '', only: 'all' };

  /** The other OpenAlex records of a paper whose citations are read with it. */
  function versionsLine(pp) {
    const v = pp.versions || [];
    if (!v.length) return '';
    const items = v.map((x) => `${escapeHtml(String(x.type || 'record').replace(/-/g, ' '))}${x.venue ? ', ' + esc(x.venue) : ''}` +
      `${x.citedByCount != null ? ', cited by ' + fmtInt(x.citedByCount) : ''}`);
    return `<div class="pversions muted">Also read: ${fmtInt(v.length)} other OpenAlex record(s) of this paper (${items.join('; ')}).</div>`;
  }

  /** A second profile entry of a paper that is already in the list. */
  function duplicateLine(pp, byId) {
    const main = pp.duplicateOf && byId.get(pp.duplicateOf);
    if (!main) return '';
    return `<div class="pversions muted">Same paper as “${esc(main.canonicalTitle || main.title)}” on this profile. Its citing papers are counted once, with that entry. If this is another paper, click Set DOI.</div>`;
  }

  function paperCard(pp, byId) {
    const authorList = (pp.authors || []).map((a) => a.name);
    const authors = authorList.length > 40
      ? `${authorList.slice(0, 40).join(', ')} and ${fmtInt(authorList.length - 40)} more`
      : authorList.join(', ');
    const cand = (pp.resolveStatus === 'ambiguous' || pp.resolveStatus === 'unresolved') && pp.candidates && pp.candidates.length
      ? `<div class="candidates">
           <div class="muted">${pp.resolveStatus === 'ambiguous'
             ? 'This match is tentative, and the paper is left out of the analysis until you confirm it. Click Use on the right paper:'
             : 'Pick the correct match:'}</div>
           ${pp.candidates.map((c, ci) => `
             <div class="candidate">
               <span>${esc(c.title)} <span class="muted">(${c.year || 'no year'}, ${esc(c.venue || 'no venue')}; match ${Math.round((c.score || 0) * 100)}%)</span></span>
               <button class="btn ghost" data-action="choose-cand" data-id="${pp.id}" data-ci="${ci}">Use</button>
             </div>`).join('')}
         </div>` : '';
    return `
      <div class="paper ${pp.include ? '' : 'excluded'}" data-id="${pp.id}">
        <label class="phead">
          <input type="checkbox" data-action="toggle-include" data-id="${pp.id}" ${pp.include ? 'checked' : ''}/>
          <span class="pbody">
            <span class="ptitle-row">
              <span class="ptitle">${esc(pp.canonicalTitle || pp.title)}</span>
              ${paperStatusBadge(pp)}
            </span>
            <span class="pmeta">${pp.year || 'no year'} · ${esc(pp.venue || 'no venue')}
              ${pp.doi ? `· <a href="https://doi.org/${escapeHtml(pp.doi)}" target="_blank" rel="noopener">${escapeHtml(pp.doi)}</a>` : ''}
              ${pp.scholarCitedBy != null ? `· cited by ${fmtInt(pp.scholarCitedBy)}` : ''}
            </span>
            <span class="pauthors">${authors ? `<strong>${pp.resolveStatus === 'ambiguous' ? 'Authors of the tentative match' : 'Verified authors'} (${escapeHtml(pp.authorsSource || 'source unknown')}):</strong> ${esc(authors)}`
              : `<em class="muted">${pp.resolveError ? esc(pp.resolveError)
                : pp.searchSkipped ? 'No match in Crossref or in the author’s OpenAlex works. Click Find to search OpenAlex by title, or enter the DOI.'
                : 'No verified author list yet. Click “Resolve all author lists”.'}</em>`}</span>
          </span>
        </label>
        ${pp.duplicateOf ? duplicateLine(pp, byId) : versionsLine(pp)}
        <div class="pactions">
          ${pp.searchSkipped && !pp.authorsVerified ? `<button class="btn ghost" data-action="find-paper" data-id="${pp.id}" title="Search OpenAlex by title (10 calls)">Find</button>` : ''}
          <button class="btn ghost" data-action="set-doi" data-id="${pp.id}" title="Set DOI and re-resolve">Set DOI</button>
          <button class="btn ghost" data-action="edit-authors" data-id="${pp.id}" title="Edit author list">Edit authors</button>
          <button class="btn ghost danger" data-action="remove-paper" data-id="${pp.id}">Remove</button>
        </div>
        ${cand}
      </div>`;
  }

  /** Step 3 list: 50 papers a page, with a text filter and a "needs review" filter. */
  function renderPapers(view) {
    if (view) Object.assign(paperView, view);
    const p = window.Store.get();
    const el = $('#paperList');
    const tools = $('#paperTools');
    if (!p.papers.length) {
      el.innerHTML = '<p class="muted">No papers imported yet.</p>';
      if (tools) tools.hidden = true;
      return;
    }
    if (tools) tools.hidden = p.papers.length <= 12;
    // Several profile entries of one paper are found here, after every change of the list.
    const twice = window.Resolver.linkDuplicates(p.papers);
    const byId = new Map(p.papers.map((x) => [x.id, x]));
    const q = paperView.q.trim().toLowerCase();
    const review = (x) => x.resolveStatus !== 'resolved';
    const list = p.papers.filter((x) => (paperView.only !== 'review' || review(x))
      && (!q || `${x.canonicalTitle || ''} ${x.title || ''} ${x.venue || ''} ${x.year || ''} ${x.doi || ''}`.toLowerCase().includes(q)));
    paperView.page = clampPage(paperView.page, list.length, PAPERS_PER_PAGE);
    const shown = list.slice(paperView.page * PAPERS_PER_PAGE, (paperView.page + 1) * PAPERS_PER_PAGE);
    const nReview = p.papers.filter(review).length;
    const count = $('#paperCount');
    if (count) {
      count.textContent = `${fmtInt(p.papers.length)} papers, ${fmtInt(p.papers.length - nReview)} resolved` +
        (nReview ? `, ${fmtInt(nReview)} to review` : '') + (twice ? `, ${fmtInt(twice)} second entries of a paper` : '');
    }
    el.innerHTML = (shown.map((x) => paperCard(x, byId)).join('') || '<p class="muted">No papers match.</p>') +
      (list.length > PAPERS_PER_PAGE ? pagerHtml(list.length, paperView.page, PAPERS_PER_PAGE, 'papers') : '');
  }

  /* ---- Step 4: coauthors & aliases ---- */
  function pooledCoauthors() {
    const p = window.Store.get();
    // One entry per person, identified by OpenAlex author id, ORCID, then name.
    const clusters = window.Profile.coauthors(p).map((c) => ({
      rep: c.name,
      variants: c.variants,
      openalexId: c.openalexId ? `https://openalex.org/${c.openalexId}` : null,
      affiliation: c.affiliation,
      count: c.papers,
    }));
    // Drop coauthors the user chose to ignore.
    const ignored = new Set(p.ignoredCoauthors || []);
    const visible = clusters.filter((c) => !ignored.has(c.openalexId || c.rep));
    // Identified (has affiliation) first, then by how many papers they co-wrote.
    return visible.sort((a, b) => (b.affiliation ? 1 : 0) - (a.affiliation ? 1 : 0) || b.count - a.count);
  }

  /* ---- Step 4: research profile (areas, coauthor network, top coauthors) ---- */
  const COAUTHOR_ROWS = 25;
  const GRAPH_W = 640, GRAPH_H = 440;
  const COUNTRY_COLORS = ['#0891B2', '#15803D', '#7C3AED', '#D97706', '#475569'];
  const profileView = { q: '', page: 0, metric: 'count', paperMode: 'cocited', paperNode: null };
  const MAP_W = 760, MAP_H = 470;
  const METRICS = [['count', 'Papers'], ['citations', 'Citations'], ['independent', 'Independent citations'], ['perPaper', 'Citations per paper']];
  const PAPER_MODES = [['cocited', 'Cited together'], ['direct', 'Cite each other'], ['coupled', 'Shared references']];
  const FIELD_COLORS = ['#0891B2', '#15803D', '#7C3AED', '#D97706', '#DB2777'];
  const plural = (n, word) => `${fmtInt(n)} ${word}${n === 1 ? '' : 's'}`;
  // Names in the graphs are measured in the font they are drawn in, so the
  // space kept for them is the space they take.
  const GRAPH_FONT = '"Arial Narrow", "Archivo Narrow", Arial, sans-serif';
  let measureCtx = null;
  const textWidth = (s, bold = false) => {
    try {
      measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
      measureCtx.font = `${bold ? '700 ' : ''}15px ${GRAPH_FONT}`;
      return Math.ceil(measureCtx.measureText(String(s)).width) + 2;
    } catch (e) { return String(s).length * 8; }
  };
  const LABEL_H = 18, LABEL_BASE = 14;   // a 15px name: box height and baseline below the top of the box
  /**
   * The circles and names of a graph with nothing on top of anything: circles are
   * moved apart, then every name gets a free place or is left out.
   * @returns {{pos, boxes}} boxes[i] is null for a node with no name
   */
  function settle(pos, radius, names, width, height, links, order, bold = () => false) {
    window.Profile.separateCircles(pos, radius, width, height);
    const nodes = pos.map((p, i) => ({ x: p.x, y: p.y, r: radius[i] }));
    // A name is a string, or a list of lines.
    const labels = names.map((t, i) => {
      const rows = Array.isArray(t) ? t : (t ? [t] : []);
      return rows.length ? { w: Math.max(...rows.map((r) => textWidth(r, bold(i)))), h: LABEL_H * rows.length } : null;
    });
    const lines = links.map((l) => ({ a: pos[l.source], b: pos[l.target] }));
    const boxes = window.Profile.placeLabels(nodes, labels, width, height, lines, order);
    nodes.forEach((q, i) => { pos[i].x = q.x; pos[i].y = q.y; });   // a node may have moved to make room for its name
    return { pos, boxes };
  }
  const labelSvg = (box, text, attrs = '') => {
    const rows = Array.isArray(text) ? text : [text];
    const x = box.x0.toFixed(1);
    return `<text${attrs} x="${x}" y="${(box.y0 + LABEL_BASE).toFixed(1)}" text-anchor="start">` +
      rows.map((r, k) => (k ? `<tspan x="${x}" dy="${LABEL_H}">${escapeHtml(r)}</tspan>` : escapeHtml(r))).join('') + '</text>';
  };
  /** A long name in two lines, split at the space nearest the middle. */
  function twoLines(s, maxWidth) {
    if (textWidth(s) <= maxWidth || !s.includes(' ')) return [s];
    let best = null;
    for (let k = s.indexOf(' '); k > 0; k = s.indexOf(' ', k + 1)) {
      const rows = [s.slice(0, k), s.slice(k + 1)];
      const w = Math.max(...rows.map((r) => textWidth(r)));
      if (!best || w < best.w) best = { rows, w };
    }
    return best.rows;
  }
  const short = (s, n) => { const t = cleanText(String(s || '')); return t.length > n ? t.slice(0, n - 1).trimEnd() + '\u2026' : t; };

  /** A row of pill buttons; the chosen one is marked, one without data is disabled. */
  function pillsHtml(items, chosen, attr, off = {}) {
    return items.map(([key, label]) => `<button class="pill${key === chosen ? ' on' : ''}" data-${attr}="${key}"` +
      `${off[key] ? ` disabled title="${escapeHtml(off[key])}"` : ''}>${escapeHtml(label)}</button>`).join('');
  }

  /** A colour between pale and dark cyan for a value between 0 and 1. */
  function shade(t) {
    const a = [213, 240, 246], b = [11, 95, 116];
    const x = Math.max(0, Math.min(1, t));
    return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * x)).join(',')})`;
  }

  const saveButton = (target, name) => `<button class="btn ghost save-image" data-save="${target}" data-name="${name}">Save image</button>`;

  /** The keyword map: circle size is the number of papers, circle shade the citations. */
  function keywordMapSvg(kw) {
    const g = window.Profile.keywordGraph(kw);
    if (!g.nodes.length) return '';
    const maxCount = Math.max(1, ...g.nodes.map((n) => n.count));
    const maxCites = Math.max(1, ...g.nodes.map((n) => n.citations));
    const radius = g.nodes.map((n) => 7 + 19 * Math.sqrt(n.count / maxCount));
    const text = g.nodes.map((n) => twoLines(short(n.name, 40), 120));
    const pos = window.Profile.layoutFree(g.nodes.length, g.links, MAP_W, MAP_H, radius, text.map((t) => Math.max(...t.map((r) => textWidth(r)))));
    const { boxes } = settle(pos, radius, text, MAP_W, MAP_H, g.links, g.nodes.map((_, i) => i));
    // A keyword whose name found no free place is left off the map; it stays in the list beside it.
    const shown = boxes.map(Boolean);
    const maxW = Math.max(1, ...g.links.map((l) => l.weight));
    const lines = g.links.filter((l) => shown[l.source] && shown[l.target]).map((l) => {
      const a = pos[l.source], b = pos[l.target];
      return `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#8fa3b8" ` +
        `stroke-width="${(0.8 + 3.2 * l.weight / maxW).toFixed(1)}" stroke-opacity="0.5"><title>${escapeHtml(g.nodes[l.source].name)} and ${escapeHtml(g.nodes[l.target].name)}: ${plural(l.weight, 'paper')} with both</title></line>`;
    }).join('');
    const names = [];
    const dots = g.nodes.map((n, i) => {
      if (!shown[i]) return '';
      const { x, y } = pos[i];
      const tip = `${n.name}: ${plural(n.count, 'paper')}, ${plural(n.citations, 'citation')}` +
        (kw.source === 'analysis' ? `, ${fmtInt(n.independent)} independent` : '');
      names.push(labelSvg(boxes[i], text[i]));
      return `<g><title>${escapeHtml(tip)}</title><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${radius[i].toFixed(1)}" ` +
        `fill="${shade(Math.sqrt(n.citations / maxCites))}" stroke="#fff" stroke-width="1.5"/></g>`;
    }).join('');
    const ramp = [0.05, 0.3, 0.55, 0.8, 1].map((t) => `<i style="background:${shade(t)}"></i>`).join('');
    return `<svg class="graph" viewBox="0 0 ${MAP_W} ${MAP_H}" role="img" aria-label="Keyword map">${lines}${dots}${names.join('')}</svg>
      <div class="graph-legend"><span class="ramp">fewer citations ${ramp} more</span>${saveButton('keywordGraph', 'research-keywords')}</div>
      <p class="muted small">The ${fmtInt(shown.filter(Boolean).length)} keywords with the most papers or citations. A larger circle means more papers,
      a darker circle means more citations, and a line joins two keywords that are on the same papers.</p>`;
  }

  function metricRows(rows, metric) {
    return rows.map((r) => ({ name: r.name, count: r[metric] || 0 })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  /** Research keywords: the map and the ranked bars. */
  function renderKeywords(prof, metric) {
    const kw = prof.keywords;
    const el = $('#keywordGraph'), bars = $('#keywordBars'), note = $('#keywordNote');
    if (!el || !bars) return;
    const papers = kw.tagged + kw.untagged + kw.pending;
    if (!kw.rows.length) {
      el.innerHTML = `<p class="muted">${kw.pending ? `Reading the keywords of ${plural(kw.pending, 'paper')} from OpenAlex.`
        : (papers ? 'OpenAlex has no keywords for these papers.' : 'The keywords appear once the papers are matched in OpenAlex.')}</p>`;
      bars.innerHTML = ''; if (note) note.textContent = '';
      return;
    }
    el.innerHTML = keywordMapSvg(kw);
    const label = (METRICS.find((m) => m[0] === metric) || METRICS[0])[1];
    bars.innerHTML = `<div class="muted small">Keywords by ${escapeHtml(label.toLowerCase())}</div>${barsHtml(metricRows(kw.rows, metric), 14)}`;
    if (note) {
      note.textContent = `${fmtInt(kw.tagged)} of ${fmtInt(papers)} papers have keywords in OpenAlex` +
        (kw.pending ? `, and ${fmtInt(kw.pending)} are still being read` : '') + '. ' +
        (kw.source === 'analysis' ? 'The citations are the citing papers found by the analysis.'
          : 'The citations are the counts of the imported profile. After the analysis in step 6 they are the citing papers it found, with the independent ones.') +
        ' A paper with several keywords counts for each of them.';
    }
  }

  const linkText = (l, mode) => (mode === 'cocited' ? `cited together by ${plural(l.weight, 'paper')}`
    : (mode === 'coupled' ? `${plural(l.weight, 'shared reference')}` : 'cites'));

  /** How the papers connect: the graph and the list of links next to it. */
  function renderPaperGraph() {
    const el = $('#paperGraph'), side = $('#paperLinks'), modesEl = $('#paperModes');
    if (!el || !side) return;
    const p = window.Store.get();
    const g = window.Profile.paperGraph(p, profileView.paperMode);
    const pending = window.Profile.missingExtras(p).length;
    if (modesEl) {
      modesEl.innerHTML = pillsHtml(PAPER_MODES, g.mode, 'paper-mode', {
        cocited: g.modes.cocited ? '' : 'Run the analysis in step 6 first',
        direct: g.modes.direct ? '' : 'No reference lists yet',
        coupled: g.modes.coupled ? '' : 'No reference lists yet',
      });
    }
    if (!g.mode || !g.nodes.length) {
      el.innerHTML = `<p class="muted">${pending ? `Reading the reference lists of ${plural(pending, 'paper')} from OpenAlex.`
        : 'The links appear once the papers are matched in OpenAlex.'}</p>`;
      side.innerHTML = '';
      return;
    }
    const maxCites = Math.max(1, ...g.nodes.map((n) => n.citations));
    const radius = g.nodes.map((n) => 6 + 16 * Math.sqrt(n.citations / maxCites));
    const text = g.nodes.map((n, i) => (i < 8 ? short(n.title, 26) : ''));
    const pos = window.Profile.layoutFree(g.nodes.length, g.links, MAP_W, MAP_H, radius, text.map((t) => (t ? textWidth(t) : 0)));
    const { boxes } = settle(pos, radius, text, MAP_W, MAP_H, g.links, g.nodes.map((_, i) => i));
    const fieldCount = new Map();
    for (const n of g.nodes) if (n.field) fieldCount.set(n.field, (fieldCount.get(n.field) || 0) + 1);
    const fields = [...fieldCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, FIELD_COLORS.length).map((x) => x[0]);
    const colorOf = (n) => FIELD_COLORS[fields.indexOf(n.field)] || '#94a3b8';
    const maxW = Math.max(1, ...g.links.map((l) => l.weight));
    const lines = g.links.map((l) => {
      const a = pos[l.source], b = pos[l.target];
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
      // An arrow stops at the rim of the circle it points to.
      const end = l.directed ? { x: b.x - (dx / d) * (radius[l.target] + 5), y: b.y - (dy / d) * (radius[l.target] + 5) } : b;
      return `<line data-a="${l.source}" data-b="${l.target}" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${end.x.toFixed(1)}" y2="${end.y.toFixed(1)}" stroke="#8fa3b8" ` +
        `stroke-width="${l.directed ? 1.3 : (0.8 + 3.2 * l.weight / maxW).toFixed(1)}" stroke-opacity="0.55"${l.directed ? ' marker-end="url(#arrow)"' : ''}/>`;
    }).join('');
    const names = [];
    const dots = g.nodes.map((n, i) => {
      const { x, y } = pos[i];
      const tip = `${n.title}${n.year ? ' (' + n.year + ')' : ''}: ${plural(n.citations, 'citation')}` +
        (n.independent != null ? `, ${fmtInt(n.independent)} independent` : '');
      if (boxes[i]) names.push(labelSvg(boxes[i], text[i], ` data-label="${i}"`));
      return `<g class="node${profileView.paperNode === n.id ? ' picked' : ''}" data-node="${i}" data-id="${escapeHtml(n.id)}" tabindex="0"><title>${escapeHtml(cleanText(tip))}</title>` +
        `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${radius[i].toFixed(1)}" fill="${colorOf(n)}" stroke="#fff" stroke-width="1.5"/></g>`;
    }).join('');
    const legend = fields.map((f, i) => `<span><i style="background:${FIELD_COLORS[i]}"></i>${escapeHtml(f)}</span>`);
    if (g.nodes.some((n) => !fields.includes(n.field))) legend.push('<span><i style="background:#94a3b8"></i>Other or no area</span>');
    const what = { cocited: 'a line joins two papers that the same citing papers cite, and a thicker line means more of them',
      direct: 'an arrow runs from a paper to the paper of this profile that it cites',
      coupled: 'a line joins two papers with shared references, and a thicker line means more of them' }[g.mode];
    el.innerHTML = `<svg class="graph paper-graph" viewBox="0 0 ${MAP_W} ${MAP_H}" role="img" aria-label="Paper graph">
      <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#8fa3b8"/></marker></defs>
      ${lines}${dots}${names.join('')}</svg>
      <div class="graph-legend">${legend.join('')}${saveButton('paperGraph', 'paper-links')}</div>
      <p class="muted small">${g.total > g.nodes.length ? `The ${fmtInt(g.nodes.length)} most cited of ${fmtInt(g.total)} papers.` : `All ${fmtInt(g.nodes.length)} papers.`}
      A larger circle means more citations, and ${what}. Click a paper to list its links.</p>`;

    // The list next to the graph: the strongest links, or the links of the paper that was clicked.
    const picked = g.nodes.findIndex((n) => n.id === profileView.paperNode);
    const title = (i) => `${esc(short(g.nodes[i].title, 70))}${g.nodes[i].year ? ` <span class="muted">(${g.nodes[i].year})</span>` : ''}`;
    const order = g.links.slice().sort((a, b) => b.weight - a.weight || b.strength - a.strength);
    if (picked < 0) {
      side.innerHTML = `<div class="muted small">${g.links.length ? 'Strongest links' : 'No links of this kind between these papers.'}</div>
        <ol class="link-list">${order.slice(0, 5).map((l) => `<li>${title(l.source)}<div class="muted small">${g.mode === 'direct' ? 'cites' : 'and'}</div>${title(l.target)}
          ${g.mode === 'direct' ? '' : `<div class="muted small">${linkText(l, g.mode)}</div>`}</li>`).join('')}</ol>`;
    } else {
      const n = g.nodes[picked];
      const mine = order.filter((l) => l.source === picked || l.target === picked);
      side.innerHTML = `<div><strong>${esc(n.title)}</strong>${n.year ? ` <span class="muted">(${n.year})</span>` : ''}</div>
        <div class="muted small">${plural(n.citations, 'citation')}${n.independent != null ? `, ${fmtInt(n.independent)} independent` : ''}${n.field ? ', ' + escapeHtml(n.field) : ''}</div>
        ${mine.length ? `<ol class="link-list">${mine.slice(0, 12).map((l) => {
          const other = l.source === picked ? l.target : l.source;
          const text = g.mode === 'direct' ? (l.source === picked ? 'cites this paper of the profile' : 'is cited by this paper of the profile') : linkText(l, g.mode);
          return `<li>${title(other)}<div class="muted small">${text}</div></li>`;
        }).join('')}</ol>` : '<p class="muted small">No links of this kind for this paper.</p>'}
        <button class="btn ghost" data-paper-node="">Show the strongest links</button>`;
    }
  }

  function regionName(code) {
    try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || code; } catch (e) { return code; }
  }

  function barsHtml(rows, max, color) {
    const top = Math.max(1, ...rows.map((r) => r.count));
    return `<div class="minibars">${rows.slice(0, max).map((r) => `
      <div class="minibar"><span title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
        <span class="track"><span class="fillb" style="width:${Math.round(100 * r.count / top)}%;${color ? 'background:' + color : ''}"></span></span>
        <span>${fmtInt(r.count)}</span></div>`).join('')}</div>`;
  }

  function graphSvg(prof) {
    const g = prof.graph;
    if (g.nodes.length < 2) return '<p class="muted">The network appears once the papers have author lists.</p>';
    const maxPapers = Math.max(1, ...g.nodes.slice(1).map((n) => n.papers));
    const radiusOf = (n) => (n.owner ? 15 : 5 + 9 * Math.sqrt(n.papers / maxPapers));
    const pos = window.Profile.layout(g, GRAPH_W, GRAPH_H);
    const text = g.nodes.map((n, i) => (i < 9 ? n.name : ''));
    const { boxes } = settle(pos, g.nodes.map((n) => radiusOf(n)), text, GRAPH_W, GRAPH_H, g.links, g.nodes.map((_, i) => i), (i) => !!g.nodes[i].owner);
    const topCountries = prof.countries.slice(0, COUNTRY_COLORS.length).map((c) => c.name);
    const colorOf = (n) => (n.owner ? '#DB2777' : COUNTRY_COLORS[topCountries.indexOf(n.country)] || '#94a3b8');
    const radius = radiusOf;
    const lines = g.links.map((l) => {
      const a = pos[l.source], b = pos[l.target];
      return `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" ` +
        `stroke="${l.owner ? '#dfe5ec' : '#8fa3b8'}" stroke-width="${l.owner ? 1 : Math.min(4, 0.8 + 0.6 * l.weight).toFixed(1)}" ` +
        `stroke-opacity="${l.owner ? 0.9 : 0.55}"/>`;
    }).join('');
    const names = [];   // drawn after every circle, so no circle covers a name
    const dots = g.nodes.map((n, i) => {
      const { x, y } = pos[i];
      const r = radius(n);
      const tip = n.owner ? `${n.name}, ${fmtInt(n.papers)} papers`
        : `${n.name}, ${plural(n.papers, 'shared paper')}${n.affiliation ? ', ' + n.affiliation : ''}`;
      if (boxes[i]) names.push(labelSvg(boxes[i], text[i], n.owner ? ' class="g-owner"' : ''));
      return `<g><title>${escapeHtml(tip)}</title>
        <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${colorOf(n)}" stroke="#fff" stroke-width="1.5"/></g>`;
    }).join('');
    const legend = [`<span><i style="background:#DB2777"></i>${escapeHtml(g.nodes[0].name)}</span>`]
      .concat(topCountries.map((c, i) => `<span><i style="background:${COUNTRY_COLORS[i]}"></i>${escapeHtml(regionName(c))}</span>`));
    if (prof.countries.length > topCountries.length || prof.coauthors.some((c) => !c.country)) legend.push('<span><i style="background:#94a3b8"></i>Other or unknown</span>');
    return `<svg class="graph" viewBox="0 0 ${GRAPH_W} ${GRAPH_H}" role="img" aria-label="Coauthor network">${lines}${dots}${names.join('')}</svg>
      <div class="graph-legend">${legend.join('')}${saveButton('profileGraph', 'coauthor-network')}</div>
      <p class="muted small">The ${fmtInt(g.nodes.length - 1)} coauthors with the most shared papers. A larger circle means more shared papers,
      and a line joins two coauthors who wrote a paper of this profile together.</p>`;
  }

  /** The other affiliations of a coauthor: the places before a move, and joint ones. */
  function otherPlaces(c) {
    const now = c.affiliations[0];
    const span = (x) => (x.firstYear && x.lastYear ? ` (${x.firstYear === x.lastYear ? x.firstYear : `${x.firstYear}\u2013${x.lastYear}`})` : '');
    const earlier = c.affiliations.slice(1).filter((x) => (x.lastYear || 0) < (now.lastYear || 0));
    const also = c.affiliations.slice(1).filter((x) => !earlier.includes(x));
    const line = (label, list) => (list.length
      ? `<div class="muted small">${label}: ${list.slice(0, 3).map((x) => escapeHtml(x.name) + span(x)).join(', ')}${list.length > 3 ? `, and ${list.length - 3} more` : ''}</div>` : '');
    return line('also', also) + line('earlier', earlier);
  }

  function coauthorTableHtml(people) {
    const q = profileView.q.trim().toLowerCase();
    const rank = new Map(people.map((c, i) => [c, i + 1]));
    const hits = q ? people.filter((c) => c.variants.some((v) => v.toLowerCase().includes(q))
      || c.institutions.some((x) => x.toLowerCase().includes(q))
      || (c.country ? regionName(c.country).toLowerCase().includes(q) : false)) : people;
    profileView.page = clampPage(profileView.page, hits.length, COAUTHOR_ROWS);
    const rows = hits.slice(profileView.page * COAUTHOR_ROWS, (profileView.page + 1) * COAUTHOR_ROWS);
    if (!people.length) return '<p class="table-note muted">No coauthors yet. They appear once the papers have author lists.</p>';
    const identity = (c) => [
      c.openalexId ? `<a href="https://openalex.org/${escapeHtml(c.openalexId)}" target="_blank" rel="noopener">OpenAlex</a>` : '',
      c.orcid ? `<a href="https://orcid.org/${escapeHtml(c.orcid)}" target="_blank" rel="noopener">ORCID</a>` : '',
    ].filter(Boolean).join(' · ') || '<span class="muted">name only</span>';
    return `<table class="data"><thead><tr><th>#</th><th>Coauthor</th><th>Affiliation</th><th>Country</th>
      <th>Shared papers</th><th>Years</th><th>Identified by</th></tr></thead><tbody>
      ${rows.map((c) => {
        const others = c.variants.filter((v) => v !== c.name);
        return `<tr><td>${rank.get(c)}</td>
          <td><strong class="nowrap">${escapeHtml(c.name)}</strong>${others.length ? `<div class="muted small">also written: ${escapeHtml(others.join(', '))}</div>` : ''}</td>
          <td>${c.affiliation ? escapeHtml(c.affiliation) : '<span class="muted">not listed</span>'}${otherPlaces(c)}</td>
          <td>${c.country ? escapeHtml(regionName(c.country)) : ''}</td>
          <td>${fmtInt(c.papers)}</td>
          <td class="nowrap">${c.firstYear ? (c.firstYear === c.lastYear ? c.firstYear : `${c.firstYear}\u2013${c.lastYear}`) : ''}</td>
          <td>${identity(c)}</td></tr>`;
      }).join('')}</tbody></table>` +
      (hits.length > COAUTHOR_ROWS ? pagerHtml(hits.length, profileView.page, COAUTHOR_ROWS, 'coauthors') : '');
  }

  /** Step 4: the research areas, the coauthor network and the coauthor table. */
  function renderProfile(view) {
    if (view) Object.assign(profileView, view);
    if (!$('#profileStats')) return;
    const prof = window.Profile.build(window.Store.get());
    const span = prof.firstYear ? (prof.firstYear === prof.lastYear ? String(prof.firstYear) : `${prof.firstYear}\u2013${prof.lastYear}`) : 'n/a';
    $('#profileStats').innerHTML =
      stat('Papers', fmtInt(prof.papers)) +
      stat('Coauthors', fmtInt(prof.coauthors.length), 'indep') +
      stat('With an author ID', fmtInt(prof.identified)) +
      stat('Institutions', fmtInt(prof.institutions.length)) +
      stat('Countries', fmtInt(prof.countries.length)) +
      stat('Years', span);
    const big = prof.largePapers || [];
    if ($('#profileLargeNote')) {
      $('#profileLargeNote').hidden = !big.length;
      $('#profileLargeNote').textContent = big.length
        ? `Coauthors leave out ${big.length === 1 ? 'one paper' : fmtInt(big.length) + ' papers'} with more than 30 authors: ` +
          big.map((x) => `“${x.title}” (${fmtInt(x.authors)} authors)`).join(', ') +
          '. Their authors still count in the independence check.'
        : '';
    }
    const a = prof.areas;
    // Areas and keywords are ranked by papers, by citations, or by the independent citations of the analysis.
    const analysed = a.source === 'analysis';
    const metric = profileView.metric === 'independent' && !analysed ? 'citations' : profileView.metric;
    if ($('#profileMetric')) {
      $('#profileMetric').innerHTML = pillsHtml(METRICS, metric, 'metric', analysed ? {} : { independent: 'Run the analysis in step 6 first' });
    }
    $('#profileAreas').innerHTML = a.tagged
      ? `<div class="muted small">Fields</div>${barsHtml(metricRows(a.fields, metric), 5)}
         <div class="muted small" style="margin-top:12px">Topics</div>${barsHtml(metricRows(a.topics, metric), 8, '#15803D')}
         ${a.untagged ? `<p class="muted small">${fmtInt(a.untagged)} paper(s) have no topic in OpenAlex.</p>` : ''}`
      : '<p class="muted">The research areas appear once the papers are matched in OpenAlex.</p>';
    $('#profileGraph').innerHTML = graphSvg(prof);
    renderKeywords(prof, metric);
    renderPaperGraph();
    $('#coauthorTable').innerHTML = coauthorTableHtml(prof.coauthors);
  }

  const COAUTHORS_SHOWN = 200;
  let coauthorQuery = '';

  function renderCoauthors(query) {
    if (typeof query === 'string') coauthorQuery = query;
    else renderProfile();
    const p = window.Store.get();
    const clusters = pooledCoauthors();
    const proj = window.Store.get();
    const included = proj.papers.filter(window.Util.counted);
    const resolved = included.filter((x) => x.authorsVerified && (x.authors || []).length);
    if (!clusters.length) {
      if (!included.length) {
        $('#coauthorPool').innerHTML = '<span class="muted">No papers yet. Import a profile in step 1.</span>';
      } else if (!resolved.length) {
        $('#coauthorPool').innerHTML =
          `<div class="empty-cta"><p class="muted">Coauthors are pulled from your papers' <strong>verified</strong>
           author lists (from OpenAlex). You have ${included.length} paper(s) but none are resolved yet.</p>
           <button class="btn primary" data-action="resolve-now">Fetch author lists now (${included.length} papers)</button>
           <div class="bar" id="poolResolveBarWrap" style="display:none;margin-top:10px"><div id="poolResolveBar" class="bar-fill"></div></div>
           <div id="poolResolveProgress" class="muted" style="margin-top:6px"></div></div>`;
      } else {
        $('#coauthorPool').innerHTML = '<span class="muted">No coauthor names found in the resolved papers.</span>';
      }
    } else {
      const identified = clusters.filter((c) => c.openalexId).length;
      const q = coauthorQuery.trim().toLowerCase();
      const hits = q ? clusters.filter((c) => c.variants.some((v) => v.toLowerCase().includes(q))
        || (c.affiliation || '').toLowerCase().includes(q)) : clusters;
      const shown = hits.slice(0, COAUTHORS_SHOWN);
      $('#coauthorPool').innerHTML =
        `<p class="muted pool-hint"><strong>${fmtInt(clusters.length)}</strong> coauthors across
         ${fmtInt(resolved.length)} resolved papers. Name forms that share an OpenAlex author ID or an ORCID are already joined
         (${fmtInt(identified)} coauthors have one). Use <strong>+ alias</strong> to link two forms by hand, drag a
         name onto a group to merge it, or <strong>remove</strong> someone who is not your coauthor.</p>
         ${clusters.length > 12 ? `<input type="search" id="coauthorSearch" class="pool-search" placeholder="Find a coauthor or an affiliation" value="${escapeHtml(coauthorQuery)}"/>` : ''}
         ${hits.length > shown.length ? `<p class="muted pool-hint">The ${COAUTHORS_SHOWN} coauthors with the most shared papers are listed. Type a name to find the others.</p>` : ''}
         <div class="ca-list">` +
        shown.map((c) => {
          const key = escapeHtml(c.openalexId || c.rep);
          const others = c.variants.filter((v) => v !== c.rep);
          const profile = c.openalexId ? `<a href="${escapeHtml(c.openalexId)}" target="_blank" rel="noopener" title="OpenAlex profile">OpenAlex</a>` : '';
          return `<div class="coauthor" draggable="true" data-name="${escapeHtml(c.rep)}" data-key="${key}">
            <div class="ca-main"><span class="ca-name">${escapeHtml(c.rep)}</span>
              <span class="ca-count">${c.count} paper${c.count === 1 ? '' : 's'}</span></div>
            <div class="ca-aff">${c.affiliation ? escapeHtml(c.affiliation) : '<span class="muted">affiliation not in OpenAlex</span>'}</div>
            ${others.length ? `<div class="ca-var muted">also: ${escapeHtml(others.join(', '))}</div>` : ''}
            <div class="ca-actions">
              <button class="btn ghost" data-action="add-to-new-alias" data-name="${escapeHtml(c.rep)}">+ alias</button>
              <button class="btn ghost danger" data-action="del-coauthor" data-key="${key}">remove</button>
              ${profile}
            </div>
          </div>`;
        }).join('') + '</div>';
    }

    $('#aliasGroups').innerHTML = (p.aliases || []).map((g) => `
      <div class="alias-group" data-id="${g.id}">
        <div class="prow">
          <strong>${escapeHtml(g.label || 'Alias group')}</strong>
          <button class="btn ghost danger" data-action="del-alias" data-id="${g.id}">Delete</button>
        </div>
        <div class="chips">
          ${(g.names || []).map((n, i) => `<span class="chip">${escapeHtml(n)}
            <button data-action="del-alias-name" data-id="${g.id}" data-i="${i}">✕</button></span>`).join('')}
        </div>
        <div class="row">
          <input type="text" data-alias-input="${g.id}" placeholder="Add a name to this person"/>
          <button class="btn" data-action="add-alias-name" data-id="${g.id}">Add</button>
        </div>
      </div>`).join('') || '<p class="muted">No alias groups yet. Use “Auto-suggest merges” or “+ New alias group”.</p>';
  }

  /* ---- Step 6: preflight ---- */

  /** OpenAlex list calls the analysis will make: one per 200 citing papers of each paper. */
  function estimateRun(papers) {
    let calls = 0, citations = 0;
    for (const x of papers) {
      const n = typeof x.oaCitedBy === 'number' ? x.oaCitedBy : (x.scholarCitedBy || 0);
      if (x.oaCitedBy !== 0) { citations += n; calls += Math.max(1, Math.ceil(n / 200)); }
      for (const v of (x.versions || [])) {
        if (v.citedByCount === 0) continue;
        citations += v.citedByCount || 0;
        calls += Math.max(1, Math.ceil((v.citedByCount || 0) / 200));
      }
    }
    return { calls, citations };
  }

  function budgetLine() {
    const b = window.Util.oaBudget;
    if (b.spent) return `Today's OpenAlex allowance is used up. It resets in ${window.Util.resetIn()}.`;
    if (b.remaining == null) return '';
    return `OpenAlex calls left today: ${fmtInt(b.remaining)}${b.limit ? ' of ' + fmtInt(b.limit) : ''}.`;
  }

  function renderPreflight() {
    const p = window.Store.get();
    window.Resolver.linkDuplicates(p.papers);
    const included = p.papers.filter(window.Util.counted);
    const ready = included.filter(window.Util.ready);
    const open = included.filter((x) => !window.Util.ready(x));
    // A paper with no citations on Scholar adds nothing to the count either way.
    const notReady = open.filter((x) => x.scholarCitedBy !== 0);
    const uncited = open.length - notReady.length;
    const tentative = notReady.filter((x) => x.resolveStatus === 'ambiguous').length;
    const unmatched = notReady.length - tentative;
    const a = p.analysis;
    const doneIds = new Set((a && a.donePaperIds) || []);
    const resuming = !!(a && (a.fetchFailed || []).length && doneIds.size);
    const est = estimateRun(resuming ? ready.filter((x) => !doneIds.has(x.id)) : ready);
    const b = window.Util.oaBudget;
    const hasKey = !!window.Util.AppConfig.openAlexApiKey;
    const short = b.spent || (b.remaining != null && est.calls > b.remaining) || (!hasKey && est.calls > 600);
    $('#preflight').innerHTML = `
      <div><strong>${fmtInt(ready.length)}</strong> of ${fmtInt(included.length)} papers are ready for analysis (matched in OpenAlex with a verified author list).</div>
      ${ready.length ? `<div>About <strong>${fmtInt(est.citations)}</strong> citations to read in about
        <strong>${fmtInt(est.calls)}</strong> OpenAlex calls. ${budgetLine()}</div>` : ''}
      ${resuming ? `<div class="note">The last run stopped after ${fmtInt(doneIds.size)} paper(s). Their results are kept,
        and Run analysis reads the other ${fmtInt(a.fetchFailed.length)}.</div>` : ''}
      ${ready.length && short ? `<div class="skip-note">${hasKey
        ? 'This run needs more calls than are left today. It will stop when the allowance is used up, keep what it has read, and continue from there on the next run after midnight UTC.'
        : b.spent
          ? 'Without a key, OpenAlex allows 1,000 calls a day for your whole network. A free OpenAlex key allows 10,000 a day. Add one in step 1 to continue now, or run again after the reset.'
          : 'This is a long record. Without a key, OpenAlex allows 1,000 calls a day for your whole network. A free OpenAlex key allows 10,000 a day. Add one in step 1 before you run.'}</div>` : ''}
      ${notReady.length ? `
        <div class="skip-note">
          <strong>${fmtInt(notReady.length)} paper(s) cannot be analysed yet.</strong>
          <ul>
            ${tentative ? `<li>${fmtInt(tentative)} have a tentative match. Open <strong>step 3</strong>, choose “Papers to review”, and click <strong>Use</strong> on the right paper.</li>` : ''}
            ${unmatched ? `<li>${fmtInt(unmatched)} have no match in OpenAlex. Click <strong>Retry</strong> below to look them up again, or enter the DOI in step 3 with <strong>Set DOI</strong>.</li>` : ''}
          </ul>
          ${unmatched ? `<button class="btn" data-action="retry-unresolved">Retry the ${fmtInt(unmatched)} unmatched paper(s)</button>
          <span id="preflightRetry" class="muted"></span>` : ''}
          <details style="margin-top:8px"><summary class="muted">Show the ${fmtInt(notReady.length)} paper(s)</summary>
            <ul class="muted">${notReady.slice(0, 300).map((x) => `<li>${escapeHtml(x.title)} <em>(${escapeHtml(x.resolveStatus || 'unresolved')})</em></li>`).join('')}</ul>
          </details>
        </div>` : ''}
      ${uncited ? `<div class="muted">${fmtInt(uncited)} paper(s) with no citations on Scholar have no match and are left out. They do not change the count.</div>` : ''}
      <div class="muted">${(p.aliases || []).length} alias group(s) applied. Journal metrics: ${p.impact ? escapeHtml(p.impact.source) : 'OpenAlex proxy, fetched during the run'}.</div>`;
  }

  /* ---- Step 7: dashboard & tables ---- */
  function stat(k, v, cls = '') { return `<div class="stat ${cls}"><div class="k">${escapeHtml(k)}</div><div class="v">${v}</div></div>`; }

  function minibars(obj, max, colorVar = 'var(--accent)', sortMode = 'desc') {
    let entries = Object.entries(obj || {});
    if (sortMode === 'key') entries.sort((a, b) => Number(a[0]) - Number(b[0]) || String(a[0]).localeCompare(String(b[0])));
    else if (sortMode !== 'preserve') entries.sort((a, b) => b[1] - a[1]);
    // Year bars keep the most recent years; the others keep the largest counts.
    entries = sortMode === 'key' ? entries.slice(-(max || 12)) : entries.slice(0, max || 12);
    const top = entries.length ? Math.max(...entries.map((e) => e[1]), 1) : 1;
    return `<div class="minibars">${entries.map(([k, v]) => `
      <div class="minibar"><span title="${escapeHtml(k)}">${escapeHtml(String(k).slice(0, 46))}</span>
      <span class="track"><span class="fillb" style="width:${Math.round((v / top) * 100)}%;background:${colorVar}"></span></span>
      <span>${fmtInt(v)}</span></div>`).join('')}</div>`;
  }

  /** What is missing from the run, if anything, shown above the numbers. */
  function runNotes(a) {
    const notes = [];
    const failed = (a.fetchFailed || []).length;
    if (failed) {
      notes.push(`<strong>${fmtInt(failed)} paper(s) are not in these numbers yet.</strong> ` +
        `${a.stopped ? escapeHtml(a.stopped.message) : 'OpenAlex could not be reached for them.'} ` +
        'Click “Re-run analysis”: the papers already read are kept and only the others are fetched.');
    }
    for (const x of (a.incomplete || []).slice(0, 5)) {
      notes.push(`OpenAlex returned ${fmtInt(x.fetched)} of ${fmtInt(x.total)} citing papers for “${escapeHtml(x.title)}”.`);
    }
    return notes.length ? `<div class="skip-note">${notes.join('<br>')}</div>` : '';
  }

  /**
   * Compare the citations found with the totals Google Scholar shows for the
   * same papers, and count what belongs to papers with no OpenAlex match.
   */
  function coverage(p, a) {
    if (!p.papers.some((x) => x.scholarAuthors)) return null;   // the list did not come from Scholar
    const found = new Map(((a.summary && a.summary.perPaper) || a.perPaper || []).map((r) => [r.paperId, r.total]));
    const done = new Set(a.donePaperIds || []);
    const out = { scholar: 0, found: 0, papers: 0, entries: 0, unmatchedPapers: 0, unmatchedCites: 0, over: [] };
    const byId = new Map(p.papers.map((x) => [x.id, x]));
    const scholarOf = new Map();   // kept entry -> Scholar citations of all its entries
    for (const x of p.papers) {
      if (!x.include || typeof x.scholarCitedBy !== 'number') continue;
      // Scholar splits the citations of one paper over its profile entries: they are
      // added up, and the paper is counted once.
      const main = x.duplicateOf ? byId.get(x.duplicateOf) : x;
      if (!main) continue;
      const matched = window.Util.ready(main);
      if (matched && (!done.size || done.has(main.id))) {
        out.scholar += x.scholarCitedBy; out.entries++;
        scholarOf.set(main, (scholarOf.get(main) || 0) + x.scholarCitedBy);
        if (main === x) { out.papers++; out.found += found.get(x.id) || 0; }
      } else if (!matched && x.scholarCitedBy > 0) {
        out.unmatchedPapers++; out.unmatchedCites += x.scholarCitedBy;
      }
    }
    // A paper with far more citing papers than Scholar shows is probably matched to another work.
    for (const [x, scholar] of scholarOf) {
      const n = found.get(x.id) || 0;
      if (n > 2 * scholar + 20) out.over.push({ title: x.canonicalTitle || x.title, scholar, found: n });
    }
    out.over.sort((a, b) => (b.found - b.scholar) - (a.found - a.scholar));
    return out.papers ? out : null;
  }

  function coverageNote(p, a) {
    const c = coverage(p, a);
    if (!c) return '';
    const parts = [`Google Scholar shows <strong>${fmtInt(c.scholar)}</strong> citations for the ${fmtInt(c.papers)} papers analysed here` +
      (c.entries > c.papers ? `, which the profile lists as ${fmtInt(c.entries)} entries` : '') + '. ' +
      `This report found <strong>${fmtInt(c.found)}</strong> citing papers with an author list.`];
    if (a.joinedVersions) {
      parts.push(`${fmtInt(a.joinedVersions)} citing ${a.joinedVersions === 1 ? 'paper is' : 'papers are'} in OpenAlex twice, as a preprint and as the published paper, and ${a.joinedVersions === 1 ? 'is' : 'are'} counted once.`);
    }
    if (c.found < c.scholar) {
      parts.push('Scholar also counts theses, reports, books and web copies that have no record in OpenAlex, so their authors cannot be checked. ' +
        'Tick Semantic Scholar in step 6 to add citing papers that OpenAlex lacks.');
    }
    if (c.over.length) {
      parts.push(`For ${fmtInt(c.over.length)} paper(s) this report found far more citing papers than Scholar shows, which can mean a wrong match: ` +
        c.over.slice(0, 3).map((o) => `“${esc(o.title)}” (found ${fmtInt(o.found)}, Scholar ${fmtInt(o.scholar)})`).join('; ') +
        '. Check them in step 3 and correct the match with Set DOI.');
    }
    if (c.unmatchedPapers) {
      parts.push(`<strong>${fmtInt(c.unmatchedCites)}</strong> more Scholar citations belong to ${fmtInt(c.unmatchedPapers)} paper(s) with no confirmed OpenAlex match. ` +
        'Open step 3, choose “Papers to review”, and confirm the match or use Find or Set DOI on them.');
    }
    return `<div class="note">${parts.join(' ')}</div>`;
  }

  function renderDashboard() {
    const p = window.Store.get();
    const a = p.analysis || {};
    const s = a.summary || {};
    const pct = s.independentRatio != null ? (Math.round(s.independentRatio * 1000) / 10) + '%' : 'n/a';
    const n = (v) => fmtInt(v || 0);
    const el = $('#dashboard');
    el.innerHTML = `
      ${runNotes(a)}
      ${p.analysis ? coverageNote(p, a) : ''}
      <div class="dashboard">
        ${stat('Independent citation ratio', pct, 'hero indep')}
        ${stat('Total citations found', n(s.totalCitations))}
        ${stat('Verified citations', n(s.totalVerified))}
        ${stat('Independent', n(s.totalIndependent), 'indep')}
        ${stat('Dependent', n(s.totalDependent), 'dep')}
        ${stat('Unverified', n(s.totalUnverified), 'unver')}
        ${stat('Independent, IF > 20', n(s.independentIF_gt20), 'indep')}
        ${stat('Independent, IF > 10', n(s.independentIF_gt10), 'indep')}
        ${stat('Independent, top journals (IF ≥ 10)', n(s.independentTopJournals), 'indep')}
        ${stat('Independent, from highly cited papers', n(s.independentHighlyCited), 'indep')}
      </div>
      <div class="split">
        <div class="breakout"><h3>Independent citations by year</h3>${minibars(s.independentByYear, 20, 'var(--indep)', 'key')}</div>
        <div class="breakout"><h3>Citations by venue</h3>${minibars(s.byVenue, 12)}</div>
      </div>
      <div class="split">
        <div class="breakout"><h3>Impact-factor buckets (all citations)</h3>${minibars({
          'IF > 20': s.ifBuckets?.['>20'] || 0, 'IF 10 to 20': s.ifBuckets?.['10-20'] || 0,
          'IF 5 to 10': s.ifBuckets?.['5-10'] || 0, 'IF < 5': s.ifBuckets?.['<5'] || 0,
          'IF unknown': s.ifBuckets?.unknown || 0 }, 6, 'var(--brand)', 'preserve')}</div>
        <div class="breakout"><h3>Citing countries ${Object.keys(s.byCountry || {}).length ? '' : '<span class="muted">(no affiliation data)</span>'}</h3>${minibars(s.byCountry, 12)}</div>
      </div>`;
  }

  function citeRow(c) {
    const cls = c.classification;
    const shared = (c.sharedAuthors || []).map((x) => `${esc(x.citing)} = ${esc(x.cited)}`).join('<br>');
    const names = c.citingAuthors || [];
    const more = (c.citingAuthorCount || names.length) - Math.min(names.length, 12);
    const authors = names.slice(0, 12).join(', ') + (more > 0 ? ` and ${fmtInt(more)} more` : '');
    return `<tr>
      <td>${esc(c.citedPaperTitle)}</td>
      <td>${esc(c.citingTitle)}</td>
      <td>${esc(authors)}</td>
      <td>${c.year || ''}</td>
      <td>${esc(c.venue || '')}</td>
      <td>${c.doi ? `<a href="https://doi.org/${escapeHtml(c.doi)}" target="_blank" rel="noopener">${escapeHtml(c.doi)}</a>` : ''}</td>
      <td>${escapeHtml(c.sourceDb || '')}</td>
      <td><span class="tag ${cls}">${cls === 'unverified' ? 'Unverified' : cls}</span></td>
      <td class="shared">${shared}</td>
      <td>${c.impactFactor != null ? c.impactFactor : '<span class="muted">Unknown</span>'}</td>
      <td>${escapeHtml(c.citingCitedByCount != null ? fmtInt(c.citingCitedByCount) : '')}</td>
    </tr>`;
  }

  const JOURNALS_SHOWN = 300;

  /** Aggregate citations into a per-journal impact-metric table. */
  function journalIFTableHtml(citations, filter) {
    const f = (filter || '').trim().toLowerCase();
    const byJournal = {};
    for (const c of (citations || [])) {
      const key = c.venue || 'Unknown venue';
      if (!byJournal[key]) byJournal[key] = { journal: key, iff: c.impactFactor, source: c.impactFactorSource, bucket: c.ifBucket, total: 0, indep: 0 };
      const j = byJournal[key];
      j.total++;
      if (c.classification === 'independent') j.indep++;
      if (j.iff == null && c.impactFactor != null) { j.iff = c.impactFactor; j.source = c.impactFactorSource; j.bucket = c.ifBucket; }
    }
    let rows = Object.values(byJournal);
    if (f) rows = rows.filter((j) => j.journal.toLowerCase().includes(f));
    rows.sort((a, b) => (b.iff == null ? -1 : b.iff) - (a.iff == null ? -1 : a.iff) || b.total - a.total);
    const body = rows.slice(0, JOURNALS_SHOWN).map((j) => `<tr>
      <td>${esc(j.journal)}</td>
      <td>${j.iff != null ? j.iff : '<span class="muted">Unknown</span>'}</td>
      <td>${escapeHtml(j.source || '')}</td>
      <td>${fmtInt(j.total)}</td>
      <td>${fmtInt(j.indep)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No journals.</td></tr>';
    return `<table class="data"><thead><tr><th>Journal</th><th>Impact metric</th><th>Metric source</th>
      <th>Citations</th><th>Independent</th></tr></thead><tbody>${body}</tbody></table>
      <p class="muted table-note">${fmtInt(rows.length)} journals${rows.length > JOURNALS_SHOWN ? `, the ${JOURNALS_SHOWN} with the highest metric shown (type in the filter box to find one; the Excel file lists all)` : ''}.
      The metric is the OpenAlex 2-year mean citedness unless a JCR file was uploaded. It is a proxy for the official JIF.</p>`;
  }

  /** Populate the Step-5 preview of fetched per-journal metrics. */
  function renderJournalIFPreview() {
    const el = $('#ifJournalPreview');
    if (!el) return;
    const a = window.Store.get().analysis;
    if (!a || !a.citations) { el.innerHTML = '<p class="muted" style="padding:10px">No data yet. Run the analysis in step 6 first.</p>'; return; }
    el.innerHTML = journalIFTableHtml(a.citations, '');
  }

  function notabilityTag(n) {
    const style = n === 'Built upon' ? 'background:#e4f5ea;color:#15803D'
      : n === 'Mentioned' ? 'background:#fff2d6;color:#8a6d00'
      : n === 'Cited' ? 'background:#eef1f6;color:#5b6676' : 'background:#f4f6f9;color:#8792a2';
    return `<span class="tag" style="${style}">${escapeHtml(n || 'Unknown')}</span>`;
  }

  const CONTEXTS_PER_PAGE = 50;

  function contextsHtml(citations, filter, page) {
    const f = (filter || '').trim().toLowerCase();
    const withCtx = citations.filter((c) => (c.contexts && c.contexts.length) || c.notability);
    if (!withCtx.length) {
      return { html: '<p class="muted" style="padding:12px">No citation contexts yet. Open “Citation context and notability” above and click <strong>Fetch citation sentences and notability</strong>.</p>', total: 0 };
    }
    let rows = citations.filter((c) => !f || [c.citingTitle, c.citedPaperTitle, (c.contexts || []).join(' ')].join(' ').toLowerCase().includes(f));
    // Built-upon first, then mentioned, then the rest.
    const rank = { 'Built upon': 0, 'Mentioned': 1, 'Cited': 2, 'Unknown': 3 };
    rows = rows.slice().sort((a, b) => (rank[a.notability] ?? 3) - (rank[b.notability] ?? 3));
    const pg = clampPage(page, rows.length, CONTEXTS_PER_PAGE);
    const items = rows.slice(pg * CONTEXTS_PER_PAGE, (pg + 1) * CONTEXTS_PER_PAGE).map((c) => {
      const ctx = (c.contexts || []);
      const proxyUrl = window.Contexts.institutionalUrl(c);
      const sentences = ctx.length
        ? `<div class="ctx-quotes">${ctx.slice(0, 5).map((s) => `<blockquote>“${esc(s)}”</blockquote>`).join('')}</div>`
        : `<div class="muted">Semantic Scholar has no sentence for this citation. ${proxyUrl ? `<a href="${escapeHtml(proxyUrl)}" target="_blank" rel="noopener">Read the full text</a>` : ''}</div>`;
      return `<div class="ctx-card">
        <div class="ctx-head">
          ${notabilityTag(c.notability)}
          <span class="tag ${c.classification}">${c.classification === 'unverified' ? 'Unverified' : c.classification}</span>
          <strong>${esc(c.citingTitle)}</strong>
          <span class="muted">${c.year || ''} · ${esc(c.venue || '')}</span>
        </div>
        <div class="muted" style="font-size:.86em">cites your paper: ${esc(c.citedPaperTitle)}</div>
        ${sentences}
        <div class="ctx-foot muted">
          ${c.notabilityReason ? esc(c.notabilityReason) : ''}
          ${(c.intents || []).length ? ` · intent: ${escapeHtml((c.intents || []).join(', '))}` : ''}
          ${c.isInfluential ? ' · <strong>influential (S2)</strong>' : ''}
          ${c.doi ? ` · <a href="${escapeHtml(proxyUrl || ('https://doi.org/' + c.doi))}" target="_blank" rel="noopener">open</a>` : ''}
        </div>
      </div>`;
    }).join('');
    const builtUpon = citations.filter((c) => c.notability === 'Built upon').length;
    return { html: `<p class="muted" style="padding:8px 0"><strong>${fmtInt(builtUpon)}</strong> citations are classified “built upon”.
      Sentences and intent come from Semantic Scholar.</p><div class="ctx-list">${items}</div>` +
      pagerHtml(rows.length, pg, CONTEXTS_PER_PAGE, 'citations'), total: rows.length };
  }

  const ROWS_PER_PAGE = 100;
  const haystacks = new WeakMap();
  function haystack(c) {
    let h = haystacks.get(c);
    if (h == null) {
      h = [c.citedPaperTitle, c.citingTitle, (c.citingAuthors || []).join(' '), c.venue, c.doi].join(' ').toLowerCase();
      haystacks.set(c, h);
    }
    return h;
  }

  /** The results table. Citation tabs show 100 rows a page, so a record of any length stays responsive. */
  function renderTable(tab, filter, page = 0) {
    const p = window.Store.get();
    const a = p.analysis || {};
    const el = $('#resultTable');
    if (!a.citations) { el.innerHTML = '<p class="muted">Run the analysis first.</p>'; return; }
    const f = (filter || '').trim().toLowerCase();

    if (tab === 'papers') {
      const list = (a.summary.perPaper || []).filter((r) => !f || `${r.title} ${r.year || ''}`.toLowerCase().includes(f));
      const pg = clampPage(page, list.length, ROWS_PER_PAGE);
      const rows = list.slice(pg * ROWS_PER_PAGE, (pg + 1) * ROWS_PER_PAGE).map((r) => `<tr>
        <td>${escapeHtml(r.title)}</td><td>${r.year || ''}</td><td>${fmtInt(r.total)}</td>
        <td>${fmtInt(r.independent)}</td><td>${fmtInt(r.dependent)}</td><td>${fmtInt(r.unverified)}</td>
        <td>${r.scholarCitedBy == null ? '' : fmtInt(r.scholarCitedBy)}</td></tr>`).join('') ||
        '<tr><td colspan="7" class="muted">No matching papers.</td></tr>';
      el.innerHTML = `<table class="data"><thead><tr><th>Cited paper</th><th>Year</th><th>Total</th>
        <th>Independent</th><th>Dependent</th><th>Unverified</th><th>Cited by (Scholar)</th></tr></thead><tbody>${rows}</tbody></table>` +
        pagerHtml(list.length, pg, ROWS_PER_PAGE, 'papers');
      return;
    }
    if (tab === 'impact') {
      const s = a.summary;
      const r = (label, k) => `<tr><td>${label}</td><td>${fmtInt(s.ifBuckets?.[k] || 0)}</td><td>${fmtInt(s.independentIfBuckets?.[k] || 0)}</td></tr>`;
      el.innerHTML = `<div style="padding:10px">
        <h3>Impact-metric buckets</h3>
        <table class="data"><thead><tr><th>Bucket</th><th>All citations</th><th>Independent citations</th></tr></thead><tbody>
        ${r('metric > 20', '>20')}${r('metric 10 to 20', '10-20')}${r('metric 5 to 10', '5-10')}${r('metric < 5', '<5')}${r('unknown', 'unknown')}
        </tbody></table>
        <p class="muted table-note">Source: ${escapeHtml(p.impact?.source || 'none, all unknown')}.</p>
        <h3 style="margin-top:16px">Impact metric per journal</h3>
        ${journalIFTableHtml(a.citations, f)}</div>`;
      return;
    }
    if (tab === 'contexts') { el.innerHTML = contextsHtml(a.citations, f, page).html; return; }

    const list = a.citations.filter((c) => (tab === 'all' || c.classification === tab) && (!f || haystack(c).includes(f)));
    const pg = clampPage(page, list.length, ROWS_PER_PAGE);
    const head = `<thead><tr><th>My cited paper</th><th>Citing paper</th><th>Citing authors</th><th>Year</th>
      <th>Venue</th><th>DOI</th><th>Source</th><th>Class</th><th>Shared authors</th><th>IF</th><th>Cited by</th></tr></thead>`;
    el.innerHTML = `<table class="data">${head}<tbody>${list.slice(pg * ROWS_PER_PAGE, (pg + 1) * ROWS_PER_PAGE).map(citeRow).join('') ||
      '<tr><td colspan="11" class="muted">No matching citations.</td></tr>'}</tbody></table>` +
      pagerHtml(list.length, pg, ROWS_PER_PAGE, 'citations');
  }

  /**
   * Download the graph inside `container` as a PNG at twice its size, with a
   * caption line under it. The picture is drawn in the browser.
   */
  function saveGraphImage(container, name, caption) {
    const svg = container && container.querySelector('svg');
    if (!svg) return;
    const vb = svg.viewBox.baseVal;
    const W = vb.width, H = vb.height + 30;
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('viewBox', `0 0 ${W} ${H}`);
    clone.setAttribute('width', W * 2); clone.setAttribute('height', H * 2);
    clone.insertAdjacentHTML('afterbegin',
      '<style>text{font:15px "Arial Narrow","Archivo Narrow",Arial,sans-serif;fill:#111827;paint-order:stroke;stroke:#F4F6F9;stroke-width:3px}' +
      '.g-owner{font-weight:700}.cap{font-size:13px;fill:#5b6676;stroke:none}</style>' +
      `<rect width="${W}" height="${H}" fill="#F4F6F9"/>`);
    clone.insertAdjacentHTML('beforeend', `<text class="cap" x="12" y="${H - 11}">${escapeHtml(caption)}</text>`);
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = W * 2; canvas.height = H * 2;
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (!blob) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = `${name}.png`;
        document.body.appendChild(a); a.click();
        setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(a.href); }, 400);
      }, 'image/png');
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast('The picture could not be drawn in this browser.'); };
    img.src = url;
  }

  window.UI = {
    $, $$, toast, setStep, markStepDone, status, renderVariants, renderAuthorMatches,
    renderPapers, renderCoauthors, renderProfile, pooledCoauthors, renderPreflight, renderDashboard, renderTable,
    renderJournalIFPreview, estimateRun, budgetLine, coverage, saveGraphImage, renderPaperGraph,
  };
})();
