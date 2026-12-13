/*
 * app.js — application controller. Wires DOM events to the domain modules,
 * manages the wizard flow, and keeps the Store in sync.
 */
(function () {
  const { $, $$, toast, setStep, markStepDone, status } = window.UI;
  const Store = window.Store;
  const { uid, AppConfig, nowIso, fmtInt, debounce, counted, ready } = window.Util;

  // Settings live in localStorage, which a browser can refuse (private mode, blocked storage).
  const setting = (k) => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const saveSetting = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* the setting lasts for this visit */ } };

  // A new paper list (import, reset, loaded project) makes a running lookup or analysis
  // out of date: its result is dropped when `epoch` changed while it ran.
  let epoch = 0;
  // Edits of the paper list or the aliases after an analysis: the results are counted
  // again from the stored records when step 7 opens.
  let resultsStale = false;
  const touched = () => { if (Store.get().analysis) resultsStale = true; };

  /* ---------- anonymous usage events (GoatCounter) ---------- */
  // Counts milestones only — no personal data, no cookies. Fails silently if
  // the analytics script is blocked or absent.
  function track(path) {
    try {
      if (window.goatcounter && window.goatcounter.count) {
        window.goatcounter.count({ path, title: path, event: true });
      }
    } catch (e) { /* never interfere with the app */ }
  }

  /*
   * Live counts in the like bar, read from the public GoatCounter counter of this site.
   * The line stays hidden when the counter does not answer, for example while the site
   * setting "allow using the visitor counter" is off.
   */
  const COUNTER = 'https://opensci.goatcounter.com/counter/';
  async function showCounts() {
    const box = document.getElementById('liveCounts');
    if (!box) return;
    const read = (path) => fetch(COUNTER + encodeURIComponent(path) + '.json', { cache: 'no-store' })
      // A path with no event yet answers 404 with a count of 0.
      .then((r) => (r.ok || r.status === 404 ? r.json() : null))
      .then((d) => { const n = d && parseInt(String(d.count).replace(/[^0-9]/g, ''), 10); return Number.isFinite(n) ? n : null; })
      .catch(() => null);
    const [visits, likes, comments, reports] = await Promise.all(
      ['TOTAL', 'like-submitted', 'comment-submitted', 'analysis-completed'].map(read));
    const parts = [];
    if (visits !== null) parts.push(plural(visits, 'visit'));
    if (likes !== null) parts.push(plural(likes, 'like'));
    if (comments !== null) parts.push(plural(comments, 'comment'));
    if (reports !== null) parts.push(plural(reports, 'report') + ' made');
    box.textContent = parts.join(' · ');
    box.hidden = !parts.length;
  }
  function plural(n, word) { return `${fmtInt(n)} ${word}${n === 1 ? '' : 's'}`; }

  /* ---------- waiting banner with live countdown ---------- */
  const rl = { retryAt: 0, last: 0, reason: '', timer: null };
  window.__rateLimitNotify = (waitMs, reason) => {
    const now = Date.now();
    rl.last = now;
    rl.reason = reason || '';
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
      // Hide the banner once the retries have gone through (no new wait for 6 s).
      if (now - rl.last > 6000 && left === 0) {
        clearInterval(rl.timer); rl.timer = null; el.hidden = true;
        rl.retryAt = 0;
        return;
      }
      const why = rl.reason === 'first_dollar'
        ? 'OpenAlex paces a new API key during its first hour of use.'
        : 'OpenAlex asked the app to slow down.';
      el.innerHTML = `<strong>${why}</strong> The next request goes out in <span class="cd">${left} s</span>. ` +
        'The run continues by itself and nothing is lost.';
    };
    tick();
    rl.timer = setInterval(tick, 500);
  }

  /* ---------- OpenAlex key and daily allowance ---------- */
  window.__budgetUpdate = debounce(() => {
    const el = $('#oaBudget');
    if (el) el.textContent = window.UI.budgetLine();
  }, 300);

  function wireKey() {
    const input = $('#oaKeyInput'); if (!input) return;
    input.value = AppConfig.openAlexApiKey || '';
    const check = async () => {
      const out = $('#oaKeyStatus');
      if (!AppConfig.openAlexApiKey) { status('#oaKeyStatus', ''); return; }
      status('#oaKeyStatus', 'Checking the key with OpenAlex');
      try {
        const res = await window.Util.fetchJSON(
          `${AppConfig.openAlexBase}/rate-limit?api_key=${encodeURIComponent(AppConfig.openAlexApiKey)}`,
          { retries: 1, bypassCircuit: true, quick: true });
        const r = (res && res.rate_limit) || {};
        const left = Math.round((r.daily_remaining_usd || 0) * 10000);
        const all = Math.round((r.daily_budget_usd || 0) * 10000);
        Object.assign(window.Util.oaBudget, { remaining: left, limit: all, spent: left <= 0,
          resetAt: Date.now() + (r.resets_in_seconds || 0) * 1000 });
        status('#oaKeyStatus', `Key accepted. ${fmtInt(left)} of ${fmtInt(all)} calls left today.`, 'ok');
        window.__budgetUpdate();
      } catch (err) { if (out) status('#oaKeyStatus', err.message, 'err'); }
      window.UI.renderPreflight();
    };
    input.addEventListener('change', () => {
      AppConfig.openAlexApiKey = input.value.trim();
      saveSetting('icr_openalex_key', AppConfig.openAlexApiKey);
      Object.assign(window.Util.oaBudget, { remaining: null, limit: null, spent: false });
      window.__budgetUpdate();
      if (!AppConfig.openAlexApiKey) { toast('Key removed.'); window.UI.renderPreflight(); }
      check();
    });
    if (AppConfig.openAlexApiKey) check();
  }

  /* ---------- init ---------- */
  async function init() {
    await Store.restore();
    const p = Store.get();
    // OpenAlex/Crossref polite pool: a fixed contact address is baked in so
    // users don't need to configure anything.
    AppConfig.mailto = setting('icr_mailto') || 'imd.habiburrahman@gmail.com';
    AppConfig.openAlexApiKey = setting('icr_openalex_key');

    wireTopBar();
    wireKey();
    wireFeedback();
    showCounts();
    wireStepNav();
    wireImport();
    wireAuthor();
    wirePapers();
    wireAliases();
    wireImpact();
    wireRun();
    wireResults();

    refreshAll();
    // Restore step badges if data exists
    if (p.papers.length) { markStepDone(1); }
    if (p.meta.authorConfirmedName) markStepDone(2);
    if (p.analysis) {
      // A result saved before several profile entries of one paper were joined counts
      // their citations more than once; the extra records are removed here.
      repairAnalysis();
      markStepDone(6); refreshResults();
    }
    // A saved analysis opens on its results, so a long run is found again at once.
    setStep(p.analysis ? 7 : 1);
    if (!p.meta.sample && p.meta.authorConfirmedName) savedName = p.meta.authorConfirmedName;
    showSampleNote();
    // "?sample" in the address opens the sample report. A project of the visitor that is
    // stored in this browser is replaced only after a yes, and the address loses "?sample",
    // so a reload shows the visitor's own project again.
    if (/[?&]sample\b/.test(location.search) && !p.meta.sample) {
      history.replaceState(null, '', location.pathname + location.search.replace(/[?&]sample\b(=[^&]*)?/, '').replace(/^&/, '?') + location.hash);
      openSample();
    }
    // Publications sent by the Scholar button arrive after "#scholar=".
    if (/^#scholar=/.test(location.hash)) importFromButton(location.hash.slice(9));
    // Write pending changes when the tab is hidden or closed.
    document.addEventListener('visibilitychange', () => { if (document.hidden) Store.flush(); });
    window.addEventListener('pagehide', () => Store.flush());
  }

  /**
   * A saved result is counted again from its records when it needs it: a result saved
   * before several profile entries of one paper were joined, one that holds citations
   * of a paper that is no longer counted, or a file without its summary.
   */
  function repairAnalysis() {
    const p = Store.get();
    if (!p.analysis) return;
    window.Resolver.linkDuplicates(p.papers);
    const byId = new Map(p.papers.map((x) => [x.id, x]));
    const stray = (p.analysis.citations || []).some((c) => !counted(byId.get(c.citedPaperId)));
    if (stray || !p.analysis.summary) reclassifyNow(true);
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
        openLoaded();
        showSampleNote();
        toast('Project loaded. Re-upload journal metrics if needed.');
      } catch (err) { toast('Could not load: ' + err.message); }
      e.target.value = '';
    });
    $('#resetBtn').addEventListener('click', () => {
      if (!confirm('Reset and discard the current project?')) return;
      resetProject();
    });
    $('#savedNoteBtn').addEventListener('click', () => {
      if (!confirm(`Remove the saved project of “${savedName}” from this browser?`)) return;
      resetProject();
    });
  }

  function resetProject() {
    epoch++; resultsStale = false;
    Store.reset();
    showSampleNote();
    for (let i = 1; i <= 7; i++) markStepDone(i, false);
    ['#dashboard', '#resultTable', '#authorMatches'].forEach((s) => { const el = $(s); if (el) el.innerHTML = ''; });
    status('#importStatus', '');
    status('#ifStatus', '');
    if ($('#runProgress')) $('#runProgress').hidden = true;
    if ($('#resolveProgress')) $('#resolveProgress').textContent = '';
    if ($('#resolveBarWrap')) $('#resolveBarWrap').style.display = 'none';
    window.UI.renderJournalIFPreview();
    refreshAll();
    setStep(1);
    toast('Reset.');
  }

  /** Show a project that was just loaded: the results when it has an analysis, the paper list otherwise. */
  function openLoaded() {
    epoch++; resultsStale = false;
    const p = Store.get();
    for (let i = 1; i <= 7; i++) markStepDone(i, false);
    if (p.papers.length) markStepDone(1);
    if (p.meta.authorConfirmedName) markStepDone(2);
    if (p.papers.some(ready)) markStepDone(3);
    refreshAll();
    if (p.analysis) { repairAnalysis(); markStepDone(6); refreshResults(); setStep(7); }
    else { ['#dashboard', '#resultTable'].forEach((s) => { const el = $(s); if (el) el.innerHTML = ''; }); setStep(p.papers.length ? 3 : 1); }
  }

  /* ---------- like & comment bar ---------- */
  // Submissions are delivered to the maintainer's inbox via FormSubmit with a
  // fixed subject prefix "[hacking-citation]" so a single Gmail filter can
  // collect them under their own label. One like per email (per browser),
  // and the sender's email is inside every message for de-duplication.
  // Web3Forms: browser-native form delivery to the maintainer's inbox.
  // The access key is public by design (it can only send mail to the owner).
  const WEB3FORMS_KEY = 'acde1bdb-8454-4ed1-a671-506b6a4a6cc5';
  const FEEDBACK_ENDPOINT = 'https://api.web3forms.com/submit';

  function wireFeedback() {
    const bar = $('#feedbackBar'); if (!bar) return;
    const likedEmails = () => { try { return JSON.parse(localStorage.getItem('icr_likes') || '[]'); } catch (e) { return []; } };
    // Restore liked state for this browser.
    if (likedEmails().length) markLiked();

    function markLiked() {
      bar.classList.add('liked');
      $('#fbLikeBtn').disabled = true;
      $('#fbLikeBtn').textContent = 'Liked';
      $('#fbStatus').textContent = 'Thanks for the support!';
    }

    $('#fbLikeBtn').addEventListener('click', async () => {
      const name = $('#fbName').value.trim();
      const email = $('#fbEmail').value.trim().toLowerCase();
      const comment = $('#fbComment').value.trim();
      if (!name) return toast('Please enter your name to like.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('Please enter a valid email to like.');
      if (likedEmails().includes(email)) { markLiked(); return toast('This email has already liked. Thank you!'); }
      const btn = $('#fbLikeBtn'); btn.disabled = true;
      $('#fbStatus').textContent = 'Sending';
      try {
        const res = await fetch(FEEDBACK_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            access_key: WEB3FORMS_KEY,
            subject: `[hacking-citation] Like from ${name}`,
            from_name: name,
            name, email,
            comment: comment || '(no comment)',
            page: location.href,
            date: new Date().toISOString(),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success !== true) throw new Error(data.message || 'delivery failed');
        // Only mark liked once delivery is CONFIRMED by the service.
        localStorage.setItem('icr_likes', JSON.stringify([...likedEmails(), email]));
        track('like-submitted');
        if (comment) track('comment-submitted');
        markLiked();
        showCounts();
        toast('Thanks, your like was delivered.');
      } catch (err) {
        btn.disabled = false;
        $('#fbStatus').textContent = '';
        toast('Could not send right now (' + err.message + '). Please try again in a minute.');
      }
    });
  }

  /* ---------- step nav ---------- */
  function goStep(n) {
    setStep(n);
    // Refresh the panel we're entering so it reflects the latest state.
    if (String(n) === '2') window.UI.renderVariants();
    else if (String(n) === '3') window.UI.renderPapers();
    else if (String(n) === '4') { window.UI.renderCoauthors(); loadExtras(); }
    else if (String(n) === '5') window.UI.renderJournalIFPreview();
    else if (String(n) === '6') window.UI.renderPreflight();
    else if (String(n) === '7' && resultsStale && Store.get().analysis) { reclassifyNow(true); refreshResults(); }
  }
  /**
   * Step 4 shows research areas, keywords and paper links: the papers that have none
   * yet get theirs now (free lookups). The step is drawn again while they arrive.
   */
  let extrasLoading = false;
  async function loadExtras() {
    const p = Store.get();
    if (extrasLoading || !window.Profile.missingExtras(p).length) return;
    extrasLoading = true;
    const mine = epoch;
    try {
      const filled = await window.Profile.fillExtras(p, (done, total) => {
        if (mine === epoch && (done % 20 === 0 || done === total)) window.UI.renderProfile();
      });
      if (filled && mine === epoch) { Store.autosave(); window.UI.renderProfile(); }
    } finally { extrasLoading = false; }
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
    // Profile link. It works when the app is served by serve.py (the request
    // leaves from the user's own address) and sometimes through public relays.
    $('#fetchProfileBtn').addEventListener('click', () => importFromLink($('#profileUrl').value));
    $('#profileUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); importFromLink(e.target.value); } });
    $('#profileUrl').addEventListener('paste', (e) => {
      const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
      if (window.Scholar.isProfileUrl(text)) { e.preventDefault(); e.target.value = text.trim(); importFromLink(text); }
    });

    if ($('#sampleBtn')) $('#sampleBtn').addEventListener('click', openSample);

    // Copy and paste: the clipboard carries the profile page's HTML, so this
    // route works even when Google refuses automated requests.
    const pb = $('#pasteBox');
    pb.addEventListener('paste', (e) => {
      e.preventDefault();
      const html = e.clipboardData ? e.clipboardData.getData('text/html') : '';
      const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
      // A pasted profile link is treated as a link, not as a page.
      if (window.Scholar.isProfileUrl(text)) { $('#profileUrl').value = text.trim(); importFromLink(text); return; }
      handlePastedProfile(html, text);
    });

    // Author name, looked up on OpenAlex.
    $('#authorSearchBtn').addEventListener('click', () => searchAuthorProfiles());
    $('#authorSearchInput').addEventListener('input', suggestAuthors);
    $('#authorSearchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchAuthorProfiles(); } });
    $('#authorSearchResults').addEventListener('click', (e) => {
      const b = e.target.closest('[data-action="import-author"]'); if (!b) return;
      b.disabled = true;
      importAuthorWorks(b.dataset.id, b.dataset.name, b.dataset.source).finally(() => { b.disabled = false; });
    });

    // The Scholar button opens this same page.
    $('#scholarButton').href = window.Scholar.bookmarkletCode(location.origin + location.pathname);
    $('#scholarButton').addEventListener('click', (e) => {
      e.preventDefault();
      $('#bookmarkHelp').hidden = false;
      $('#bookmarkHelp').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    $('#copyBookmarkBtn').addEventListener('click', async () => {
      const code = $('#scholarButton').href;
      try { await navigator.clipboard.writeText(code); }
      catch (err) {
        const t = document.createElement('textarea'); t.value = code; document.body.appendChild(t);
        t.select(); document.execCommand('copy'); t.remove();
      }
      toast('Bookmark code copied. Paste it into the URL field of a new bookmark.');
    });
    // If a Scholar URL was saved earlier, point the helper link at it.
    const savedUrl = Store.get().meta.scholarProfileUrl;
    if (savedUrl && /scholar\.google\./.test(savedUrl)) {
      $('#openProfileLink').href = savedUrl;
      $('#profileUrl').value = savedUrl;
    }
  }

  /** The sample report: a made-up profile with its analysis, read from one file of this site. Nothing else is fetched. */
  async function openSample() {
    const p = Store.get();
    if (p.papers.length && !p.meta.sample && !confirm('The sample report replaces the current project. Save it first with “Save project” if you want to keep it. Open the sample?')) return;
    status('#importStatus', 'Opening the sample report');
    try {
      const res = await fetch(`assets/sample-project.json?v=${AppConfig.version}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      Store.loadProject(await res.json());
      status('#importStatus', '');
      openLoaded();
      showSampleNote();
      track('sample-opened');
    } catch (err) { status('#importStatus', `The sample report could not be read (${err.message}).`, 'err'); }
  }
  // The name of a project that was already stored in this browser when the page opened.
  let savedName = null;
  function showSampleNote() {
    const p = Store.get();
    const el = $('#sampleNote');
    if (el) el.hidden = !p.meta.sample;
    const saved = $('#savedNote');
    if (saved) {
      saved.hidden = !(savedName && !p.meta.sample && p.meta.authorConfirmedName === savedName);
      if (!saved.hidden) $('#savedNoteText').textContent =
        `This browser holds a saved project of “${savedName}” with ${pubs(p.papers.length)}. It opens each time this page is opened here.`;
    }
  }

  /** An ORCID iD or an OpenAlex author link in the link box: the works come from OpenAlex. */
  const pubs = (n) => `${fmtInt(n)} publication${n === 1 ? '' : 's'}`;

  async function importFromAuthorId(text) {
    const btn = $('#fetchProfileBtn'); btn.disabled = true;
    status('#importStatus', 'Looking up the author on OpenAlex');
    try {
      const a = await window.OpenAlex.getAuthor(text);
      if (!a) throw new Error('OpenAlex has no author with that ORCID iD or author ID.');
      await importAuthorWorks(a.openalexId, a.name, 'OpenAlex');
    } catch (err) { status('#importStatus', err.message, 'err'); }
    finally { btn.disabled = false; }
  }

  /** Import from a Scholar profile link. */
  async function importFromLink(url) {
    url = String(url || '').trim();
    if (!url) return toast('Paste the link of a Google Scholar profile first.');
    if (/orcid\.org\/\d{4}-|^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$|openalex\.org\/(authors\/)?A\d+/i.test(url)) return importFromAuthorId(url);
    if (!window.Scholar.extractUserId(url)) {
      return status('#importStatus', 'That link has no "user=" part. Open the Scholar profile and copy the address of that page, or paste an ORCID iD.', 'err');
    }
    const btn = $('#fetchProfileBtn'); btn.disabled = true;
    $('#openProfileLink').href = url;
    try {
      const parsed = await window.Scholar.fetchProfile(url, (m) => status('#importStatus', m));
      const n = parsed.papers.length;
      status('#importStatus', parsed.partial
        ? `Read the first ${fmtInt(n)} publications, then Google stopped answering. For the full list, use copy and paste below.`
        : `Imported ${pubs(n)} from the profile link.`, parsed.partial ? 'err' : 'ok');
      toast(`${pubs(n)} imported.`);
      track('profile-imported');
      await ingestParsed(parsed);
    } catch (err) {
      status('#importStatus', err.message, 'err');
      if (err.__blocked) { $('#buttonCard').classList.add('attn'); $('#buttonCard').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    } finally { btn.disabled = false; }
  }

  /** Import the publication list the Scholar button packed into the address. */
  async function importFromButton(data) {
    history.replaceState(null, '', location.pathname + location.search);
    setStep(1);
    let parsed;
    try { parsed = await window.Scholar.decodeShared(data); }
    catch (err) { return status('#importStatus', 'The list from the Scholar button could not be read. Click the bookmark on the profile page again.', 'err'); }
    if (!parsed.papers.length) return status('#importStatus', 'The Scholar button sent no publications. Open the profile page and click the bookmark again.', 'err');
    const p = Store.get();
    const other = p.papers.length && !p.meta.sample && p.meta.authorConfirmedName
      && parsed.profileName && parsed.profileName.toLowerCase() !== p.meta.authorConfirmedName.toLowerCase();
    if (other && !confirm(`This browser holds the project of “${p.meta.authorConfirmedName}”. Replace it with the ${pubs(parsed.papers.length)} of “${parsed.profileName}”?`)) {
      return status('#importStatus', 'The stored project was kept.', 'ok');
    }
    status('#importStatus', `Imported ${pubs(parsed.papers.length)} with the Scholar button.`, 'ok');
    toast(`${pubs(parsed.papers.length)} imported.`);
    track('profile-imported');
    await ingestParsed(parsed);
  }

  /** Import from pasted clipboard content (HTML flavor preferred, text fallback). */
  async function handlePastedProfile(html, text) {
    try {
      let parsed = null;
      if (html && /gsc_a_tr/.test(html)) parsed = window.Scholar.parseProfileHtml(html);
      if ((!parsed || !parsed.papers.length) && text) parsed = window.Scholar.parseProfileText(text);
      if (!parsed || !parsed.papers.length) {
        throw new Error('No publications found in the pasted content. On the Scholar profile, click ' +
          '“Show more” until all papers are visible, then select all (Cmd/Ctrl+A), copy (Cmd/Ctrl+C), and paste here again.');
      }
      $('#pasteBox').innerHTML = '';
      status('#importStatus', `Imported ${pubs(parsed.papers.length)} from the pasted profile.`, 'ok');
      toast(`${pubs(parsed.papers.length)} imported.`);
      track('profile-imported');
      await ingestParsed(parsed);
    } catch (err) { status('#importStatus', err.message, 'err'); }
  }

  // Names are suggested while they are typed. Only the newest request is shown.
  let suggestSeq = 0, suggestTimer = null;
  function suggestAuthors() {
    clearTimeout(suggestTimer);
    const q = $('#authorSearchInput').value.trim();
    if (q.length < 3) { suggestSeq++; $('#authorSearchResults').innerHTML = ''; return; }
    suggestTimer = setTimeout(() => searchAuthorProfiles(true), 250);
  }

  async function searchAuthorProfiles(typing = false) {
    clearTimeout(suggestTimer);
    const q = $('#authorSearchInput').value.trim();
    if (!q) return toast('Type your name first.');
    const seq = ++suggestSeq;
    const box = $('#authorSearchResults');
    if (!typing || !box.querySelector('.match')) box.innerHTML = '<p class="muted">Looking up names on OpenAlex</p>';
    let matches = [];
    let source = 'OpenAlex';
    let oaErr = null;
    try { matches = await window.OpenAlex.autocompleteAuthors(q, 10); }
    catch (err) { oaErr = err; }
    if (seq !== suggestSeq) return;
    // OpenAlex not reachable: Semantic Scholar, on a click or Enter only.
    if (!matches.length && oaErr && !typing) {
      box.innerHTML = '<p class="muted">OpenAlex did not answer. Trying Semantic Scholar.</p>';
      try { matches = await window.SemanticScholar.searchAuthors(q, 8); source = 'Semantic Scholar'; }
      catch (e2) { /* both failed */ }
      if (seq !== suggestSeq) return;
    }
    if (!matches.length) {
      box.innerHTML = oaErr
        ? `<p class="status err">OpenAlex did not answer (${window.Util.escapeHtml(oaErr.message)}). Check the connection and try again.</p>`
        : '<p class="muted">No author name on OpenAlex starts with that text. Type the first name first, as it is printed on papers.</p>';
      return;
    }
    box.innerHTML = `<p class="muted">Names on <strong>${source}</strong> that start with “${window.Util.escapeHtml(q)}”:</p>` + matches.map((a) => `
      <div class="match">
        <div>
          <strong>${window.Util.escapeHtml(a.name)}</strong>
          <div class="muted">${window.Util.escapeHtml(a.topInstitution || 'affiliation unknown')} ·
            ${fmtInt(a.worksCount || 0)} works · ${fmtInt(a.citedByCount || 0)} citations
            ${a.orcid ? '· ORCID ' + window.Util.escapeHtml(a.orcid.replace('https://orcid.org/', '')) : ''}</div>
        </div>
        <button class="btn primary" data-action="import-author" data-source="${source}"
          data-id="${window.Util.escapeHtml(a.openalexId || a.s2Id)}" data-name="${window.Util.escapeHtml(a.name)}">Import this profile</button>
      </div>`).join('') +
      '<p class="muted">Pick the profile with the right affiliation and paper count. ' +
      'If the papers are split across two profiles, import one and then the other. The lists are merged.</p>';
  }

  async function importAuthorWorks(authorId, authorName, source = 'OpenAlex') {
    status('#importStatus', `Importing publications from ${source}`);
    try {
      const works = source === 'Semantic Scholar'
        ? await window.SemanticScholar.getAuthorPapers(authorId, (n) =>
            status('#importStatus', `Importing publications from Semantic Scholar: ${fmtInt(n)}`))
        : await window.OpenAlex.getAuthorWorks(authorId, (n, total) =>
            status('#importStatus', `Importing publications from OpenAlex: ${fmtInt(n)}${total ? ' of ' + fmtInt(total) : ''}`));
      if (!works.length) throw new Error('No works found on that profile.');
      let p = Store.get();
      // A profile is never added to the papers of the sample report.
      if (p.meta.sample) { Store.reset(); p = Store.get(); showSampleNote(); }
      // Additive merge: skip works already imported (by OpenAlex id or DOI), also as a version of a paper.
      const seen = new Set(p.papers.flatMap((x) => [x.openalexId, x.doi]
        .concat((x.versions || []).map((v) => v && v.openalexId)).filter(Boolean)));
      const fresh = works.filter((w) => w && w.title
        && !(w.openalexId && seen.has(w.openalexId)) && !(w.doi && seen.has(w.doi)));
      if (!fresh.length && p.papers.length) {
        // The same profile again: the list and a finished analysis stay as they are.
        status('#importStatus', `All ${pubs(works.length)} of “${authorName}” are already in the list.`, 'ok');
        return;
      }
      epoch++; resultsStale = false;
      // A preprint and its published version are one paper with two OpenAlex records.
      const newPapers = window.Resolver.groupVersions(fresh).map(({ main: w, versions }) => ({
        id: uid('paper'), versions: source === 'OpenAlex' ? versions : [],
        title: w.title, canonicalTitle: w.title, year: w.year,
        venue: w.venue, issn_l: w.issn_l || null, issn: w.issn || [], publisher: w.publisher || null, type: w.type,
        doi: w.doi, openalexId: w.openalexId || null,
        authors: w.authors, authorsSource: source, authorsVerified: (w.authors || []).length > 0,
        authorsTruncated: !!w.authorsTruncated, topic: w.topic || null,
        oaCitedBy: source === 'OpenAlex' && typeof w.citedByCount === 'number' ? w.citedByCount : undefined,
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
      if (p.analysis) { p.analysis = null; markStepDone(6, false); }
      Store.log('import', `Imported ${newPapers.length} works from ${source} profile ${authorId}`);
      Store.markCitationsDirty();
      markStepDone(2);
      markStepDone(1);
      refreshAll();
      if (source === 'Semantic Scholar') {
        status('#importStatus', `Imported ${pubs(newPapers.length)} for “${authorName}” from Semantic Scholar. ` +
          'The next step links them to OpenAlex, which the citation analysis needs.', 'ok');
        setStep(3);
        await autoResolve(); // DOI → OpenAlex linking; retries handle throttling
      } else {
        markStepDone(3);
        status('#importStatus', `Imported ${pubs(newPapers.length)} for “${authorName}” with their author lists. Review them in step 3.`, 'ok');
        toast(`${pubs(newPapers.length)} imported.`);
        setStep(3);
      }
    } catch (err) { status('#importStatus', err.message, 'err'); }
  }

  async function ingestParsed(parsed) {
    const p = Store.get();
    epoch++; resultsStale = false;
    delete p.meta.sample; showSampleNote();
    const switchingAuthor = parsed.profileName && p.meta.authorConfirmedName
      && parsed.profileName.toLowerCase() !== p.meta.authorConfirmedName.toLowerCase();
    if (parsed.profileName) p.meta.authorConfirmedName = parsed.profileName;
    p.meta.affiliation = parsed.affiliation || '';
    p.meta.scholarImportedAt = nowIso();
    if (parsed.scholarUserId) {
      p.meta.scholarUserId = parsed.scholarUserId;
      p.meta.scholarProfileUrl = `https://scholar.google.com/citations?user=${parsed.scholarUserId}&hl=en`;
    }
    const variants = new Set(switchingAuthor ? [] : (p.meta.authorNameVariants || []));
    window.Scholar.nameVariants(parsed.profileName).forEach((v) => variants.add(v));
    p.meta.authorNameVariants = [...variants];
    p.papers = window.Scholar.toProjectPapers(parsed);
    p.analysis = null;
    if (switchingAuthor) { p.aliases = []; p.ignoredCoauthors = []; }
    markStepDone(6, false);
    Store.log('import', `Imported ${p.papers.length} papers from Google Scholar`);
    Store.markCitationsDirty();
    markStepDone(1);
    if (p.meta.authorConfirmedName) markStepDone(2);
    refreshAll();
    setStep(3);
    // Auto-resolve verified author lists from OpenAlex so every later step is
    // populated without the user having to trigger it manually.
    await autoResolve();
  }

  /** Options for Resolver.resolveAll: the owner's name forms and a status line. */
  function resolveOpts(onStatus) {
    const m = Store.get().meta;
    return { me: [m.authorConfirmedName, ...(m.authorNameVariants || [])].filter(Boolean), onStatus };
  }

  /** Resolve the given papers, then look once more at those that failed. */
  async function resolveWithRetry(targets, drive, onStatus) {
    const p = Store.get();
    await window.Resolver.resolveAll(targets, drive, resolveOpts(onStatus));
    if (window.Util.oaBudget.spent) return;
    const retry = p.papers.filter((x) => x.include && x.resolveStatus === 'error');
    if (!retry.length) return;
    onStatus(`Looking up ${fmtInt(retry.length)} paper(s) again`);
    await window.Util.sleep(2500);
    await window.Resolver.resolveAll(retry, drive);
  }

  async function autoResolve() {
    const p = Store.get();
    const mine = epoch;
    const targets = p.papers.filter((x) => x.include && x.resolveStatus !== 'resolved');
    if (!targets.length) { markStepDone(3); return; }
    const wrap = $('#resolveBarWrap'); if (wrap) wrap.style.display = 'block';
    const bar = $('#resolveBar');
    const setProg = (t) => {
      status('#importStatus', t, 'ok');
      if ($('#resolveProgress')) $('#resolveProgress').textContent = t;
    };
    const drive = (done, total) => {
      if (bar) bar.style.width = Math.round((done / (total || 1)) * 100) + '%';
      setProg(`Finding author lists (${fmtInt(done)} of ${fmtInt(total)})`);
      if (done % 8 === 0 || done === total) window.UI.renderPapers();
    };
    setProg(`Finding author lists (0 of ${fmtInt(targets.length)})`);
    await resolveWithRetry(targets, drive, setProg);
    if (mine !== epoch) return;   // another profile was imported meanwhile
    const twice = window.Resolver.linkDuplicates(p.papers);
    const ok = p.papers.filter(ready).length;
    Store.log('resolve', `Auto-resolved ${targets.length} papers (${ok} with verified authors + OpenAlex id)`);
    Store.autosave();
    window.UI.renderPapers();
    window.UI.renderCoauthors();
    window.UI.renderPreflight();
    markStepDone(3);
    const all = p.papers.filter(counted).length;
    const tentative = p.papers.filter((x) => counted(x) && x.resolveStatus === 'ambiguous').length;
    setProg(`${fmtInt(ok)} of ${fmtInt(all)} papers have a verified author list.` +
      (tentative ? ` ${fmtInt(tentative)} have a tentative match that waits for your check.` : '') +
      (twice ? ` ${fmtInt(twice)} more profile entries are second entries of these papers and are counted with them.` : '') +
      (ok < all ? ' The others are marked in the list below.' : ''));
    toast(`${fmtInt(ok)} papers resolved. Review them, then continue to coauthors.`);
  }

  function setupDrop(dropSel, inputSel, onFile) {
    const drop = $(dropSel);
    // A <label> wrapping <input type="file"> already opens the picker natively.
    if (drop.tagName !== 'LABEL') {
      drop.addEventListener('click', (e) => { if (e.target !== $(inputSel)) $(inputSel).click(); });
    }
    ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
    drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) onFile(f); });
  }

  /* ---------- step 2: author ---------- */
  function wireAuthor() {
    let lastAuthorMatches = [];
    $('#authorName').addEventListener('change', (e) => {
      Store.get().meta.authorConfirmedName = e.target.value.trim();
      Store.autosave(); markStepDone(2, !!e.target.value.trim());
    });
    const addVariant = () => {
      const v = $('#newVariant').value.trim(); if (!v) return;
      const list = Store.get().meta.authorNameVariants;
      if (!list.includes(v)) list.push(v);
      $('#newVariant').value = '';
      Store.autosave(); window.UI.renderVariants();
    };
    $('#addVariantBtn').addEventListener('click', addVariant);
    $('#newVariant').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addVariant(); } });
    $('#variantList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-action="del-variant"]'); if (!b) return;
      Store.get().meta.authorNameVariants.splice(+b.dataset.i, 1);
      Store.autosave(); window.UI.renderVariants();
    });
    $('#findAuthorsBtn').addEventListener('click', async () => {
      const name = $('#authorName').value.trim() || Store.get().meta.authorConfirmedName;
      if (!name) return toast('Enter your name first.');
      $('#authorMatches').innerHTML = '<p class="muted">Searching OpenAlex</p>';
      try {
        lastAuthorMatches = await window.OpenAlex.searchAuthors(name);
        window.UI.renderAuthorMatches(lastAuthorMatches);
      } catch (err) {
        $('#authorMatches').innerHTML = `<p class="status err">${window.Util.escapeHtml(err.message)}</p>`;
      }
    });
    $('#authorMatches').addEventListener('click', (e) => {
      const b = e.target.closest('[data-action="use-author-variants"]'); if (!b) return;
      const m = lastAuthorMatches.find((x) => x.openalexId === b.dataset.id);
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
      if (!targets.length) return toast('All included papers are resolved.');
      $('#resolveBtn').disabled = true;
      const wrap = $('#resolveBarWrap'); if (wrap) wrap.style.display = 'block';
      const bar = $('#resolveBar');
      const say = (t) => { $('#resolveProgress').textContent = t; };
      const drive = (done, total) => {
        if (bar) bar.style.width = Math.round((done / (total || 1)) * 100) + '%';
        say(`Finding author lists (${fmtInt(done)} of ${fmtInt(total)})`);
        if (done % 8 === 0 || done === total) window.UI.renderPapers();
      };
      await resolveWithRetry(targets, drive, say);
      Store.log('resolve', `Resolved ${targets.length} papers against OpenAlex/Crossref`);
      Store.autosave();
      window.UI.renderPapers(); window.UI.renderCoauthors();
      const ok = p.papers.filter(ready).length;
      say(`${fmtInt(ok)} papers resolved.`);
      $('#resolveBtn').disabled = false;
      markStepDone(3);
    });

    // Paper list: text filter, "needs review" filter, and pages.
    $('#paperSearch').addEventListener('input', debounce((e) => window.UI.renderPapers({ q: e.target.value, page: 0 }), 200));
    $('#paperFilter').addEventListener('change', (e) => window.UI.renderPapers({ only: e.target.value, page: 0 }));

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
      if (doi.trim() && !window.Util.isValidDoi(doi)) return toast('That does not look like a DOI (expected 10.xxxx/...).');
      toast('Looking up the added paper');
      const paper = await window.Resolver.resolveManual({ doi: doi.trim(), title, year });
      if (!paper.title && !paper.canonicalTitle) return toast('No paper was found for that DOI in OpenAlex or Crossref.', 6000);
      Store.get().papers.push(paper);
      touched();
      Store.log('add-paper', `Manually added: ${paper.canonicalTitle || paper.title || doi}`);
      Store.autosave(); window.UI.renderPapers();
      toast(paper.authorsVerified ? 'Added and resolved.' : 'Added, but the author list could not be verified. Please review it.');
    });

    $('#paperList').addEventListener('click', async (e) => {
      const pg = e.target.closest('[data-page]');
      if (pg) { window.UI.renderPapers({ page: +pg.dataset.page }); $('#paperList').scrollIntoView({ block: 'start' }); return; }
      const t = e.target.closest('[data-action]'); if (!t) return;
      const id = t.dataset.id;
      const p = Store.get();
      const paper = p.papers.find((x) => x.id === id);
      const action = t.dataset.action;
      if (!paper) return;   // the list changed since this card was drawn
      touched();
      if (action === 'remove-paper') {
        if (!confirm('Remove this paper from your list?')) return;
        p.papers = p.papers.filter((x) => x.id !== id);
        Store.log('remove-paper', `Removed: ${paper && (paper.canonicalTitle || paper.title)}`);
        Store.autosave(); window.UI.renderPapers(); window.UI.renderCoauthors();
      } else if (action === 'choose-cand') {
        const cand = (paper.candidates || [])[+t.dataset.ci];
        if (!cand) return;
        window.Resolver.chooseCandidate(paper, cand);
        paper.candidates = [];
        Store.log('choose-candidate', `Set match for: ${paper.canonicalTitle || paper.title}`);
        Store.autosave(); window.UI.renderPapers(); window.UI.renderCoauthors(); window.UI.renderPreflight();
      } else if (action === 'set-doi') {
        const val = prompt('Enter the paper DOI (e.g. 10.1038/... or https://doi.org/...):', paper.doi || '');
        if (val === null) return;
        const norm = window.Util.normalizeDoi(val);
        if (!norm || !window.Util.isValidDoi(norm)) return toast('That does not look like a valid DOI (expected 10.xxxx/...).');
        paper.doi = norm;
        paper.openalexId = null;
        paper.candidates = [];
        toast('Looking up the paper by DOI');
        await window.Resolver.resolvePaper(paper);
        Store.log('set-doi', `Set DOI ${norm} for: ${paper.canonicalTitle || paper.title}`);
        Store.autosave(); window.UI.renderPapers(); window.UI.renderCoauthors(); window.UI.renderPreflight();
        toast(paper.authorsVerified ? 'Paper resolved by DOI.' : 'DOI lookup finished, but authors could not be verified.');
      } else if (action === 'find-paper') {
        t.disabled = true;
        toast('Searching OpenAlex by title');
        await window.Resolver.resolvePaper(paper);
        Store.log('find-paper', `Searched OpenAlex for: ${paper.canonicalTitle || paper.title}`);
        Store.autosave(); window.UI.renderPapers(); window.UI.renderCoauthors(); window.UI.renderPreflight();
        toast(paper.authorsVerified ? 'Paper matched.' : (paper.resolveError || 'No close match on OpenAlex. Enter the DOI if the paper has one.'));
      } else if (action === 'edit-authors') {
        const current = (paper.authors || []).map((a) => a.name).join('; ');
        const val = prompt('Edit the verified author list (separate names with “;”).\n\nChange it only if you know the correct list. It decides which citations count as independent.', current);
        if (val === null) return;
        paper.authors = val.split(';').map((s) => s.trim()).filter(Boolean).map((name) => ({ name }));
        paper.authorsVerified = paper.authors.length > 0;
        paper.authorsTruncated = false;
        const baseSrc = (paper.authorsSource || 'OpenAlex').replace(/\s*\+\s*manual edit$/i, '');
        paper.authorsSource = baseSrc + ' + manual edit';
        Store.log('edit-authors', `Edited authors for: ${paper.canonicalTitle || paper.title}`);
        Store.autosave(); window.UI.renderPapers(); window.UI.renderCoauthors();
      }
    });

    $('#paperList').addEventListener('change', (e) => {
      const t = e.target.closest('[data-action="toggle-include"]'); if (!t) return;
      const paper = Store.get().papers.find((x) => x.id === t.dataset.id);
      if (!paper) return;
      paper.include = t.checked;
      touched();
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
      touched();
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
      touched();
      if (t.dataset.action === 'del-alias') { p.aliases = p.aliases.filter((x) => x.id !== gid); }
      else if (t.dataset.action === 'del-alias-name' && g) { g.names.splice(+t.dataset.i, 1); }
      else if (t.dataset.action === 'add-alias-name' && g) {
        const inp = groupsEl.querySelector(`[data-alias-input="${gid}"]`);
        const val = inp && inp.value.trim();
        if (val) {
          if (!g.names.includes(val)) g.names.push(val);
          if (!g.label || g.label === 'New group') g.label = val;
        }
      }
      Store.autosave(); window.UI.renderCoauthors();
    });
    groupsEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const inp = e.target.closest('[data-alias-input]'); if (!inp) return;
      e.preventDefault();
      const gid = inp.dataset.aliasInput;
      const btn = groupsEl.querySelector(`[data-action="add-alias-name"][data-id="${gid}"]`);
      if (btn) btn.click();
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
        const say = (t) => { if (prog) prog.textContent = t; };
        const drive = (done, total) => {
          if (bar) bar.style.width = Math.round((done / (total || 1)) * 100) + '%';
          say(`Finding author lists (${fmtInt(done)} of ${fmtInt(total)})`);
        };
        await resolveWithRetry(targets, drive, say);
        Store.log('resolve', `Resolved papers from coauthors step`);
        Store.autosave();
        window.UI.renderPapers();
        window.UI.renderCoauthors();
        toast('Author lists fetched. Coauthors are listed below.');
      }
    });
    // Step 4: how the areas and keywords are ranked, the kind of paper link, the paper that is picked.
    const step4 = $('.panel[data-panel="4"]');
    step4.addEventListener('click', (e) => {
      const m = e.target.closest('[data-metric]');
      if (m && !m.disabled) { window.UI.renderProfile({ metric: m.dataset.metric }); return; }
      const mode = e.target.closest('[data-paper-mode]');
      if (mode && !mode.disabled) { window.UI.renderProfile({ paperMode: mode.dataset.paperMode, paperNode: null }); return; }
      const back = e.target.closest('[data-paper-node]');
      if (back) { window.UI.renderProfile({ paperNode: null }); return; }
      const node = e.target.closest('.paper-graph .node');
      if (node) { window.UI.renderProfile({ paperNode: node.dataset.id }); return; }
      const save = e.target.closest('[data-save]');
      if (save) {
        const name = Store.get().meta.authorConfirmedName;
        const what = { profileGraph: 'Coauthor network', keywordGraph: 'Research keywords', paperGraph: 'Paper links' }[save.dataset.save];
        window.UI.saveGraphImage($('#' + save.dataset.save), save.dataset.name,
          `${what}${name ? ' of ' + name : ''} · Independent Citation Report · ${nowIso().slice(0, 10)}`);
        track('save-image');
      }
    });
    step4.addEventListener('keydown', (e) => {
      const node = e.key === 'Enter' && e.target.closest && e.target.closest('.paper-graph .node');
      if (node) window.UI.renderProfile({ paperNode: node.dataset.id });
    });
    // Pointing at a paper shows its links and dims the rest.
    const lit = (e, on) => {
      const node = e.target.closest && e.target.closest('.paper-graph .node');
      const svg = node && node.closest('svg');
      if (!svg) return;
      svg.classList.toggle('focus', on);
      const i = node.dataset.node;
      $$('.near', svg).forEach((x) => x.classList.remove('near'));
      if (!on) return;
      node.classList.add('near');
      const label = svg.querySelector(`text[data-label="${i}"]`); if (label) label.classList.add('near');
      $$('line', svg).forEach((l) => {
        if (l.dataset.a !== i && l.dataset.b !== i) return;
        l.classList.add('near');
        const other = l.dataset.a === i ? l.dataset.b : l.dataset.a;
        const n = svg.querySelector(`.node[data-node="${other}"]`); if (n) n.classList.add('near');
        const t = svg.querySelector(`text[data-label="${other}"]`); if (t) t.classList.add('near');
      });
    };
    step4.addEventListener('mouseover', (e) => lit(e, true));
    step4.addEventListener('mouseout', (e) => lit(e, false));

    // Coauthor table: search and pages.
    $('#coauthorTableSearch').addEventListener('input', debounce((e) => window.UI.renderProfile({ q: e.target.value, page: 0 }), 200));
    $('#coauthorTable').addEventListener('click', (e) => {
      const b = e.target.closest('[data-page]'); if (!b || b.disabled) return;
      window.UI.renderProfile({ page: +b.dataset.page });
    });
    // Coauthor filter: the list is redrawn, so the caret is put back.
    $('#coauthorPool').addEventListener('input', debounce((e) => {
      if (e.target.id !== 'coauthorSearch') return;
      const pos = e.target.selectionStart;
      window.UI.renderCoauthors(e.target.value);
      const box = $('#coauthorSearch');
      if (box) { box.focus(); box.setSelectionRange(pos, pos); }
    }, 200));
    groupsEl.addEventListener('dragover', (e) => { const g = e.target.closest('.alias-group'); if (g) { e.preventDefault(); g.classList.add('drop-target'); } });
    groupsEl.addEventListener('dragleave', (e) => { const g = e.target.closest('.alias-group'); if (g) g.classList.remove('drop-target'); });
    groupsEl.addEventListener('drop', (e) => {
      const g = e.target.closest('.alias-group'); if (!g) return;
      e.preventDefault(); g.classList.remove('drop-target');
      const name = e.dataTransfer.getData('text/plain'); if (!name) return;
      const group = Store.get().aliases.find((x) => x.id === g.dataset.id);
      if (group && !group.names.includes(name)) { group.names.push(name); touched(); Store.autosave(); window.UI.renderCoauthors(); }
    });
  }

  function addAliasGroup(names) {
    Store.get().aliases.push({ id: uid('alias'), label: names[0] || 'New group', names: names.slice() });
    touched();
    Store.autosave(); window.UI.renderCoauthors();
  }

  /* ---------- step 5: impact ---------- */
  function wireImpact() {
    setupDrop('#ifDrop', '#ifFile', handleIfFile);
    $('#ifFile').addEventListener('change', (e) => {
      if (e.target.files[0]) handleIfFile(e.target.files[0]);
      e.target.value = '';
    });
  }
  async function handleIfFile(file) {
    status('#ifStatus', 'Reading the metrics file');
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
      const targets = Store.get().papers.filter((x) => x.include && !(x.authorsVerified && x.openalexId) && x.resolveStatus !== 'ambiguous');
      await window.Resolver.resolveAll(targets, (done, total) => { if (prog) prog.textContent = ` ${fmtInt(done)} of ${fmtInt(total)}`; },
        resolveOpts(() => {}));
      Store.autosave();
      window.UI.renderPapers(); window.UI.renderCoauthors(); window.UI.renderPreflight();
      toast('Looked up again. The count above is updated.');
    });
  }
  async function runAnalysis() {
    const p = Store.get();
    window.Resolver.linkDuplicates(p.papers);
    if (!p.papers.some(ready)) return toast('No paper is matched in OpenAlex yet. Match the papers in step 3 first.');
    const mine = epoch;
    const box = $('#runProgress'); box.hidden = false;
    $('#runBtn').disabled = true;
    const useS2 = $('#useS2').checked;
    const autoImpact = $('#autoImpact') ? $('#autoImpact').checked : true;
    const setBar = (pctv, label) => { $('#runBar').style.width = pctv + '%'; $('#runLabel').textContent = label; };
    const started = Date.now();
    let paperLabel = '';
    try {
      const result = await window.Independence.analyze(p, {
        useS2, autoImpact, impactIndex: Store.getImpactIndex(), prior: p.analysis, cancelled: () => mine !== epoch,
        onProgress: (phase, done, total, label) => {
          if (phase === 'paper') {
            paperLabel = `Paper ${fmtInt(done + 1)} of ${fmtInt(total)}`;
            setBar(Math.round((done / (total || 1)) * 100), `${paperLabel}: ${(label || '').slice(0, 90)}`);
          } else if (phase === 'citing') {
            $('#runLabel').textContent = `${paperLabel}: ${fmtInt(done)}${total ? ' of ' + fmtInt(total) : ''} citing papers read for “${(label || '').slice(0, 60)}”`;
          } else if (phase === 'longlist') {
            $('#runLabel').textContent = `${paperLabel}: reading the full author list of ${fmtInt(done)} of ${fmtInt(total)} citing papers with more than 100 authors`;
          } else if (phase === 'cooldown') setBar(100, label);
          else if (phase === 'impact') setBar(100, `Fetching journal metrics (${fmtInt(done)} of ${fmtInt(total)} journals)`);
        },
      });
      if (mine !== epoch) {
        // Another profile was imported or the project was reset while this ran.
        box.hidden = true;
        return;
      }
      result.usedS2 = useS2;
      resultsStale = false;
      // If auto-IF built a proxy index, keep it so exports/reclassify reuse it.
      if (!Store.getImpactIndex() && result.impactIndexUsed) {
        Store.setImpactIndex(result.impactIndexUsed, result.impactIndexUsed.source);
      }
      p.analysis = result;
      Store.log('analyze', `Analyzed ${result.analyzedPaperCount} papers → ${result.summary.totalCitations} citations (${result.summary.totalIndependent} independent)`);
      Store.markCitationsDirty();
      const nFailed = (result.fetchFailed || []).length;
      const secs = Math.round((Date.now() - started) / 1000);
      const took = secs < 90 ? `${Math.max(1, secs)} s` : `about ${Math.round(secs / 60)} min`;
      const found = `${fmtInt(result.summary.totalCitations)} citations, ${fmtInt(result.summary.totalIndependent)} independent`;
      if (nFailed) {
        setBar(100, `Stopped with ${fmtInt(nFailed)} paper(s) left: ${found} so far. ` +
          (result.stopped ? result.stopped.message : 'Run the analysis again to read the rest.'));
        toast(`${fmtInt(nFailed)} paper(s) are still to read. The results so far are kept.`, 7000);
      } else {
        setBar(100, `Done in ${took}: ${found}.`);
        toast('Analysis complete.');
      }
      track('analysis-completed');
      markStepDone(6);
      refreshResults();
      window.UI.renderPreflight();
      setStep(7);
    } catch (err) {
      if (mine !== epoch) { box.hidden = true; return; }
      $('#runLabel').textContent = err.message;
      toast(err.message, 7000);
    } finally { $('#runBtn').disabled = false; }
  }

  /* ---------- step 7: results ---------- */
  let currentTab = 'all';
  let tablePage = 0;
  /**
   * Classify the stored citations again without fetching: after edits to aliases,
   * author lists or the paper list, and (quiet) when a saved result still counts
   * several profile entries of one paper.
   */
  function reclassifyNow(quiet) {
    const p = Store.get();
    if (!p.analysis) return toast('Run the analysis first.');
    const r = window.Independence.reclassify(p, p.analysis.citations, Store.getImpactIndex(), p.analysis.donePaperIds);
    p.analysis.citations = r.citations;
    p.analysis.perPaper = r.perPaper;
    p.analysis.skipped = r.skipped;
    p.analysis.analyzedPaperCount = r.analyzedPaperCount;
    p.analysis.summary = r.summary;
    p.analysis.reclassifiedAt = r.runAt;
    if (Store.getImpactIndex()) p.analysis.impactSource = Store.getImpactIndex().source;
    Store.log('reclassify', quiet ? 'Joined several profile entries of one paper (no refetch)' : 'Reclassified citations after edits (no refetch)');
    Store.markCitationsDirty();
    resultsStale = false;
    if (quiet) return;
    refreshResults();
    toast('Reclassified with current aliases / author lists.');
  }

  function wireResults() {
    $('#dlCsv').addEventListener('click', () => { track('download-csv'); window.Exports.exportCsv(Store.get()); });
    $('#dlXlsx').addEventListener('click', () => { track('download-excel'); window.Exports.exportExcel(Store.get()); });
    $('#dlPdf').addEventListener('click', () => { track('download-pdf'); window.Exports.exportPdf(Store.get()); });
    $('#dlEvidencePack').addEventListener('click', () => { track('download-evidence-pack'); window.Evidence.downloadEvidencePack(Store.get()); });
    $('#dlPieChart').addEventListener('click', () => { track('download-piechart'); window.Evidence.downloadPieChart(Store.get()); });
    $('#dlExamples').addEventListener('click', () => { track('download-examples'); window.Evidence.downloadExamplesShortlist(Store.get()); });
    $('#reanalyzeBtn').addEventListener('click', () => { setStep(6); });
    $('#reclassifyBtn').addEventListener('click', () => reclassifyNow(false));
    // Semantic Scholar key + institutional proxy (persisted in localStorage).
    const s2 = $('#s2KeyInput'); if (s2) {
      s2.value = setting('icr_s2_key');
      AppConfig.s2ApiKey = s2.value;
      s2.addEventListener('change', (e) => {
        AppConfig.s2ApiKey = e.target.value.trim();
        saveSetting('icr_s2_key', AppConfig.s2ApiKey);
        toast(AppConfig.s2ApiKey ? 'Semantic Scholar key saved.' : 'Key cleared.');
      });
    }
    const px = $('#proxyPrefixInput'); if (px) {
      px.value = setting('icr_inst_proxy');
      AppConfig.institutionalProxy = px.value;
      px.addEventListener('change', (e) => {
        AppConfig.institutionalProxy = e.target.value.trim();
        saveSetting('icr_inst_proxy', AppConfig.institutionalProxy);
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
          if (phase === 'paper') prog.textContent = `Paper ${fmtInt(done + 1)} of ${fmtInt(total)}: ${(label || '').slice(0, 50)}`;
          else if (phase === 'ctx') prog.textContent = `${fmtInt(done)} citing sentences so far`;
        });
        Store.log('contexts', `Fetched citation contexts (${stats.matched} matched, ${stats.withContext} with sentences)`);
        Store.markCitationsDirty();
        prog.textContent = `${fmtInt(stats.matched)} citations matched, ${fmtInt(stats.withContext)} with citing sentences.`;
        currentTab = 'contexts';
        tablePage = 0;
        $$('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'contexts'));
        refreshResults();
        toast('Citation contexts added. See the “Citation contexts” tab.');
      } catch (err) { prog.textContent = err.message; toast(err.message); }
      finally { btn.disabled = false; }
    });

    $('#resultTabs').addEventListener('click', (e) => {
      const t = e.target.closest('.tab'); if (!t) return;
      currentTab = t.dataset.tab;
      tablePage = 0;
      $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
      window.UI.renderTable(currentTab, $('#tableSearch').value, 0);
    });
    $('#tableSearch').addEventListener('input', debounce((e) => {
      tablePage = 0;
      window.UI.renderTable(currentTab, e.target.value, 0);
    }, 220));
    $('#resultTable').addEventListener('click', (e) => {
      const pg = e.target.closest('[data-page]'); if (!pg) return;
      tablePage = +pg.dataset.page;
      window.UI.renderTable(currentTab, $('#tableSearch').value, tablePage);
      $('#resultTabs').scrollIntoView({ block: 'start' });
    });
  }
  function refreshResults() {
    window.UI.renderDashboard();
    window.UI.renderTable(currentTab, $('#tableSearch') ? $('#tableSearch').value : '', tablePage);
    window.UI.renderJournalIFPreview();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
