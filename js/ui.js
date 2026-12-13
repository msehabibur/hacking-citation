/*
 * ui.js — pure rendering helpers. Reads Store.get(); emits markup with
 * data-action / data-id hooks that app.js wires up via event delegation.
 */
(function () {
  const { escapeHtml, cleanText } = window.Util;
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

  function renderPapers() {
    const p = window.Store.get();
    const el = $('#paperList');
    if (!p.papers.length) { el.innerHTML = '<p class="muted">No papers imported yet.</p>'; return; }
    el.innerHTML = p.papers.map((pp) => {
      const authors = (pp.authors || []).map((a) => a.name).join(', ');
      const cand = (pp.resolveStatus === 'ambiguous' || pp.resolveStatus === 'unresolved') && pp.candidates && pp.candidates.length
        ? `<div class="candidates">
             <div class="muted">Pick the correct match:</div>
             ${pp.candidates.map((c, ci) => `
               <div class="candidate">
                 <span>${escapeHtml(c.title)} <span class="muted">(${c.year || '—'}, ${escapeHtml(c.venue || '—')}; match ${Math.round(c.score * 100)}%)</span></span>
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
            <span class="pmeta">${pp.year || '—'} · ${esc(pp.venue || '—')}
              ${pp.doi ? `· <a href="https://doi.org/${escapeHtml(pp.doi)}" target="_blank" rel="noopener">${escapeHtml(pp.doi)}</a>` : ''}
              ${pp.scholarCitedBy != null ? `· cited-by ${pp.scholarCitedBy}` : ''}
            </span>
            <span class="pauthors">${authors ? `<strong>Verified authors (${escapeHtml(pp.authorsSource || '—')}):</strong> ${esc(authors)}`
              : '<em class="muted">No verified author list yet — click “Resolve all author lists”.</em>'}</span>
          </span>
        </label>
        <div class="pactions">
          <button class="btn ghost" data-action="set-doi" data-id="${pp.id}" title="Set DOI and re-resolve">Set DOI</button>
          <button class="btn ghost" data-action="edit-authors" data-id="${pp.id}" title="Edit author list">Edit authors</button>
          <button class="btn ghost danger" data-action="remove-paper" data-id="${pp.id}">Remove</button>
        </div>
        ${cand}
      </div>`;
    }).join('');
  }

  /* ---- Step 4: coauthors & aliases ---- */
  function pooledCoauthors() {
    const p = window.Store.get();
    // Exclude the profile owner from their own coauthor list.
    const meNames = [p.meta.authorConfirmedName, ...(p.meta.authorNameVariants || [])].filter(Boolean);
    const plainMatcher = new window.Names.NameMatcher([]);
    const isMe = (name) => meNames.some((v) => plainMatcher.same(v, name));

    const byId = new Map();   // OpenAlex author id -> cluster
    const idless = [];        // {name} with no id
    for (const pp of p.papers) {
      if (!pp.include) continue;
      for (const a of (pp.authors || [])) {
        if (!a.name || isMe(a.name)) continue;
        if (a.openalexId) {
          let e = byId.get(a.openalexId);
          if (!e) { e = { id: a.openalexId, names: new Set(), insts: new Set(), papers: 0 }; byId.set(a.openalexId, e); }
          e.names.add(a.name);
          (a.institutions || []).forEach((i) => e.insts.add(i));
          e.papers++;
        } else idless.push(a.name);
      }
    }

    // Turn id-clusters into display clusters (rep = most complete name form).
    const clusters = [...byId.values()].map((e) => ({
      rep: [...e.names].sort((x, y) => y.length - x.length)[0],
      variants: [...e.names],
      openalexId: e.id,
      affiliation: [...e.insts][0] || null,
      count: e.papers,
    }));

    // Fold id-less names into an existing id-cluster if they clearly match,
    // otherwise cluster the leftovers by name heuristic.
    const matcher = new window.Names.NameMatcher([]);
    const leftovers = [];
    for (const name of idless) {
      const hit = clusters.find((c) => c.variants.some((v) => matcher.same(v, name)));
      if (hit) {
        if (!hit.variants.includes(name)) hit.variants.push(name);
        hit.count++;
      } else {
        leftovers.push(name);
      }
    }
    const leftoverFreq = new Map();
    for (const name of leftovers) leftoverFreq.set(name, (leftoverFreq.get(name) || 0) + 1);
    for (const c of window.Names.clusterNames(leftovers)) {
      const appearances = c.variants.reduce((sum, v) => sum + (leftoverFreq.get(v) || 0), 0);
      clusters.push({ rep: c.rep, variants: c.variants, openalexId: null, affiliation: null, count: appearances });
    }

    // Drop coauthors the user chose to ignore.
    const ignored = new Set(p.ignoredCoauthors || []);
    const visible = clusters.filter((c) => !ignored.has(c.openalexId || c.rep));
    // Identified (has affiliation) first, then by how many papers they co-wrote.
    return visible.sort((a, b) => (b.affiliation ? 1 : 0) - (a.affiliation ? 1 : 0) || b.count - a.count);
  }

  function renderCoauthors() {
    const p = window.Store.get();
    const clusters = pooledCoauthors();
    const proj = window.Store.get();
    const included = proj.papers.filter((x) => x.include);
    const resolved = included.filter((x) => x.authorsVerified && (x.authors || []).length);
    if (!clusters.length) {
      if (!included.length) {
        $('#coauthorPool').innerHTML = '<span class="muted">No papers yet — go to step 1 and fetch your Scholar profile.</span>';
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
      $('#coauthorPool').innerHTML =
        `<p class="muted pool-hint"><strong>${clusters.length}</strong> distinct coauthor(s) across
         ${resolved.length} resolved paper(s) — de-duplicated by OpenAlex author ID, so all name variants of the
         same person are merged automatically (${identified} confirmed via OpenAlex).
         Affiliation is shown where OpenAlex has it. Use <strong>＋ alias</strong> to link forms manually, drag onto a
         group to merge, or <strong>✕</strong> to remove someone who isn't really your coauthor.</p>
         <div class="ca-list">` +
        clusters.map((c) => {
          const key = escapeHtml(c.openalexId || c.rep);
          const others = c.variants.filter((v) => v !== c.rep);
          const profile = c.openalexId ? `<a href="${escapeHtml(c.openalexId)}" target="_blank" rel="noopener" title="OpenAlex profile">OpenAlex ↗</a>` : '';
          return `<div class="coauthor" draggable="true" data-name="${escapeHtml(c.rep)}" data-key="${key}">
            <div class="ca-main"><span class="ca-name">${escapeHtml(c.rep)}</span>
              <span class="ca-count">${c.count} paper${c.count === 1 ? '' : 's'}</span></div>
            <div class="ca-aff">${c.affiliation ? '🏛 ' + escapeHtml(c.affiliation) : '<span class="muted">affiliation not in OpenAlex</span>'}</div>
            ${others.length ? `<div class="ca-var muted">also: ${escapeHtml(others.join(', '))}</div>` : ''}
            <div class="ca-actions">
              <button class="btn ghost" data-action="add-to-new-alias" data-name="${escapeHtml(c.rep)}">＋ alias</button>
              <button class="btn ghost danger" data-action="del-coauthor" data-key="${key}">✕ remove</button>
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
  function renderPreflight() {
    const p = window.Store.get();
    const included = p.papers.filter((x) => x.include);
    const ready = included.filter((x) => x.authorsVerified && x.openalexId);
    const notReady = included.filter((x) => !(x.authorsVerified && x.openalexId));
    $('#preflight').innerHTML = `
      <div><strong>${ready.length}</strong> of ${included.length} papers ready for analysis (matched in OpenAlex with a verified author list).</div>
      ${notReady.length ? `
        <div class="skip-note">
          <strong>${notReady.length} paper(s) can't be analysed yet.</strong> This is <em>not</em> about impact factor —
          they couldn't be matched to OpenAlex. The most common reason is <strong>OpenAlex rate-limiting</strong>
          (HTTP 429), which happens after many quick lookups and clears on its own in a minute or two. Fixes:
          <ul>
            <li><strong>Wait ~1–2 minutes</strong>, then click <strong>Retry</strong> below — it keeps only the unresolved ones and accumulates matches each time.</li>
            <li>Or go to <strong>step 3</strong>, pick the correct match for any “ambiguous” paper, or paste its DOI via <strong>Set DOI</strong>.</li>
          </ul>
          <button class="btn" data-action="retry-unresolved">↻ Retry the ${notReady.length} unresolved paper(s)</button>
          <span id="preflightRetry" class="muted"></span>
          <details style="margin-top:8px"><summary class="muted">Show the ${notReady.length} paper(s)</summary>
            <ul class="muted">${notReady.map((x) => `<li>${escapeHtml(x.title)} <em>(${escapeHtml(x.resolveStatus || 'unresolved')})</em></li>`).join('')}</ul>
          </details>
        </div>` : ''}
      <div class="muted">${(p.aliases || []).length} alias group(s) applied. Journal metrics: ${p.impact ? escapeHtml(p.impact.source) : 'auto (OpenAlex proxy) at run time'}.</div>`;
  }

  /* ---- Step 7: dashboard & tables ---- */
  function stat(k, v, cls = '') { return `<div class="stat ${cls}"><div class="k">${escapeHtml(k)}</div><div class="v">${v}</div></div>`; }

  function minibars(obj, max, colorVar = 'var(--accent)', sortMode = 'desc') {
    let entries = Object.entries(obj || {});
    if (sortMode === 'key') entries.sort((a, b) => Number(a[0]) - Number(b[0]) || String(a[0]).localeCompare(String(b[0])));
    else if (sortMode !== 'preserve') entries.sort((a, b) => b[1] - a[1]);
    entries = entries.slice(0, max || 12);
    const top = entries.length ? Math.max(...entries.map((e) => e[1]), 1) : 1;
    return `<div class="minibars">${entries.map(([k, v]) => `
      <div class="minibar"><span title="${escapeHtml(k)}">${escapeHtml(String(k).slice(0, 46))}</span>
      <span class="track"><span class="fillb" style="width:${Math.round((v / top) * 100)}%;background:${colorVar}"></span></span>
      <span>${v}</span></div>`).join('')}</div>`;
  }

  function renderDashboard() {
    const p = window.Store.get();
    const s = (p.analysis && p.analysis.summary) || {};
    const pct = s.independentRatio != null ? (Math.round(s.independentRatio * 1000) / 10) + '%' : '—';
    const el = $('#dashboard');
    el.innerHTML = `
      <div class="dashboard">
        ${stat('Independent citation ratio', pct, 'hero indep')}
        ${stat('Total citations found', s.totalCitations || 0)}
        ${stat('Verified citations', s.totalVerified || 0)}
        ${stat('Independent', s.totalIndependent || 0, 'indep')}
        ${stat('Dependent', s.totalDependent || 0, 'dep')}
        ${stat('Unverified', s.totalUnverified || 0, 'unver')}
        ${stat('Independent · IF > 20', s.independentIF_gt20 || 0, 'indep')}
        ${stat('Independent · IF > 10', s.independentIF_gt10 || 0, 'indep')}
        ${stat('Independent · top journals (IF≥10)', s.independentTopJournals || 0, 'indep')}
        ${stat('Independent · highly-cited', s.independentHighlyCited || 0, 'indep')}
      </div>
      <div class="split">
        <div class="breakout"><h3>Independent citations by year</h3>${minibars(s.independentByYear, 20, 'var(--indep)', 'key')}</div>
        <div class="breakout"><h3>Citations by venue (top)</h3>${minibars(s.byVenue, 12)}</div>
      </div>
      <div class="split">
        <div class="breakout"><h3>Impact-factor buckets (all citations)</h3>${minibars({
          'IF > 20': s.ifBuckets?.['>20'] || 0, 'IF 10–20': s.ifBuckets?.['10-20'] || 0,
          'IF 5–10': s.ifBuckets?.['5-10'] || 0, 'IF < 5': s.ifBuckets?.['<5'] || 0,
          'IF unknown': s.ifBuckets?.unknown || 0 }, 6, 'var(--brand)', 'preserve')}</div>
        <div class="breakout"><h3>Citing countries ${Object.keys(s.byCountry || {}).length ? '' : '<span class="muted">(no affiliation data)</span>'}</h3>${minibars(s.byCountry, 12)}</div>
      </div>`;
  }

  function citeRow(c) {
    const cls = c.classification;
    const shared = (c.sharedAuthors || []).map((x) => `${esc(x.citing)} = ${esc(x.cited)}`).join('<br>');
    return `<tr>
      <td>${esc(c.citedPaperTitle)}</td>
      <td>${esc(c.citingTitle)}</td>
      <td>${esc((c.citingAuthors || []).join(', '))}</td>
      <td>${c.year || ''}</td>
      <td>${esc(c.venue || '')}</td>
      <td>${c.doi ? `<a href="https://doi.org/${escapeHtml(c.doi)}" target="_blank" rel="noopener">${escapeHtml(c.doi)}</a>` : ''}</td>
      <td>${escapeHtml(c.sourceDb || '')}</td>
      <td><span class="tag ${cls}">${cls === 'unverified' ? 'Unverified' : cls}</span></td>
      <td class="shared">${shared}</td>
      <td>${c.impactFactor != null ? c.impactFactor : '<span class="muted">Unknown</span>'}</td>
      <td>${escapeHtml(c.citingCitedByCount != null ? String(c.citingCitedByCount) : '')}</td>
    </tr>`;
  }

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
    const body = rows.map((j) => `<tr>
      <td>${esc(j.journal)}</td>
      <td>${j.iff != null ? j.iff : '<span class="muted">Unknown</span>'}</td>
      <td>${escapeHtml(j.source || '—')}</td>
      <td>${j.total}</td>
      <td>${j.indep}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No journals.</td></tr>';
    return `<table class="data"><thead><tr><th>Journal</th><th>Impact metric</th><th>Metric source</th>
      <th>Citations</th><th>Independent</th></tr></thead><tbody>${body}</tbody></table>
      <p class="muted">${rows.length} journals. Metric = OpenAlex 2-yr mean citedness unless an official JCR file was uploaded. Clearly a proxy — not official JIF.</p>`;
  }

  /** Populate the Step-5 preview of fetched per-journal metrics. */
  function renderJournalIFPreview() {
    const el = $('#ifJournalPreview');
    if (!el) return;
    const a = window.Store.get().analysis;
    if (!a || !a.citations) { el.innerHTML = '<p class="muted" style="padding:10px">No data yet — run the analysis in step 6 first.</p>'; return; }
    el.innerHTML = journalIFTableHtml(a.citations, '');
  }

  function notabilityTag(n) {
    const cls = n === 'Built upon' ? 'independent' : n === 'Mentioned' ? 'unverified' : n === 'Cited' ? '' : '';
    const style = n === 'Built upon' ? 'background:#e4f5ea;color:#1c7a46'
      : n === 'Mentioned' ? 'background:#fff2d6;color:#8a6d00'
      : n === 'Cited' ? 'background:#eef1f6;color:#66707d' : 'background:#f4f6fa;color:#99a';
    return `<span class="tag" style="${style}">${escapeHtml(n || 'Unknown')}</span>`;
  }

  function contextsHtml(citations, filter) {
    const f = (filter || '').trim().toLowerCase();
    const withCtx = citations.filter((c) => (c.contexts && c.contexts.length) || c.notability);
    if (!withCtx.length) {
      return '<p class="muted" style="padding:12px">No citation contexts yet. Open “Citation context &amp; notability” above and click <strong>Fetch citation sentences &amp; notability</strong>.</p>';
    }
    let rows = citations.filter((c) => !f || [c.citingTitle, c.citedPaperTitle, (c.contexts || []).join(' ')].join(' ').toLowerCase().includes(f));
    // Built-upon first, then mentioned, then the rest.
    const rank = { 'Built upon': 0, 'Mentioned': 1, 'Cited': 2, 'Unknown': 3 };
    rows.sort((a, b) => (rank[a.notability] ?? 3) - (rank[b.notability] ?? 3));
    const items = rows.map((c) => {
      const ctx = (c.contexts || []);
      const proxyUrl = window.Contexts.institutionalUrl(c);
      const sentences = ctx.length
        ? `<div class="ctx-quotes">${ctx.slice(0, 5).map((s) => `<blockquote>“${esc(s)}”</blockquote>`).join('')}</div>`
        : `<div class="muted">No sentence extracted by Semantic Scholar${proxyUrl ? ' — open the paper to read it:' : '.'} ${proxyUrl ? `<a href="${escapeHtml(proxyUrl)}" target="_blank" rel="noopener">read full text ↗</a>` : ''}</div>`;
      return `<div class="ctx-card">
        <div class="ctx-head">
          ${notabilityTag(c.notability)}
          <span class="tag ${c.classification}">${c.classification === 'unverified' ? 'Unverified' : c.classification}</span>
          <strong>${esc(c.citingTitle)}</strong>
          <span class="muted">${c.year || ''} · ${esc(c.venue || '')}</span>
        </div>
        <div class="muted" style="font-size:12px">cites your paper: ${esc(c.citedPaperTitle)}</div>
        ${sentences}
        <div class="ctx-foot muted">
          ${c.notabilityReason ? esc(c.notabilityReason) : ''}
          ${(c.intents || []).length ? ` · intent: ${escapeHtml((c.intents || []).join(', '))}` : ''}
          ${c.isInfluential ? ' · <strong>influential (S2)</strong>' : ''}
          ${c.doi ? ` · <a href="${escapeHtml(proxyUrl || ('https://doi.org/' + c.doi))}" target="_blank" rel="noopener">open ↗</a>` : ''}
        </div>
      </div>`;
    }).join('');
    const builtUpon = citations.filter((c) => c.notability === 'Built upon').length;
    return `<p class="muted" style="padding:8px 0"><strong>${builtUpon}</strong> citations classified “built upon”. ${rows.length} shown.
      Sentences &amp; intent from Semantic Scholar.</p><div class="ctx-list">${items}</div>`;
  }

  function renderTable(tab, filter) {
    const p = window.Store.get();
    const a = p.analysis || {};
    const el = $('#resultTable');
    if (!a.citations) { el.innerHTML = '<p class="muted">Run the analysis first.</p>'; return; }
    const f = (filter || '').trim().toLowerCase();
    const match = (c) => !f || [c.citedPaperTitle, c.citingTitle, (c.citingAuthors || []).join(' '), c.venue, c.doi]
      .join(' ').toLowerCase().includes(f);

    if (tab === 'papers') {
      const list = (a.summary.perPaper || []).filter((r) => !f || `${r.title} ${r.year || ''}`.toLowerCase().includes(f));
      const rows = list.map((r) => `<tr>
        <td>${escapeHtml(r.title)}</td><td>${r.year || ''}</td><td>${r.total}</td>
        <td>${r.independent}</td><td>${r.dependent}</td><td>${r.unverified}</td>
        <td>${r.scholarCitedBy == null ? '' : r.scholarCitedBy}</td></tr>`).join('') ||
        '<tr><td colspan="7" class="muted">No matching papers.</td></tr>';
      el.innerHTML = `<table class="data"><thead><tr><th>Cited paper</th><th>Year</th><th>Total</th>
        <th>Independent</th><th>Dependent</th><th>Unverified</th><th>Cited-by</th></tr></thead><tbody>${rows}</tbody></table>`;
      return;
    }
    if (tab === 'impact') {
      const s = a.summary;
      const r = (label, k) => `<tr><td>${label}</td><td>${s.ifBuckets?.[k] || 0}</td><td>${s.independentIfBuckets?.[k] || 0}</td></tr>`;
      el.innerHTML = `<div style="padding:10px">
        <h3>Impact-metric buckets</h3>
        <table class="data"><thead><tr><th>Bucket</th><th>All citations</th><th>Independent citations</th></tr></thead><tbody>
        ${r('metric > 20', '>20')}${r('metric 10–20', '10-20')}${r('metric 5–10', '5-10')}${r('metric < 5', '<5')}${r('unknown', 'unknown')}
        </tbody></table>
        <p class="muted">Source: ${escapeHtml(p.impact?.source || 'none — all Unknown')}.</p>
        <h3 style="margin-top:16px">Fetched impact metric per journal</h3>
        ${journalIFTableHtml(a.citations, f)}</div>`;
      return;
    }
    if (tab === 'contexts') { el.innerHTML = contextsHtml(a.citations, f); return; }

    let list = a.citations.filter(match);
    if (tab !== 'all') list = list.filter((c) => c.classification === tab);
    const head = `<thead><tr><th>My cited paper</th><th>Citing paper</th><th>Citing authors</th><th>Year</th>
      <th>Venue</th><th>DOI</th><th>Source</th><th>Class</th><th>Shared authors</th><th>IF</th><th>Cited-by</th></tr></thead>`;
    el.innerHTML = `<table class="data">${head}<tbody>${list.map(citeRow).join('') ||
      '<tr><td colspan="11" class="muted">No matching citations.</td></tr>'}</tbody></table>
      <p class="muted">${list.length} rows.</p>`;
  }

  window.UI = {
    $, $$, toast, setStep, markStepDone, status, renderVariants, renderAuthorMatches,
    renderPapers, renderCoauthors, pooledCoauthors, renderPreflight, renderDashboard, renderTable,
    renderJournalIFPreview,
  };
})();
