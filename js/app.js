/*
 * app.js — application controller. Wires DOM events to the domain modules,
 * manages the wizard flow, and keeps the Store in sync.
 */
(function () {
  const { $, $$, toast, setStep, markStepDone, status } = window.UI;
  const Store = window.Store;
  const { uid, AppConfig, nowIso } = window.Util;

  /* ---------- rate-limit banner with live countdown ---------- */
  const rl = { retryAt: 0, last: 0, count: 0, firstAt: 0, timer: null };
  window.__rateLimitNotify = (waitMs) => {
    const now = Date.now();
    rl.count++;
    rl.last = now;
    if (!rl.firstAt) rl.firstAt = now;
    rl.retryAt = Math.max(rl.retryAt, now + (waitMs || 3000));
    startRateBanner();
  };
  function startRateBanner() {
    const el = $('#rateBanner'); if (!el) return;
    el.hidden = false;
    if (rl.timer) return;
    const tick = () => {
      const now = Date.now();
      const left = Math.max(0, Math.ceil((rl.retryAt - now) / 1000));
      // Clear the banner once retries have succeeded (no new 429 for 6s).
      if (now - rl.last > 6000 && left === 0) {
        clearInterval(rl.timer); rl.timer = null; el.hidden = true;
        rl.retryAt = 0; rl.count = 0; rl.firstAt = 0;
        toast('✓ Rate limit cleared — resuming normally.');
        return;
      }
      const busyFor = rl.firstAt ? Math.round((now - rl.firstAt) / 1000) : 0;
      const hint = window.Util.AppConfig.mailto && !/example\.com/.test(window.Util.AppConfig.mailto)
        ? '' : ' Tip: add your email (top-right) for OpenAlex\'s higher-limit pool.';
      el.innerHTML = `⏳ <strong>OpenAlex is rate-limiting your requests.</strong> ` +
        `Next automatic retry in <span class="cd">${left}s</span>. ` +
        `The app keeps retrying with backoff — nothing is stuck. ` +
        `Limits usually clear within <strong>1–2 minutes</strong> of pausing` +
        `${busyFor > 90 ? ` (waiting ${busyFor}s — consider switching network/IP for a fresh limit)` : ''}.` +
        hint;
    };
    tick();
    rl.timer = setInterval(tick, 500);
  }

  /* ---------- init ---------- */
  function init() {
    Store.restore();
    const p = Store.get();
    // OpenAlex/Crossref polite pool: a fixed contact address is baked in so
    // users don't need to configure anything.
    AppConfig.mailto = localStorage.getItem('icr_mailto') || 'imd.habiburrahman@gmail.com';
    AppConfig.openAlexApiKey = localStorage.getItem('icr_openalex_key') || '';

    wireTopBar();
    wireFeedback();
    wireStepNav();
    wireImport();
    wireAuthor();
    wirePapers();
    wireAliases();
    wireImpact();
    wireRun();
    wireResults();

    refreshAll();
    setStep(1);
    // Restore step badges if data exists
    if (p.papers.length) { markStepDone(1); }
    if (p.meta.authorConfirmedName) markStepDone(2);
    if (p.analysis) { markStepDone(6); refreshResults(); }
  }

  function refreshAll() {
    window.UI.renderVariants();
    window.UI.renderPapers();
    window.UI.renderCoauthors();
    window.UI.renderPreflight();
  }

  /* ---------- top bar ---------- */
  function wireTopBar() {
    $('#saveProjectBtn').addEventListener('click', () => { Store.saveToFile(); toast('Project downloaded.'); });
    $('#loadProjectInput').addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        await Store.loadFromFile(f);
        refreshAll();
        toast('Project loaded. Re-upload journal metrics if needed.');
        if (Store.get().analysis) { markStepDone(6); refreshResults(); setStep(7); } else setStep(3);
      } catch (err) { toast('Could not load: ' + err.message); }
      e.target.value = '';
    });
    $('#resetBtn').addEventListener('click', () => {
      if (confirm('Reset and discard the current project?')) { Store.reset(); refreshAll(); setStep(1); toast('Reset.'); }
    });
  }

  /* ---------- like & comment bar ---------- */
  // Submissions are delivered to the maintainer's inbox via FormSubmit with a
  // fixed subject prefix "[hacking-citation]" so a single Gmail filter can
  // collect them under their own label. One like per email (per browser),
  // and the sender's email is inside every message for de-duplication.
  const FEEDBACK_ENDPOINT = 'https://formsubmit.co/imd.habiburrahman@gmail.com';

  // Classic HTML form POST into a hidden iframe — exempt from CORS, so it works
  // from any origin without preflight. Fire-and-forget (response unreadable).
  function postViaHiddenForm(fields) {
    return new Promise((resolve) => {
      let frame = document.getElementById('fbFrame');
      if (!frame) {
        frame = document.createElement('iframe');
        frame.name = 'fbFrame'; frame.id = 'fbFrame'; frame.style.display = 'none';
        document.body.appendChild(frame);
      }
      const form = document.createElement('form');
      form.action = FEEDBACK_ENDPOINT; form.method = 'POST';
      form.target = 'fbFrame'; form.style.display = 'none';
      for (const [k, v] of Object.entries(fields)) {
        const inp = document.createElement('input');
        inp.type = 'hidden'; inp.name = k; inp.value = v;
        form.appendChild(inp);
      }
      document.body.appendChild(form);
      form.submit();
      setTimeout(() => { form.remove(); resolve(true); }, 1200);
    });
  }

  function wireFeedback() {
    const bar = $('#feedbackBar'); if (!bar) return;
    const likedEmails = () => { try { return JSON.parse(localStorage.getItem('icr_likes') || '[]'); } catch (e) { return []; } };
    // Restore liked state for this browser.
    if (likedEmails().length) markLiked();

    function markLiked() {
      bar.classList.add('liked');
      $('#fbLikeBtn').disabled = true;
      $('#fbLikeBtn').textContent = '✓ Liked';
      $('#fbStatus').textContent = 'Thanks for the support!';
    }

    $('#fbLikeBtn').addEventListener('click', async () => {
      const name = $('#fbName').value.trim();
      const email = $('#fbEmail').value.trim().toLowerCase();
      const comment = $('#fbComment').value.trim();
      if (!name) return toast('Please enter your name to like.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('Please enter a valid email to like.');
      if (likedEmails().includes(email)) { markLiked(); return toast('This email has already liked — thank you!'); }
      const btn = $('#fbLikeBtn'); btn.disabled = true;
      $('#fbStatus').textContent = 'Sending…';
      try {
        await postViaHiddenForm({
          _subject: `[hacking-citation] 👍 Like from ${name}`,
          _template: 'table',
          _captcha: 'false',
          name, email,
          comment: comment || '(no comment)',
          page: location.href,
          date: new Date().toISOString(),
        });
        localStorage.setItem('icr_likes', JSON.stringify([...likedEmails(), email]));
        markLiked();
        toast('Thanks — your like was sent! 🎉');
      } catch (err) {
        btn.disabled = false;
        $('#fbStatus').textContent = '';
        toast('Could not send right now. Please try again later.');
      }
    });
  }

  /* ---------- step nav ---------- */
  function goStep(n) {
    setStep(n);
    // Refresh the panel we're entering so it reflects the latest state.
    if (String(n) === '2') window.UI.renderVariants();
    else if (String(n) === '3') window.UI.renderPapers();
    else if (String(n) === '4') window.UI.renderCoauthors();
    else if (String(n) === '5') window.UI.renderJournalIFPreview();
    else if (String(n) === '6') window.UI.renderPreflight();
  }
  function wireStepNav() {
    $('#stepNav').addEventListener('click', (e) => {
      const b = e.target.closest('.step'); if (b) goStep(b.dataset.step);
    });
    document.addEventListener('click', (e) => {
      const n = e.target.closest('.next'); if (n) goStep(n.dataset.goto);
    });
  }

  /* ---------- step 1: import ---------- */
  function wireImport() {
    // Restore any saved personal proxy.
    const savedProxy = localStorage.getItem('icr_scholar_proxy') || '';
    if ($('#proxyInput')) $('#proxyInput').value = savedProxy;
    if ($('#profileUrlInput')) $('#profileUrlInput').value = Store.get().meta.scholarProfileUrl || '';

    $('#proxyInput').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      if (v) localStorage.setItem('icr_scholar_proxy', v); else localStorage.removeItem('icr_scholar_proxy');
      toast(v ? 'Personal proxy saved.' : 'Personal proxy cleared.');
    });

    $('#analyzeUrlBtn').addEventListener('click', fetchFromUrl);
    $('#profileUrlInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchFromUrl(); });
    $('#profileUrlInput').addEventListener('input', (e) => {
      const url = e.target.value.trim();
      Store.get().meta.scholarProfileUrl = url; Store.autosave();
      // Keep the "open your profile" helper link pointed at the typed profile.
      const a = $('#openProfileLink');
      if (a && /scholar\.google\./.test(url)) a.href = url;
    });

    // Copy & paste import: the clipboard carries the profile page's HTML, so
    // this route works even when Google blocks all automated fetching.
    const pb = $('#pasteBox');
    pb.addEventListener('paste', (e) => {
      e.preventDefault();
      const html = e.clipboardData ? e.clipboardData.getData('text/html') : '';
      const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
      handlePastedProfile(html, text);
    });

    // Offline fallback: upload saved HTML.
    setupDrop('#scholarDrop', '#scholarFile', handleScholarFile);
    $('#scholarFile').addEventListener('change', (e) => { if (e.target.files[0]) handleScholarFile(e.target.files[0]); });
  }

  async function fetchFromUrl() {
    const url = $('#profileUrlInput').value.trim();
    if (!url) return toast('Paste your Google Scholar profile URL first.');
    const btn = $('#analyzeUrlBtn'); btn.disabled = true;
    status('#importStatus', 'Contacting Google Scholar…');
    try {
      Store.get().meta.scholarProfileUrl = url;
      const parsed = await window.Scholar.fetchProfile(url, (msg) => status('#importStatus', msg));
      ingestParsed(parsed);
      status('#importStatus', `Imported ${parsed.papers.length} publications for “${parsed.profileName || 'this profile'}”.`, 'ok');
    } catch (err) {
      status('#importStatus', err.message, 'err');
      // Point the user at the always-works route.
      const card = $('#pasteCard');
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const box = $('#pasteBox');
        if (box) { box.classList.add('flash'); setTimeout(() => box.classList.remove('flash'), 4000); }
      }
    } finally { btn.disabled = false; }
  }

  /** Import from pasted clipboard content (HTML flavor preferred, text fallback). */
  function handlePastedProfile(html, text) {
    try {
      let parsed = null;
      if (html && /gsc_a_tr/.test(html)) parsed = window.Scholar.parseProfileHtml(html);
      if ((!parsed || !parsed.papers.length) && text) parsed = window.Scholar.parseProfileText(text);
      if (!parsed || !parsed.papers.length) {
        throw new Error('No publications found in the pasted content. On your Scholar profile, click ' +
          '“Show more” until all papers are visible, then select all (Cmd/Ctrl+A), copy (Cmd/Ctrl+C), and paste here again.');
      }
      $('#pasteBox').innerHTML = '';
      ingestParsed(parsed);
      status('#importStatus', `Imported ${parsed.papers.length} publications from your pasted profile.`, 'ok');
      toast(`${parsed.papers.length} publications imported.`);
    } catch (err) { status('#importStatus', err.message, 'err'); }
  }

  async function searchAuthorProfiles() {
    const q = $('#authorSearchInput').value.trim();
    if (!q) return toast('Type your name first.');
    const box = $('#authorSearchResults');
    box.innerHTML = '<p class="muted">Searching OpenAlex…</p>';
    let matches = [];
    let source = 'OpenAlex';
    let oaErr = null;
    try { matches = await window.OpenAlex.searchAuthors(q, 8); }
    catch (err) { oaErr = err; }
    // Automatic fallback: OpenAlex throttled/empty → try Semantic Scholar.
    if (!matches.length) {
      box.innerHTML = `<p class="muted">${oaErr ? 'OpenAlex is rate-limited right now — trying Semantic Scholar instead…' : 'Nothing on OpenAlex — trying Semantic Scholar…'}</p>`;
      try {
        matches = await window.SemanticScholar.searchAuthors(q, 8);
        source = 'Semantic Scholar';
      } catch (e2) { /* both failed */ }
    }
    if (!matches.length) {
      box.innerHTML = `<p class="status err">Both OpenAlex and Semantic Scholar are unavailable right now
        (usually a temporary rate limit — wait a minute or two and search again${oaErr ? '; OpenAlex said: ' + window.Util.escapeHtml(oaErr.message) : ''}).</p>`;
      return;
    }
    box.innerHTML = `<p class="muted">Profiles from <strong>${source}</strong>:</p>` + matches.map((a) => `
      <div class="match">
        <div>
          <strong>${window.Util.escapeHtml(a.name)}</strong>
          <div class="muted">${window.Util.escapeHtml(a.topInstitution || 'affiliation unknown')} ·
            ${a.worksCount || 0} works · ${a.citedByCount || 0} citations
            ${a.orcid ? '· ORCID ' + window.Util.escapeHtml(a.orcid.replace('https://orcid.org/', '')) : ''}</div>
        </div>
        <button class="btn primary" data-action="import-author" data-source="${source}"
          data-id="${window.Util.escapeHtml(a.openalexId || a.s2Id)}" data-name="${window.Util.escapeHtml(a.name)}">This is me — import</button>
      </div>`).join('') +
      '<p class="muted">Not sure which is you? Pick the one matching your affiliation and paper count. ' +
      'If your papers are split across two profiles, import one, then search and import the other — they merge.</p>';
  }

  async function importAuthorWorks(authorId, authorName, source = 'OpenAlex') {
    status('#importStatus', `Importing publications from ${source}…`);
    try {
      const works = source === 'Semantic Scholar'
        ? await window.SemanticScholar.getAuthorPapers(authorId, (n) =>
            status('#importStatus', `Importing publications from Semantic Scholar… ${n}`))
        : await window.OpenAlex.getAuthorWorks(authorId, (n, total) =>
            status('#importStatus', `Importing publications from OpenAlex… ${n}/${total || '?'}`));
      if (!works.length) throw new Error('No works found on that profile.');
      const p = Store.get();
      // Additive merge: skip works already imported (by OpenAlex id or DOI).
      const seen = new Set(p.papers.flatMap((x) => [x.openalexId, x.doi].filter(Boolean)));
      const fresh = works.filter((w) => w && w.title
        && !(w.openalexId && seen.has(w.openalexId)) && !(w.doi && seen.has(w.doi)));
      const newPapers = fresh.map((w) => ({
        id: uid('paper'),
        title: w.title, canonicalTitle: w.title, year: w.year,
        venue: w.venue, issn_l: w.issn_l || null, issn: w.issn || [], publisher: w.publisher || null, type: w.type,
        doi: w.doi, openalexId: w.openalexId || null,
        authors: w.authors, authorsSource: source, authorsVerified: (w.authors || []).length > 0,
        resolveStatus: (w.authors || []).length && w.openalexId ? 'resolved' : 'pending',
        scholarAuthors: '', scholarCitedBy: w.citedByCount, scholarUrl: null,
        sourceUrl: w.sourceUrl || (w.doi ? `https://doi.org/${w.doi}` : null),
        candidates: [], include: true, manual: false,
      }));
      newPapers.sort((a, b) => (b.scholarCitedBy || 0) - (a.scholarCitedBy || 0));
      p.papers = p.papers.concat(newPapers);
      p.meta.authorConfirmedName = p.meta.authorConfirmedName || authorName || '';
      if (source === 'OpenAlex') p.meta.openalexAuthorId = authorId;
      p.meta.scholarImportedAt = nowIso();
      const variants = new Set(p.meta.authorNameVariants || []);
      window.Scholar.nameVariants(authorName).forEach((v) => variants.add(v));
      p.meta.authorNameVariants = [...variants];
      Store.log('import', `Imported ${newPapers.length} works from ${source} profile ${authorId}`);
      Store.autosave();
      markStepDone(1);
      refreshAll();
      if (source === 'Semantic Scholar') {
        status('#importStatus', `Imported ${newPapers.length} publications for “${authorName}” from Semantic Scholar. ` +
          'They will be linked to OpenAlex (needed for citation analysis) by the resolve step — it runs automatically and retries once rate limits clear.', 'ok');
        setStep(3);
        await autoResolve(); // DOI → OpenAlex linking; retries handle throttling
      } else {
        markStepDone(3);
        status('#importStatus', `Imported ${newPapers.length} publications for “${authorName}” — author lists already verified. Review them in step 3.`, 'ok');
        toast(`${newPapers.length} publications imported with verified author lists.`);
        setStep(3);
      }
    } catch (err) { status('#importStatus', err.message, 'err'); }
  }

  async function handleScholarFile(file) {
    status('#importStatus', 'Parsing saved Scholar page…');
    try {
      const text = await file.text();
      const parsed = window.Scholar.parseProfileHtml(text);
      if (!parsed.papers.length) throw new Error('No publications found in that file. Did you save the full profile page with all papers loaded?');
      const urlInput = $('#profileUrlInput').value.trim();
      Store.get().meta.scholarProfileUrl = urlInput || (parsed.scholarUserId ? `https://scholar.google.com/citations?user=${parsed.scholarUserId}` : '');
      ingestParsed(parsed);
      status('#importStatus', `Imported ${parsed.papers.length} papers for “${parsed.profileName}”.`, 'ok');
    } catch (err) { status('#importStatus', err.message, 'err'); }
  }

  async function ingestParsed(parsed) {
    const p = Store.get();
    p.meta.authorConfirmedName = p.meta.authorConfirmedName || parsed.profileName || '';
    p.meta.affiliation = parsed.affiliation || '';
    p.meta.scholarImportedAt = nowIso();
    const variants = new Set(p.meta.authorNameVariants || []);
    window.Scholar.nameVariants(parsed.profileName).forEach((v) => variants.add(v));
    p.meta.authorNameVariants = [...variants];
    p.papers = window.Scholar.toProjectPapers(parsed);
    Store.log('import', `Imported ${p.papers.length} papers from Google Scholar`);
    Store.autosave();
    markStepDone(1);
    refreshAll();
    setStep(3);
    // Auto-resolve verified author lists from OpenAlex so every later step is
    // populated without the user having to trigger it manually.
    await autoResolve();
  }

  async function autoResolve() {
    const p = Store.get();
    const targets = p.papers.filter((x) => x.include && x.resolveStatus !== 'resolved');
    if (!targets.length) { markStepDone(3); return; }
    const wrap = $('#resolveBarWrap'); if (wrap) wrap.style.display = 'block';
    const bar = $('#resolveBar');
    const setProg = (t) => {
      status('#importStatus', t, 'ok');
      if ($('#resolveProgress')) $('#resolveProgress').textContent = t;
    };
    const drive = (done, total, label) => {
      if (bar) bar.style.width = Math.round((done / (total || 1)) * 100) + '%';
      setProg(`${label || 'Verifying author lists from OpenAlex'} (${done}/${total})…`);
      if (done % 4 === 0 || done === total) window.UI.renderPapers();
    };
    setProg(`Verifying author lists from OpenAlex (0/${targets.length})…`);
    await window.Resolver.resolveAll(targets, (d, t) => drive(d, t));
    // Extra passes: retry any that failed or came back empty (usually transient
    // rate-limits during the burst). Up to 3 gentle passes with a pause between,
    // so throttling self-heals without the user clicking Retry repeatedly.
    for (let pass = 1; pass <= 3; pass++) {
      const retry = p.papers.filter((x) => x.include && (x.resolveStatus === 'error' || x.resolveStatus === 'unresolved'));
      if (!retry.length) break;
      setProg(`Retry pass ${pass}: re-resolving ${retry.length} paper(s) (waiting out rate limits)…`);
      await window.Util.sleep(2500);
      await window.Resolver.resolveAll(retry, (done, total) => {
        setProg(`Retry pass ${pass}: ${done}/${total}…`);
        if (done === total) window.UI.renderPapers();
      });
    }
    const ok = p.papers.filter((x) => x.include && x.authorsVerified && x.openalexId).length;
    Store.log('resolve', `Auto-resolved ${targets.length} papers (${ok} with verified authors + OpenAlex id)`);
    Store.autosave();
    window.UI.renderPapers();
    window.UI.renderCoauthors();
    window.UI.renderPreflight();
    markStepDone(3);
    setProg(`Done — ${ok}/${p.papers.filter((x) => x.include).length} papers resolved with verified author lists. Review below.`);
    toast(`${ok} papers resolved. Review, then continue to coauthors.`);
  }

  function setupDrop(dropSel, inputSel, onFile) {
    const drop = $(dropSel);
    drop.addEventListener('click', () => $(inputSel).click());
    ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
    drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) onFile(f); });
  }

  /* ---------- step 2: author ---------- */
  function wireAuthor() {
    $('#authorName').addEventListener('change', (e) => {
      Store.get().meta.authorConfirmedName = e.target.value.trim();
      Store.autosave(); markStepDone(2, !!e.target.value.trim());
    });
    $('#addVariantBtn').addEventListener('click', () => {
      const v = $('#newVariant').value.trim(); if (!v) return;
      Store.get().meta.authorNameVariants.push(v); $('#newVariant').value = '';
      Store.autosave(); window.UI.renderVariants();
    });
    $('#variantList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-action="del-variant"]'); if (!b) return;
      Store.get().meta.authorNameVariants.splice(+b.dataset.i, 1);
      Store.autosave(); window.UI.renderVariants();
    });
    $('#findAuthorsBtn').addEventListener('click', async () => {
      const name = $('#authorName').value.trim() || Store.get().meta.authorConfirmedName;
      if (!name) return toast('Enter your name first.');
      $('#authorMatches').innerHTML = '<p class="muted">Searching OpenAlex…</p>';
      try { window.UI.renderAuthorMatches(await window.OpenAlex.searchAuthors(name)); }
      catch (err) { $('#authorMatches').innerHTML = `<p class="status err">${err.message}</p>`; }
    });
    $('#authorMatches').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-action="use-author-variants"]'); if (!b) return;
      const matches = await window.OpenAlex.searchAuthors($('#authorName').value.trim());
      const m = matches.find((x) => x.openalexId === b.dataset.id);
      if (!m) return;
      const set = new Set(Store.get().meta.authorNameVariants);
      set.add(m.name); (m.altNames || []).forEach((n) => set.add(n));
      Store.get().meta.authorNameVariants = [...set];
      Store.autosave(); window.UI.renderVariants(); toast('Added name forms.');
    });
  }

  /* ---------- step 3: papers ---------- */
  function wirePapers() {
    $('#resolveBtn').addEventListener('click', async () => {
      const p = Store.get();
      const targets = p.papers.filter((x) => x.include && x.resolveStatus !== 'resolved');
      if (!targets.length) return toast('All included papers already resolved.');
      $('#resolveBtn').disabled = true;
      const wrap = $('#resolveBarWrap'); if (wrap) wrap.style.display = 'block';
      const bar = $('#resolveBar');
      const drive = (done, total) => {
        if (bar) bar.style.width = Math.round((done / (total || 1)) * 100) + '%';
        $('#resolveProgress').textContent = `Resolving ${done}/${total}…`;
        if (done % 3 === 0 || done === total) window.UI.renderPapers();
      };
      await window.Resolver.resolveAll(targets, drive);
      for (let pass = 1; pass <= 3; pass++) {
        const retry = p.papers.filter((x) => x.include && (x.resolveStatus === 'error' || x.resolveStatus === 'unresolved'));
        if (!retry.length) break;
        $('#resolveProgress').textContent = `Retry pass ${pass}: ${retry.length} left…`;
        await window.Util.sleep(2500);
        await window.Resolver.resolveAll(retry, drive);
      }
      Store.log('resolve', `Resolved ${targets.length} papers against OpenAlex/Crossref`);
      Store.autosave();
      window.UI.renderPapers(); window.UI.renderCoauthors();
      const ok = p.papers.filter((x) => x.include && x.authorsVerified && x.openalexId).length;
      $('#resolveProgress').textContent = `Done — ${ok} resolved.`;
      $('#resolveBtn').disabled = false;
      markStepDone(3);
    });

    $('#addManualBtn').addEventListener('click', async () => {
      const doi = prompt('Add a missing paper.\n\nEnter its DOI (preferred). Leave blank to search by title:');
      if (doi === null) return;
      let title = '', year = null;
      if (!doi.trim()) {
        title = prompt('Enter the paper title:') || '';
        if (!title.trim()) return;
        const y = prompt('Publication year (optional):') || '';
        year = y.trim() ? parseInt(y, 10) : null;
      }
      toast('Resolving added paper…');
      const paper = await window.Resolver.resolveManual({ doi: doi.trim(), title, year });
      Store.get().papers.push(paper);
      Store.log('add-paper', `Manually added: ${paper.canonicalTitle || paper.title || doi}`);
      Store.autosave(); window.UI.renderPapers();
      toast(paper.authorsVerified ? 'Added & resolved.' : 'Added, but could not verify authors — please review.');
    });

    $('#paperList').addEventListener('click', async (e) => {
      const t = e.target.closest('[data-action]'); if (!t) return;
      const id = t.dataset.id;
      const p = Store.get();
      const paper = p.papers.find((x) => x.id === id);
      const action = t.dataset.action;
      if (action === 'remove-paper') {
        if (!confirm('Remove this paper from your list?')) return;
        p.papers = p.papers.filter((x) => x.id !== id);
        Store.log('remove-paper', `Removed: ${paper && (paper.canonicalTitle || paper.title)}`);
        Store.autosave(); window.UI.renderPapers(); window.UI.renderCoauthors();
      } else if (action === 'choose-cand') {
        window.Resolver.chooseCandidate(paper, paper.candidates[+t.dataset.ci]);
        paper.candidates = [];
        Store.log('choose-candidate', `Set match for: ${paper.canonicalTitle || paper.title}`);
        Store.autosave(); window.UI.renderPapers(); window.UI.renderCoauthors();
      } else if (action === 'edit-authors') {
        const current = (paper.authors || []).map((a) => a.name).join('; ');
        const val = prompt('Edit the verified author list (separate names with “;”).\n\nOnly change this if you know the correct list — it affects independence classification.', current);
        if (val === null) return;
        paper.authors = val.split(';').map((s) => s.trim()).filter(Boolean).map((name) => ({ name }));
        paper.authorsVerified = paper.authors.length > 0;
        paper.authorsSource = (paper.authorsSource || 'OpenAlex') + ' + manual edit';
        Store.log('edit-authors', `Edited authors for: ${paper.canonicalTitle || paper.title}`);
        Store.autosave(); window.UI.renderPapers(); window.UI.renderCoauthors();
      }
    });

    $('#paperList').addEventListener('change', (e) => {
      const t = e.target.closest('[data-action="toggle-include"]'); if (!t) return;
      const paper = Store.get().papers.find((x) => x.id === t.dataset.id);
      paper.include = t.checked;
      Store.autosave();
      e.target.closest('.paper').classList.toggle('excluded', !t.checked);
      window.UI.renderCoauthors();
    });
  }

  /* ---------- step 4: aliases ---------- */
  function wireAliases() {
    $('#newAliasBtn').addEventListener('click', () => addAliasGroup([]));
    $('#autoClusterBtn').addEventListener('click', () => {
      const clusters = window.UI.pooledCoauthors().filter((c) => c.variants.length > 1);
      if (!clusters.length) return toast('No obvious multi-form names to merge.');
      const p = Store.get();
      clusters.forEach((c) => {
        const exists = (p.aliases || []).some((g) => g.names.some((n) => c.variants.includes(n)));
        if (!exists) p.aliases.push({ id: uid('alias'), label: c.rep, names: [...c.variants] });
      });
      Store.log('auto-alias', `Auto-created ${clusters.length} alias suggestion(s)`);
      Store.autosave(); window.UI.renderCoauthors();
      toast(`Suggested ${clusters.length} merge group(s). Review them.`);
    });

    const groupsEl = $('#aliasGroups');
    groupsEl.addEventListener('click', (e) => {
      const t = e.target.closest('[data-action]'); if (!t) return;
      const p = Store.get();
      const gid = t.dataset.id;
      const g = p.aliases.find((x) => x.id === gid);
      if (t.dataset.action === 'del-alias') { p.aliases = p.aliases.filter((x) => x.id !== gid); }
      else if (t.dataset.action === 'del-alias-name') { g.names.splice(+t.dataset.i, 1); }
      else if (t.dataset.action === 'add-alias-name') {
        const inp = groupsEl.querySelector(`[data-alias-input="${gid}"]`);
        if (inp && inp.value.trim()) { g.names.push(inp.value.trim()); if (!g.label) g.label = inp.value.trim(); }
      }
      Store.autosave(); window.UI.renderCoauthors();
    });

    // Drag names from pool onto a group
    $('#coauthorPool').addEventListener('dragstart', (e) => {
      const item = e.target.closest('.coauthor, .chip');
      if (item) e.dataTransfer.setData('text/plain', item.dataset.name);
    });
    $('#coauthorPool').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-action="add-to-new-alias"]');
      if (b) { addAliasGroup([b.dataset.name]); return; }
      const d = e.target.closest('[data-action="del-coauthor"]');
      if (d) {
        const proj = Store.get();
        proj.ignoredCoauthors = proj.ignoredCoauthors || [];
        if (!proj.ignoredCoauthors.includes(d.dataset.key)) proj.ignoredCoauthors.push(d.dataset.key);
        Store.autosave(); window.UI.renderCoauthors();
        toast('Removed from coauthor list.');
        return;
      }
      const r = e.target.closest('[data-action="resolve-now"]');
      if (r) {
        r.disabled = true;
        const prog = $('#poolResolveProgress');
        const wrap = $('#poolResolveBarWrap'); if (wrap) wrap.style.display = 'block';
        const bar = $('#poolResolveBar');
        const targets = Store.get().papers.filter((x) => x.include && x.resolveStatus !== 'resolved');
        const drive = (done, total) => {
          if (bar) bar.style.width = Math.round((done / (total || 1)) * 100) + '%';
          if (prog) prog.textContent = `Resolving ${done}/${total} author lists from OpenAlex…`;
        };
        await window.Resolver.resolveAll(targets, drive);
        // Gentle retry passes for any that hit rate limits.
        for (let pass = 1; pass <= 3; pass++) {
          const retry = Store.get().papers.filter((x) => x.include && (x.resolveStatus === 'error' || x.resolveStatus === 'unresolved'));
          if (!retry.length) break;
          if (prog) prog.textContent = `Retry pass ${pass}: ${retry.length} left (waiting out rate limits)…`;
          await window.Util.sleep(2500);
          await window.Resolver.resolveAll(retry, drive);
        }
        Store.log('resolve', `Resolved papers from coauthors step`);
        Store.autosave();
        window.UI.renderPapers();
        window.UI.renderCoauthors();
        toast('Author lists fetched. Coauthors are listed below.');
      }
    });
    groupsEl.addEventListener('dragover', (e) => { const g = e.target.closest('.alias-group'); if (g) { e.preventDefault(); g.classList.add('drop-target'); } });
    groupsEl.addEventListener('dragleave', (e) => { const g = e.target.closest('.alias-group'); if (g) g.classList.remove('drop-target'); });
    groupsEl.addEventListener('drop', (e) => {
      const g = e.target.closest('.alias-group'); if (!g) return;
      e.preventDefault(); g.classList.remove('drop-target');
      const name = e.dataTransfer.getData('text/plain'); if (!name) return;
      const group = Store.get().aliases.find((x) => x.id === g.dataset.id);
      if (group && !group.names.includes(name)) { group.names.push(name); Store.autosave(); window.UI.renderCoauthors(); }
    });
  }

  function addAliasGroup(names) {
    Store.get().aliases.push({ id: uid('alias'), label: names[0] || 'New group', names: names.slice() });
    Store.autosave(); window.UI.renderCoauthors();
  }

  /* ---------- step 5: impact ---------- */
  function wireImpact() {
    setupDrop('#ifDrop', '#ifFile', handleIfFile);
    $('#ifFile').addEventListener('change', (e) => { if (e.target.files[0]) handleIfFile(e.target.files[0]); });
  }
  async function handleIfFile(file) {
    status('#ifStatus', 'Parsing metrics file…');
    try {
      const label = $('#ifSource').value.trim() || file.name;
      const idx = await window.Impact.parseFile(file, label);
      Store.setImpactIndex(idx, label);
      Store.log('impact-upload', `Loaded journal metrics: ${label} (${idx.count} rows with a metric)`);
      status('#ifStatus', `Loaded ${idx.count} journals from “${label}”. ISSNs: ${idx.byIssn.size}, names: ${idx.byName.size}.`, 'ok');
      window.UI.renderPreflight();
    } catch (err) { status('#ifStatus', err.message, 'err'); }
  }

  /* ---------- step 6: run ---------- */
  function wireRun() {
    $('#runBtn').addEventListener('click', runAnalysis);
    $('#preflight').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-action="retry-unresolved"]'); if (!b) return;
      b.disabled = true;
      const prog = $('#preflightRetry');
      const targets = Store.get().papers.filter((x) => x.include && !(x.authorsVerified && x.openalexId));
      await window.Resolver.resolveAll(targets, (done, total) => { if (prog) prog.textContent = ` Retrying ${done}/${total}…`; });
      Store.autosave();
      window.UI.renderPapers(); window.UI.renderCoauthors(); window.UI.renderPreflight();
      toast('Retried. Check how many are now ready.');
    });
  }
  async function runAnalysis() {
    const p = Store.get();
    const ready = p.papers.filter((x) => x.include && x.authorsVerified && x.openalexId);
    if (!ready.length) return toast('No resolved papers with an OpenAlex id to analyze. Resolve papers in step 3 first.');
    const box = $('#runProgress'); box.hidden = false;
    $('#runBtn').disabled = true;
    const useS2 = $('#useS2').checked;
    const autoImpact = $('#autoImpact') ? $('#autoImpact').checked : true;
    const setBar = (pctv, label) => { $('#runBar').style.width = pctv + '%'; $('#runLabel').textContent = label; };
    try {
      const result = await window.Independence.analyze(p, {
        useS2, autoImpact, impactIndex: Store.getImpactIndex(),
        onProgress: (phase, done, total, label) => {
          if (phase === 'paper') setBar(Math.round((done / (total || 1)) * 100), `Paper ${done + 1}/${total}: ${label || ''}`);
          else if (phase === 'citing') $('#runLabel').textContent = `Fetching citing papers (${done}/${total || '?'}) for “${(label || '').slice(0, 60)}”`;
          else if (phase === 'impact') { setBar(100, `Fetching journal impact metrics (${done}/${total})…`); }
        },
      });
      result.usedS2 = useS2;
      // If auto-IF built a proxy index, keep it so exports/reclassify reuse it.
      if (!Store.getImpactIndex() && result.impactIndexUsed) {
        Store.setImpactIndex(result.impactIndexUsed, result.impactIndexUsed.source);
      }
      p.analysis = result;
      Store.log('analyze', `Analyzed ${result.analyzedPaperCount} papers → ${result.summary.totalCitations} citations (${result.summary.totalIndependent} independent)`);
      Store.autosave();
      setBar(100, `Done: ${result.summary.totalCitations} citations, ${result.summary.totalIndependent} independent.`);
      markStepDone(6);
      refreshResults();
      setStep(7);
      toast('Analysis complete.');
    } catch (err) {
      $('#runLabel').textContent = 'Error: ' + err.message;
      toast('Analysis error: ' + err.message);
    } finally { $('#runBtn').disabled = false; }
  }

  /* ---------- step 7: results ---------- */
  let currentTab = 'all';
  function wireResults() {
    $('#dlCsv').addEventListener('click', () => window.Exports.exportCsv(Store.get()));
    $('#dlXlsx').addEventListener('click', () => window.Exports.exportExcel(Store.get()));
    $('#dlPdf').addEventListener('click', () => window.Exports.exportPdf(Store.get()));
    $('#reanalyzeBtn').addEventListener('click', () => { setStep(6); });
    $('#reclassifyBtn').addEventListener('click', () => {
      const p = Store.get();
      if (!p.analysis) return toast('Run the analysis first.');
      const r = window.Independence.reclassify(p, p.analysis.citations, Store.getImpactIndex());
      p.analysis.citations = r.citations; p.analysis.perPaper = r.perPaper;
      p.analysis.summary = r.summary; p.analysis.reclassifiedAt = r.runAt;
      Store.log('reclassify', 'Reclassified citations after edits (no refetch)');
      Store.autosave(); refreshResults();
      toast('Reclassified with current aliases / author lists.');
    });
    // Semantic Scholar key + institutional proxy (persisted in localStorage).
    const s2 = $('#s2KeyInput'); if (s2) {
      s2.value = localStorage.getItem('icr_s2_key') || '';
      AppConfig.s2ApiKey = s2.value;
      s2.addEventListener('change', (e) => {
        AppConfig.s2ApiKey = e.target.value.trim();
        localStorage.setItem('icr_s2_key', AppConfig.s2ApiKey);
        toast(AppConfig.s2ApiKey ? 'Semantic Scholar key saved.' : 'Key cleared.');
      });
    }
    const px = $('#proxyPrefixInput'); if (px) {
      px.value = localStorage.getItem('icr_inst_proxy') || '';
      AppConfig.institutionalProxy = px.value;
      px.addEventListener('change', (e) => {
        AppConfig.institutionalProxy = e.target.value.trim();
        localStorage.setItem('icr_inst_proxy', AppConfig.institutionalProxy);
        toast('Institutional proxy saved. Full-text links will use it.');
        refreshResults();
      });
    }
    $('#fetchContextsBtn').addEventListener('click', async () => {
      const p = Store.get();
      if (!p.analysis || !p.analysis.citations) return toast('Run the analysis first (step 6).');
      const btn = $('#fetchContextsBtn'); btn.disabled = true;
      const prog = $('#contextProgress');
      try {
        const stats = await window.Contexts.enrich(p, (phase, done, total, label) => {
          if (phase === 'paper') prog.textContent = `Fetching contexts: paper ${done + 1}/${total} — ${(label || '').slice(0, 50)}…`;
          else if (phase === 'ctx') prog.textContent = `  …${done} citing sentences so far`;
        });
        Store.log('contexts', `Fetched citation contexts (${stats.matched} matched, ${stats.withContext} with sentences)`);
        Store.autosave();
        prog.textContent = `Done — ${stats.matched} citations enriched, ${stats.withContext} with citing sentences.`;
        currentTab = 'contexts';
        $$('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'contexts'));
        refreshResults();
        toast('Citation contexts added. See the “Citation contexts” tab.');
      } catch (err) { prog.textContent = 'Error: ' + err.message; toast(err.message); }
      finally { btn.disabled = false; }
    });

    $('#resultTabs').addEventListener('click', (e) => {
      const t = e.target.closest('.tab'); if (!t) return;
      currentTab = t.dataset.tab;
      $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
      window.UI.renderTable(currentTab, $('#tableSearch').value);
    });
    $('#tableSearch').addEventListener('input', (e) => window.UI.renderTable(currentTab, e.target.value));
  }
  function refreshResults() {
    window.UI.renderDashboard();
    window.UI.renderTable(currentTab, $('#tableSearch') ? $('#tableSearch').value : '');
    window.UI.renderJournalIFPreview();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
