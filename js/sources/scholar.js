/*
 * scholar.js — Google Scholar profile ingestion.
 *
 * Three ways in, tried in this order by the app:
 *   1. the profile link: fetched through serve.py when the app runs locally
 *      (the request then leaves from the user's own address), otherwise
 *      through public relays, which Google often answers with a robot check;
 *   2. the copied profile page pasted into the app, which always works;
 *   3. the author's name, looked up on OpenAlex (handled in app.js).
 *
 * Scholar is used ONLY to obtain the initial publication list (titles, years,
 * Scholar cited-by counts). Author lists for the independence analysis are
 * ALWAYS re-derived from OpenAlex/Crossref, never from Scholar snippets.
 */
(function () {
  const { uid } = window.Util;

  function parseYear(s) {
    const m = String(s || '').match(/(19|20)\d{2}/);
    return m ? parseInt(m[0], 10) : null;
  }

  /**
   * Parse the HTML of a saved Google Scholar profile page.
   * Returns { profileName, affiliation, scholarUserId, papers: [...] }.
   */
  function parseProfileHtml(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');

    const nameEl = doc.querySelector('#gsc_prf_in');
    const profileName = nameEl ? nameEl.textContent.trim() : '';
    const affEl = doc.querySelector('.gsc_prf_il');
    const affiliation = affEl ? affEl.textContent.trim() : '';

    let scholarUserId = null;
    const canonical = doc.querySelector('link[rel="canonical"]');
    const idMatch = (canonical && canonical.href || html).match(/[?&]user=([\w-]+)/);
    if (idMatch) scholarUserId = idMatch[1];

    const rows = Array.from(doc.querySelectorAll('.gsc_a_tr'));
    const papers = rows.map((row) => {
      const titleEl = row.querySelector('.gsc_a_at');
      // Google Scholar uses `.gs_gray` for the author and venue lines.
      const grays = row.querySelectorAll('.gs_gray');
      const citedEl = row.querySelector('.gsc_a_ac');
      const yearEl = row.querySelector('.gsc_a_h, .gsc_a_y span, .gsc_a_hc');

      const title = titleEl ? titleEl.textContent.trim() : '';
      const scholarAuthors = grays[0] ? grays[0].textContent.trim() : '';
      const venueRaw = grays[1] ? grays[1].textContent.trim() : '';
      const citedByTxt = citedEl ? citedEl.textContent.replace(/[^0-9]/g, '') : '';
      const citedBy = citedByTxt ? parseInt(citedByTxt, 10) : 0;
      const year = (yearEl && parseYear(yearEl.textContent)) || parseYear(venueRaw);
      let scholarUrl = null;
      const tHref = titleEl && titleEl.getAttribute('href');
      if (tHref && (/^https?:\/\//i.test(tHref) || tHref.startsWith('/'))) {
        scholarUrl = /^https?:\/\//i.test(tHref) ? tHref : 'https://scholar.google.com' + tHref;
      }
      // The cited-by count links to the Scholar "cites=…" listing page — keep
      // it: the evidence-pack workflow sends the user straight there.
      let citedByUrl = null;
      const cbHref = citedEl && citedEl.getAttribute('href');
      if (cbHref && (/^https?:\/\//i.test(cbHref) || cbHref.startsWith('/'))) {
        citedByUrl = /^https?:\/\//i.test(cbHref) ? cbHref : 'https://scholar.google.com' + cbHref;
      }
      return { title, scholarAuthors, venueRaw, year, citedBy, scholarUrl, citedByUrl };
    }).filter((p) => p.title);

    return { profileName, affiliation, scholarUserId, papers };
  }

  /**
   * Parse the PLAIN TEXT of a copied Scholar profile (fallback when the
   * clipboard has no HTML flavor). Heuristic: rows are
   * title / authors / venue-with-year, optionally followed by a cited-by
   * number and a year column line.
   */
  function parseProfileText(text) {
    const lines = String(text || '').split(/\r?\n/).map((s) => s.trim());
    const junk = new Set(['', 'Title', 'Cited by', 'Year', 'Add', 'Follow', 'Show more',
      'Get my own profile', 'Co-authors', 'Sort', 'Sort by citations', 'Sort by year',
      'Sort by title', 'Public access', 'PUBLIC ACCESS', 'VIEW ALL', 'View all', 'Cited by']);
    const isYear = (s) => /^(19|20)\d{2}$/.test(s);
    const isNum = (s) => /^\d+$/.test(s);
    const papers = [];
    for (let i = 0; i < lines.length - 2; i++) {
      const t = lines[i], a = lines[i + 1], v = lines[i + 2];
      if (junk.has(t) || isNum(t) || isYear(t) || t.length < 8) continue;
      if (junk.has(a) || !a || isNum(a)) continue;
      const ym = v && v.match(/(19|20)\d{2}/);
      if (!ym) continue;
      let citedBy = 0, j = i + 3;
      if (j < lines.length && isNum(lines[j])) {
        const nextIsStar = j + 1 < lines.length && lines[j + 1] === '*';
        const yearAfter = nextIsStar
          ? (j + 2 < lines.length && isYear(lines[j + 2]))
          : (j + 1 < lines.length && isYear(lines[j + 1]));
        if (!isYear(lines[j]) || yearAfter) {
          citedBy = parseInt(lines[j], 10);
          j++;
        }
      }
      if (j < lines.length && lines[j] === '*') j++;
      if (j < lines.length && isYear(lines[j])) j++;
      papers.push({ title: t, scholarAuthors: a, venueRaw: v, year: parseInt(ym[0], 10), citedBy, scholarUrl: null, citedByUrl: null });
      i = j - 1;
    }
    return { profileName: '', affiliation: '', scholarUserId: null, papers };
  }

  /** Build plausible name variants for identity confirmation. */
  function nameVariants(fullName) {
    const variants = new Set();
    const clean = (fullName || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    variants.add(clean);
    const parts = clean.split(' ').filter(Boolean);
    if (parts.length >= 2) {
      const last = parts[parts.length - 1];
      const firsts = parts.slice(0, -1);
      const initials = firsts.map((p) => p[0].toUpperCase());
      variants.add(`${initials.join('')} ${last}`);              // "AB Last"
      variants.add(`${initials.join('. ')}. ${last}`);           // "A. B. Last"
      variants.add(`${firsts[0]} ${last}`);                       // "First Last"
      variants.add(`${firsts[0][0].toUpperCase()} ${last}`);      // "F Last"
      variants.add(`${last}, ${firsts.join(' ')}`);               // "Last, First"
      variants.add(`${last} ${initials.join('')}`);               // "Last AB"
    }
    return [...variants];
  }

  /** Turn parsed papers into project paper objects. */
  function toProjectPapers(parsed) {
    return parsed.papers.map((p) => ({
      id: uid('paper'),
      title: p.title,
      year: p.year,
      venue: p.venueRaw,
      scholarAuthors: p.scholarAuthors,
      scholarCitedBy: p.citedBy,
      scholarUrl: p.scholarUrl,
      citedByUrl: p.citedByUrl || null,
      doi: null,
      openalexId: null,
      authors: [],          // filled by resolver from OpenAlex/Crossref
      authorsSource: null,
      authorsVerified: false,
      resolveStatus: 'pending',
      candidates: [],
      include: true,
      manual: false,
    }));
  }

  /** Extract the Scholar user id from any profile URL form. */
  function extractUserId(url) {
    const m = String(url || '').match(/[?&#]user=([\w-]+)/);
    return m ? m[1] : null;
  }

  /** Optional user-configured proxy endpoint (e.g. a Cloudflare Worker).
   *  It must accept ?url=<encoded target> and return the raw HTML. */
  function customProxy() {
    try { return localStorage.getItem('icr_scholar_proxy') || ''; } catch (e) { return ''; }
  }

  // Proxy builders, tried in order. A self-hosted proxy (if set) goes first
  // because it is the only reliable option; public proxies are best-effort.
  // Each builder returns {url, headers} so routes can carry required headers.
  function proxyBuilders() {
    const list = [];
    const custom = customProxy();
    if (custom) list.push((u) => ({ url: custom + (custom.includes('?') ? '&' : '?') + 'url=' + encodeURIComponent(u) }));
    // Same-origin local proxy: works automatically when the app is served by
    // serve.py (fetches from your own IP — most reliable). On github.io this
    // path 404s and is skipped, falling through to the public routes below.
    list.push((u) => ({ url: `/proxy?url=${encodeURIComponent(u)}` }));
    // Public relays. Google answers them with a robot check much of the time,
    // so they are tried together and the first real profile page is used.
    list.push((u) => ({ url: `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}` }));
    list.push((u) => ({ url: `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(u)}` }));
    list.push((u) => ({ url: `https://r.jina.ai/${u}`, headers: { 'X-Return-Format': 'html' } }));
    return list;
  }

  function pageUrl(userId, cstart) {
    return `https://scholar.google.com/citations?user=${userId}&hl=en&cstart=${cstart}&pagesize=100`;
  }

  async function fetchWithTimeout(url, ms, headers) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try { return await fetch(url, { signal: ctrl.signal, headers: headers || {} }); }
    finally { clearTimeout(timer); }
  }

  async function fetchHtml(targetUrl, onProgress = () => {}) {
    const builders = proxyBuilders();
    // Live elapsed counter so a slow attempt never looks frozen.
    let finished = false, secs = 0;
    const timer = setInterval(() => {
      if (finished) return;
      secs++;
      onProgress(`Asking Google Scholar for the profile (${secs} s)`);
    }, 1000);
    // Race all proxies at once; the first that returns real Scholar HTML wins.
    const attempts = builders.map((make) => (async () => {
      const route = make(targetUrl);
      const res = await fetchWithTimeout(route.url, 20000, route.headers);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      if (/gsc_a_tr|gsc_prf_in/.test(html)) return html;
      throw new Error('robot check');
    })());
    try {
      return await Promise.any(attempts);
    } catch (e) {
      throw new Error('Google Scholar answered with a robot check');
    } finally {
      finished = true;
      clearInterval(timer);
    }
  }

  /**
   * Fetch a full Scholar profile from just its URL, paginating through all
   * publications. Best-effort on a static host (Google may block); throws a
   * clear error if no proxy can retrieve the data.
   * @param {(msg:string)=>void} onProgress
   */
  const PAGE_TRIES = 5;
  async function fetchProfile(profileUrl, onProgress = () => {}) {
    const userId = extractUserId(profileUrl);
    if (!userId) throw new Error('That link has no "user=" part. Copy the address of the Scholar profile page and paste it again.');

    let merged = null;
    let cstart = 0;
    const MAX_PAGES = 100;   // 10,000 publications
    const seen = new Set();
    const entryKey = (p) => `${p.title}|${p.year || ''}|${p.citedBy}|${p.scholarUrl || ''}`;
    for (let page = 0; page < MAX_PAGES; page++) {
      onProgress(`Reading publications ${cstart + 1} to ${cstart + 100}`);
      let html = null;
      // Each page gets five tries with a longer wait each time: a relay that fails once
      // often answers the next time, and one refused page must not cut a long list short.
      for (let attempt = 0; attempt < PAGE_TRIES && !html; attempt++) {
        try { html = await fetchHtml(pageUrl(userId, cstart), onProgress); }
        catch (e) { if (attempt < PAGE_TRIES - 1) await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); }
      }
      if (!html) {
        if (page === 0) {
          const err = new Error('Google Scholar answered this site with a robot check, so the link could not be read here. ' +
            'Two ways still work: copy the profile page into the box below, or type the author’s name to import the publication list from OpenAlex.');
          err.__blocked = true;
          throw err;
        }
        merged.partial = true; // the pages read so far are still usable
        break;
      }
      const parsed = parseProfileHtml(html);
      // A relay that ignores the page number sends the first page again: stop there.
      const fresh = parsed.papers.filter((p) => !seen.has(entryKey(p)));
      if (page > 0 && parsed.papers.length && !fresh.length) { merged.partial = true; break; }
      for (const p of parsed.papers) seen.add(entryKey(p));
      if (!merged) merged = parsed;
      else merged.papers = merged.papers.concat(parsed.papers);
      if (parsed.papers.length < 100) break; // last page
      if (page === MAX_PAGES - 1) merged.partial = true;
      cstart += 100;
    }
    if (!merged || !merged.papers.length) throw new Error('No publications were found for that profile.');
    merged.scholarUserId = merged.scholarUserId || userId;
    return merged;
  }

  /** True for any address of a Scholar profile page. */
  function isProfileUrl(text) {
    return /^https?:\/\/scholar\.google\.[a-z.]+\/citations\?\S*user=[\w-]+\S*$/i.test(String(text || '').trim());
  }

  // Backwards-compatible alias.
  const fetchViaProxy = fetchProfile;

  window.Scholar = { parseProfileHtml, parseProfileText, nameVariants, toProjectPapers, fetchProfile, fetchViaProxy, extractUserId, customProxy, isProfileUrl };
})();
