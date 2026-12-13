/*
 * util.js — small shared helpers: HTTP with retry, concurrency limiting,
 * DOI normalization, title similarity, and misc formatting.
 */

// A contact e-mail goes to OpenAlex and Crossref with each request, as both ask.
// The user can replace it in the UI; the default is generic.
const AppConfig = {
  mailto: 'citation-report-tool@example.com',
  openAlexBase: 'https://api.openalex.org',
  crossrefBase: 'https://api.crossref.org',
  s2Base: 'https://api.semanticscholar.org/graph/v1',
  maxConcurrent: 4,
  openAlexApiKey: '',     // optional free OpenAlex api_key (from localStorage)
  s2ApiKey: '',           // optional Semantic Scholar API key (from localStorage)
  institutionalProxy: '', // optional EZproxy prefix for one-click full-text access
  version: '1.6.1',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const REQUEST_TIMEOUT = 60000;   // a request with no answer after a minute is given up and tried again

/** fetch() that gives up after REQUEST_TIMEOUT, so a stalled connection cannot hang a run. */
async function fetchTimed(url, init) {
  if (typeof AbortController === 'undefined') return fetch(url, init);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);
  try { return await fetch(url, { ...init, signal: ctrl.signal }); }
  catch (e) {
    if (e && e.name === 'AbortError') throw new Error('The server did not answer within a minute.');
    throw e;
  } finally { clearTimeout(timer); }
}

// OpenAlex bills API use against a daily budget (1 credit per list call, 10 per
// search, single records free). Without a key the budget is 1,000 credits a day
// shared by everyone on the same network; a free key has 10,000 of its own.
// Every response reports what is left, and the app reads it from the headers.
const OA_RE = /api\.openalex\.org/;
const circuit = { oaConsec429: 0, oaCooldownUntil: 0 };
const oaBudget = { limit: null, remaining: null, resetAt: 0, spent: false };

function noteBudget(res) {
  const h = res && res.headers;
  if (!h || typeof h.get !== 'function') return;
  const num = (k) => { const v = parseInt(h.get(k) || '', 10); return Number.isFinite(v) ? v : null; };
  const rem = num('X-RateLimit-Remaining');
  const lim = num('X-RateLimit-Limit');
  const reset = num('X-RateLimit-Reset');
  if (rem == null && lim == null) return;
  if (rem != null) oaBudget.remaining = rem;
  if (lim != null) oaBudget.limit = lim;
  if (reset != null) oaBudget.resetAt = Date.now() + reset * 1000;
  if (rem != null && rem > 0) oaBudget.spent = false;
  if (typeof window.__budgetUpdate === 'function') window.__budgetUpdate(oaBudget);
}

/** Time until the OpenAlex budget resets (midnight UTC), as "5 h 12 min". */
function resetIn() {
  let ms = oaBudget.resetAt - Date.now();
  if (!(ms > 0)) {
    const now = new Date();
    ms = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime();
  }
  const min = Math.max(1, Math.round(ms / 60000));
  return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
}

async function readBody(res) {
  try { return typeof res.json === 'function' ? await res.json() : null; } catch (_) { return null; }
}

/**
 * Fetch JSON with retry and backoff on 429/5xx and network errors.
 * Options: retries, headers, bypassCircuit (a user click always gets a real
 * attempt), quick (short waits), patient (bulk paging waits out a cooldown
 * and keeps going).
 */
async function fetchJSON(url, { retries = 5, headers = {}, bypassCircuit = false, quick = false, patient = false } = {}) {
  const isOA = OA_RE.test(url);
  const circuitErr = () => { const e = new Error('OpenAlex is limiting requests for a moment'); e.__circuit = true; return e; };
  const budgetErr = () => {
    const e = new Error(`Today's OpenAlex budget is used up. It resets in ${resetIn()} (midnight UTC). ` +
      (AppConfig.openAlexApiKey ? 'The work done so far is kept, so run the analysis again after the reset.'
        : 'A free OpenAlex key gives ten times more calls a day. Add one in step 1, then run again.'));
    e.__budget = true; e.__noRetry = true; return e;
  };
  const coolDown = async () => {
    if (!isOA || bypassCircuit) return;
    const left = circuit.oaCooldownUntil - Date.now();
    if (left <= 0) return;
    if (!patient) throw circuitErr();
    await sleep(left + 250);
  };
  await coolDown();
  let attempt = 0;
  let paced = 0;
  let lastErr;
  while (attempt <= retries) {
    try {
      const res = await fetchTimed(url, { headers: { Accept: 'application/json', ...headers } });
      if (isOA) noteBudget(res);
      if (res.status === 429 || res.status >= 500) {
        const body = res.status === 429 ? await readBody(res) : null;
        const reason = body && body.reason;
        if (isOA && reason === 'daily_budget') {
          oaBudget.spent = true; oaBudget.remaining = 0;
          if (typeof window.__budgetUpdate === 'function') window.__budgetUpdate(oaBudget);
          throw budgetErr();
        }
        const ra = parseFloat((res.headers && res.headers.get && res.headers.get('Retry-After')) || '');
        // Pacing limits (requests per second, the first dollar of a new key):
        // OpenAlex says how long to wait. These do not count as failures.
        if (isOA && reason && paced < 60) {
          paced++;
          let wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 330000) : 1500;
          if (quick) wait = Math.min(wait, 2500);
          if (wait >= 3000 && typeof window.__rateLimitNotify === 'function') window.__rateLimitNotify(wait, reason);
          await sleep(wait + 100);
          continue;
        }
        if (res.status === 429 && isOA) {
          circuit.oaConsec429++;
          if (circuit.oaConsec429 >= 3) circuit.oaCooldownUntil = Date.now() + 45000;
        }
        let wait = (Number.isFinite(ra) && ra > 0) ? Math.min(ra * 1000, 30000) : Math.min(1500 * 2 ** attempt, 20000);
        if (quick) wait = Math.min(wait, 2500);
        if (res.status === 429 && typeof window.__rateLimitNotify === 'function') window.__rateLimitNotify(wait);
        await coolDown();
        await sleep(wait);
        attempt++;
        continue;
      }
      if (isOA) { circuit.oaConsec429 = 0; circuit.oaCooldownUntil = 0; }
      if (!res.ok) {
        // 404: return null so callers can treat it as "not found".
        if (res.status === 404) return null;
        const body = isOA ? await readBody(res) : null;
        let msg = `HTTP ${res.status} for ${url}`;
        if (isOA && res.status === 401) {
          msg = AppConfig.openAlexApiKey
            ? 'OpenAlex did not accept the API key (HTTP 401). Check the key in step 1.'
            : 'OpenAlex asks for a free API key for this request (HTTP 401). Add one in step 1.';
        } else if (isOA && res.status === 403 && /activat/i.test(JSON.stringify(body || ''))) {
          msg = 'This OpenAlex key is not active yet (HTTP 403). Open the e-mail from OpenAlex, click the link, then try again.';
        } else if (body && body.message) {
          msg = `OpenAlex: ${String(body.message).slice(0, 240)} (HTTP ${res.status})`;
        }
        const err = new Error(msg);
        // Permanent 4xx errors (other than 408/429) will not succeed on retry.
        if (res.status >= 400 && res.status < 500 && res.status !== 408) err.__noRetry = true;
        if (isOA && (res.status === 401 || res.status === 403)) err.__auth = true;
        throw err;
      }
      return await res.json();
    } catch (e) {
      if (e && (e.__circuit || e.__noRetry)) throw e;   // fast-fail
      lastErr = e;
      const wait = Math.min(1500 * 2 ** attempt, 12000);
      await sleep(quick ? Math.min(wait, 2500) : wait);
      attempt++;
    }
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

/**
 * Run async tasks with a bounded concurrency and an optional progress callback.
 * @param {Array<*>} items
 * @param {(item, index) => Promise<*>} worker
 * @param {{concurrency?:number, onProgress?:(done,total)=>void}} opts
 */
async function mapLimit(items, worker, { concurrency = AppConfig.maxConcurrent, onProgress } = {}) {
  const results = new Array(items.length);
  let index = 0;
  let done = 0;
  async function runner() {
    while (index < items.length) {
      const i = index++;
      try {
        results[i] = await worker(items[i], i);
      } catch (e) {
        results[i] = { __error: String(e && e.message ? e.message : e) };
      }
      done++;
      if (onProgress) onProgress(done, items.length);
    }
  }
  const n = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(Array.from({ length: n }, runner));
  return results;
}

/** Normalize a DOI to bare lowercase form (strip URL prefix and trailing punctuation). */
function normalizeDoi(doi) {
  if (!doi) return null;
  let d = String(doi).trim();
  try { d = decodeURIComponent(d); } catch (_) { /* keep raw if malformed % sequence */ }
  d = d.trim().toLowerCase();
  d = d.replace(/^https?:\/\/(dx\.|www\.)?doi\.org\//, '');
  d = d.replace(/^doi:\s*/, '');
  d = d.replace(/[.,;]+$/, '');
  return d || null;
}

/** True if the value normalizes to a syntactically valid DOI (10.xxxx/...). */
function isValidDoi(doi) {
  const d = normalizeDoi(doi);
  return !!(d && /^10\.\d{4,9}\/\S+/.test(d));
}

/** Loose title normalization for comparison. */
function normTitle(t) {
  return String(t == null ? '' : t)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Jaccard similarity over word bigrams — cheap, dependency-free, robust. */
function titleSimilarity(a, b) {
  const na = normTitle(a);
  const nb = normTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const grams = (s) => {
    const words = s.split(' ').filter(Boolean);
    const g = new Set();
    for (let i = 0; i < words.length; i++) {
      g.add(words[i]);
      if (i + 1 < words.length) g.add(words[i] + ' ' + words[i + 1]);
    }
    return g;
  };
  const ga = grams(na);
  const gb = grams(nb);
  let inter = 0;
  for (const x of ga) if (gb.has(x)) inter++;
  const union = ga.size + gb.size - inter;
  return union ? inter / union : 0;
}

function normIssn(issn) {
  if (!issn) return null;
  const s = String(issn).replace(/[^0-9xX]/g, '').toUpperCase();
  if (s.length !== 8) return String(issn).trim().toUpperCase() || null;
  return s.slice(0, 4) + '-' + s.slice(4);
}

let uidSeq = 0;
function uid(prefix = 'id') {
  uidSeq = (uidSeq + 1) % 1000000;
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}${uidSeq.toString(36)}`;
}

function nowIso() {
  return new Date().toISOString();
}

/**
 * Clean metadata text coming from APIs: strip HTML tags (e.g. <sub>, <i>,
 * <inf>), decode HTML entities, and remove simple LaTeX/markup so titles,
 * venues, and author names render as plain readable text everywhere.
 */
function cleanText(s) {
  if (s == null) return s;
  let t = String(s);
  t = t.replace(/<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^<>]*)?\/?>/g, ''); // HTML tags (keeps math like x < y > 0)
  t = t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
       .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
  t = t.replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(+n); } catch { return ''; } });
  t = t.replace(/&#x([0-9a-fA-F]+);/g, (_, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch { return ''; } });
  t = t.replace(/\$(.+?)\$/g, '$1');                          // $math$ -> inner
  t = t.replace(/\\[a-zA-Z]+\s*\{([^{}]*)\}/g, '$1');         // \cmd{x} -> x
  t = t.replace(/\\[a-zA-Z]+/g, '');                          // stray \commands
  t = t.replace(/[{}]/g, '');
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

/**
 * Make text safe for jsPDF's built-in (Latin-1 only) fonts. Greek letters,
 * math symbols, sub/superscripts, and smart punctuation otherwise render as
 * garbage (e.g. β → ², ≥ → "e). Transliterates to readable ASCII equivalents.
 */
const PDF_CHAR_MAP = {
  '≥': '>=', '≤': '<=', '≠': '!=', '≈': '~', '∼': '~', '±': '+/-',
  '–': '-', '—': '-', '−': '-', '‑': '-', '…': '...',
  '“': '"', '”': '"', '‘': "'", '’': "'", '′': "'", '″': '"',
  '→': '->', '←': '<-', '↔': '<->', '⇒': '=>',
  'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'ε': 'epsilon',
  'ζ': 'zeta', 'η': 'eta', 'θ': 'theta', 'ι': 'iota', 'κ': 'kappa', 'λ': 'lambda',
  'μ': 'mu', 'µ': 'mu', 'ν': 'nu', 'ξ': 'xi', 'ο': 'o', 'π': 'pi', 'ρ': 'rho',
  'σ': 'sigma', 'ς': 'sigma', 'τ': 'tau', 'υ': 'upsilon', 'φ': 'phi', 'ϕ': 'phi', 'χ': 'chi', 'ψ': 'psi', 'ω': 'omega',
  'Α': 'Alpha', 'Β': 'Beta', 'Γ': 'Gamma', 'Δ': 'Delta', 'Ε': 'Epsilon', 'Ζ': 'Zeta', 'Η': 'Eta',
  'Θ': 'Theta', 'Ι': 'Iota', 'Κ': 'Kappa', 'Λ': 'Lambda', 'Μ': 'Mu', 'Ν': 'Nu', 'Ξ': 'Xi',
  'Π': 'Pi', 'Ρ': 'Rho', 'Σ': 'Sigma', 'Τ': 'Tau', 'Υ': 'Upsilon', 'Φ': 'Phi', 'Χ': 'Chi', 'Ψ': 'Psi', 'Ω': 'Omega',
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '⁻': '-', '⁺': '+', '×': 'x', '÷': '/', '‖': '||', '∕': '/',
  '∞': 'inf', '∂': 'd', '∇': 'grad', '∈': 'in', '⟨': '<', '⟩': '>', '•': '-', '·': '-',
  'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ı': 'i', 'ø': 'o', 'Ø': 'O', 'ß': 'ss', 'æ': 'ae', 'Æ': 'AE', 'œ': 'oe', 'Œ': 'OE',
};
function pdfSafe(s) {
  if (s == null) return s;
  return [...String(s)].map((ch) => {
    if (PDF_CHAR_MAP[ch] != null) return PDF_CHAR_MAP[ch];
    if (ch.codePointAt(0) <= 0xff) return ch;
    // Accented letters outside Latin-1 (č, ş, ń, …): strip the accent.
    const base = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    if (base && [...base].every((c) => c.codePointAt(0) <= 0xff)) return base;
    return '?';
  }).join('');
}

/** 48213 -> "48,213". */
function fmtInt(n) {
  const v = Number(n);
  if (Number.isFinite(v)) return v.toLocaleString('en-US');
  return n == null || (typeof n === 'number' && Number.isNaN(n)) ? '' : String(n);
}

/** Run fn once the calls stop for `ms`. */
function debounce(fn, ms = 200) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A paper that counts: ticked in step 3, and no second entry of another paper (see Resolver.linkDuplicates). */
function counted(p) { return !!(p && p.include && !p.duplicateOf); }

/**
 * A paper whose citations can be read: counted, matched to an OpenAlex record,
 * with an author list. A tentative match (resolveStatus "ambiguous") waits
 * until the user confirms it in step 3.
 */
function ready(p) { return counted(p) && !!(p.authorsVerified && p.openalexId) && p.resolveStatus !== 'ambiguous'; }

window.Util = {
  AppConfig, sleep, fetchJSON, mapLimit, normalizeDoi, isValidDoi, normTitle, counted, ready,
  titleSimilarity, normIssn, uid, nowIso, escapeHtml, cleanText, pdfSafe,
  oaBudget, resetIn, fmtInt, debounce,
};
