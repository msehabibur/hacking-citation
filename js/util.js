/*
 * util.js — small shared helpers: HTTP with retry, concurrency limiting,
 * DOI normalization, title similarity, and misc formatting.
 */

// A polite contact email is sent to OpenAlex/Crossref to enter their fast pool.
// The user can override this in the UI; default is generic.
const AppConfig = {
  mailto: 'citation-report-tool@example.com',
  openAlexBase: 'https://api.openalex.org',
  crossrefBase: 'https://api.crossref.org',
  s2Base: 'https://api.semanticscholar.org/graph/v1',
  maxConcurrent: 4,
  openAlexApiKey: '',     // optional OpenAlex Premium api_key (from localStorage)
  s2ApiKey: '',           // optional Semantic Scholar API key (from localStorage)
  institutionalProxy: '', // optional EZproxy prefix for one-click full-text access
  version: '1.3.0',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fetch JSON with basic retry/backoff on 429/5xx and network errors. */
// Circuit breaker: once OpenAlex hard-throttles, stop hammering it for a
// cooldown so callers fail fast (and fall back to Crossref) instead of burning
// a minute of backoff per request. Auto-probes again after the cooldown.
const OA_RE = /api\.openalex\.org/;
const circuit = { oaConsec429: 0, oaCooldownUntil: 0 };

async function fetchJSON(url, { retries = 5, headers = {}, bypassCircuit = false, quick = false } = {}) {
  const isOA = OA_RE.test(url);
  const circuitErr = () => { const e = new Error('OpenAlex temporarily rate-limited (cooling down)'); e.__circuit = true; return e; };
  // User-initiated single calls set bypassCircuit so a button click always gets
  // a real attempt; the fast-fail is only for bulk operations mid-throttle.
  if (!bypassCircuit && isOA && Date.now() < circuit.oaCooldownUntil) throw circuitErr();
  let attempt = 0;
  let lastErr;
  while (attempt <= retries) {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json', ...headers } });
      if (res.status === 429 || res.status >= 500) {
        if (res.status === 429 && isOA) {
          circuit.oaConsec429++;
          if (circuit.oaConsec429 >= 3) circuit.oaCooldownUntil = Date.now() + 45000; // 45s breaker
        }
        // Honor Retry-After when present; otherwise exponential backoff.
        // quick mode (interactive clicks) caps the wait so the UI can fall back fast.
        const ra = parseInt(res.headers.get('Retry-After') || '', 10);
        let wait = ra ? Math.min(ra * 1000, 30000) : Math.min(1500 * 2 ** attempt, 20000);
        if (quick) wait = Math.min(wait, 2500);
        if (res.status === 429 && typeof window.__rateLimitNotify === 'function') window.__rateLimitNotify(wait);
        // If the breaker just tripped, stop retrying this call now (fail fast).
        if (!bypassCircuit && isOA && Date.now() < circuit.oaCooldownUntil) throw circuitErr();
        await sleep(wait);
        attempt++;
        continue;
      }
      if (isOA) { circuit.oaConsec429 = 0; circuit.oaCooldownUntil = 0; } // recovered
      if (!res.ok) {
        // 404 etc. — return null so callers can treat as "not found".
        if (res.status === 404) return null;
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await res.json();
    } catch (e) {
      if (e && e.__circuit) throw e;   // fast-fail: don't retry circuit trips
      lastErr = e;
      const wait = Math.min(1500 * 2 ** attempt, 12000);
      await sleep(wait);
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

/** Normalize a DOI to bare lowercase form (strip URL prefix). */
function normalizeDoi(doi) {
  if (!doi) return null;
  let d = String(doi).trim().toLowerCase();
  d = d.replace(/^https?:\/\/(dx\.)?doi\.org\//, '');
  d = d.replace(/^doi:\s*/, '');
  return d || null;
}

/** Loose title normalization for comparison. */
function normTitle(t) {
  return (t || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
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

function uid(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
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
  t = t.replace(/<\/?[a-zA-Z][^>]*>/g, '');                 // HTML tags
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
  'ζ': 'zeta', 'η': 'eta', 'θ': 'theta', 'κ': 'kappa', 'λ': 'lambda',
  'μ': 'mu', 'µ': 'mu', 'ν': 'nu', 'ξ': 'xi', 'π': 'pi', 'ρ': 'rho',
  'σ': 'sigma', 'τ': 'tau', 'φ': 'phi', 'χ': 'chi', 'ψ': 'psi', 'ω': 'omega',
  'Δ': 'Delta', 'Γ': 'Gamma', 'Θ': 'Theta', 'Λ': 'Lambda', 'Π': 'Pi',
  'Σ': 'Sigma', 'Φ': 'Phi', 'Ψ': 'Psi', 'Ω': 'Omega',
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '⁻': '-', '⁺': '+', '×': 'x', '÷': '/', '‖': '||', '∕': '/',
  'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ı': 'i',
};
function pdfSafe(s) {
  if (s == null) return s;
  return [...String(s)].map((ch) => {
    if (PDF_CHAR_MAP[ch] != null) return PDF_CHAR_MAP[ch];
    if (ch.codePointAt(0) <= 0xff) return ch;
    // Accented letters outside Latin-1 (č, ş, ń, …): strip the accent.
    const base = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    if (base && [...base].every((c) => c.codePointAt(0) <= 0xff)) return base;
    return '?';
  }).join('');
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

window.Util = {
  AppConfig, sleep, fetchJSON, mapLimit, normalizeDoi, normTitle,
  titleSimilarity, normIssn, uid, nowIso, escapeHtml, cleanText, pdfSafe,
};
