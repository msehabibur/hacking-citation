/*
 * names.js — author-name normalization and matching.
 *
 * This module is the heart of the independence classification. Its job is to
 * decide whether two author-name strings refer to the same person, using a
 * conservative heuristic that is deliberately biased toward calling a match
 * (i.e. toward labelling a citation "dependent") when identity is uncertain.
 * That bias is intentional: citation-integrity analysis requires that we NEVER
 * over-count independent citations. Over-calling "dependent" is the safe direction.
 *
 * User-defined alias groups always override the heuristic.
 */

const NAME_PARTICLES = new Set([
  'van', 'von', 'der', 'den', 'de', 'di', 'da', 'del', 'della', 'la', 'le',
  'du', 'dos', 'das', 'bin', 'ibn', 'al', 'el', 'ter', 'ten', 'op', 'st',
]);

const NAME_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const CREDENTIAL_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v', 'phd', 'md', 'do', 'dds', 'dvm', 'rn', 'frs']);
const JUNK_AUTHORS = new Set(['et al', 'anonymous', 'unknown']);
// A first given name that one person writes on some papers and leaves out on
// others: "Md. Habibur Rahman" and "Habibur Rahman".
const GIVEN_PREFIXES = new Set(['md', 'mohd', 'mohammad', 'mohammed', 'muhammad', 'muhammed', 'mohamed', 'mst']);

const EXTRA_FOLD = {
  'ł': 'l', 'ø': 'o', 'đ': 'd', 'ı': 'i', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ð': 'd', 'þ': 'th',
};

/** Strip accents/diacritics, fold non-decomposing Latin characters, and lowercase. */
function foldAccents(s) {
  return String(s == null ? '' : s)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[łøđıßæœðþ]/g, (ch) => EXTRA_FOLD[ch] || ch);
}

/** Normalize an ORCID string to bare 0000-0000-0000-000X form, or null. */
function normalizeOrcid(raw) {
  if (!raw) return null;
  const m = String(raw).trim().toUpperCase().match(/(\d{4}-\d{4}-\d{4}-\d{3}[\dX])/);
  return m ? m[1] : null;
}

/** Collapse to a clean token stream; optionally keep hyphens intact inside words. */
function cleanTokens(s, keepHyphens = false) {
  // Join intra-word apostrophes so O'Brien / D'Angelo stay a single surname token.
  let t = foldAccents(s).replace(/([a-z])['’`]([a-z])/g, '$1$2');
  t = keepHyphens
    ? t.replace(/[.'`]/g, ' ').replace(/[^a-z\-\s]/g, ' ').replace(/(^|\s)-+|-+(\s|$)/g, ' ')
    : t.replace(/[.\-'`’]/g, ' ').replace(/[^a-z\s]/g, ' ');
  return t.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
}

/** True when all tokens in a comma segment are generational/credential suffixes. */
function isSuffixOnly(segment) {
  const toks = cleanTokens(segment);
  return toks.length > 0 && toks.every((t) => CREDENTIAL_SUFFIXES.has(t));
}

/** Expand Google-Scholar-style concatenated initials ("MH Rahman" -> ["m","h"]). */
function expandGivenInitials(rawGiven, givenTokens, wholeNameAllCaps, fromComma = false) {
  if (wholeNameAllCaps) return givenTokens.map((t) => t[0]).filter(Boolean);
  // Extract raw word tokens preserving original case (splitting on space/period/hyphen).
  const rawWords = String(rawGiven || '')
    .replace(/([A-Za-z])['’`]([A-Za-z])/g, '$1$2')
    .split(/[\s.\-]+/)
    .map((w) => w.replace(/[^A-Za-z]/g, ''))
    .filter(Boolean);
  const out = [];
  for (let i = 0; i < rawWords.length; i++) {
    const w = rawWords[i];
    const low = w.toLowerCase();
    // Only drop trailing generational suffix in comma format ("Smith, John Jr.").
    if (fromComma && i === rawWords.length - 1 && i > 0 && NAME_SUFFIXES.has(low)) continue;
    // Mixed-case full name with an ALL-CAPS 2-3 letter given token like "MH" or "AB".
    if (/^[A-Z]{2,3}$/.test(w)) {
      for (const ch of low) out.push(ch);
    } else {
      out.push(low[0]);
    }
  }
  return out.length ? out : givenTokens.map((t) => t[0]).filter(Boolean);
}

/**
 * Parse a raw name string into { last, given: [tokens], initials: [chars] }.
 * Handles "Last, First M", "First M Last", "F. M. Last", "MH Rahman",
 * "John Smith, Jr.", "Ana Garcia-Lopez", "Conan O'Brien", etc.
 */
function parseName(raw) {
  if (!raw) return { last: '', given: [], initials: [], display: '' };
  const display = String(raw).trim();
  const letters = display.replace(/[^A-Za-z]/g, '');
  const wholeAllCaps = letters.length > 1 && letters === letters.toUpperCase();
  const flatCheck = cleanTokens(display).join(' ');
  if (!flatCheck) {
    // A name in a script the tokenizer does not read (Chinese, Cyrillic, Arabic, ...):
    // the whole name is the key, so two identical spellings are the same person.
    const whole = display.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return { last: /\p{L}/u.test(whole) ? whole : '', given: [], initials: [], display };
  }
  if (JUNK_AUTHORS.has(flatCheck)) {
    return { last: '', given: [], initials: [], display };
  }

  let lastPart, givenPart, rawGivenForInitials = '', fromComma = false;
  const commaParts = display.split(',').map((s) => s.trim()).filter(Boolean);
  // Drop trailing suffix-only comma segments ("John Smith, Jr." or "Smith, John, III").
  while (commaParts.length > 1 && isSuffixOnly(commaParts[commaParts.length - 1])) {
    commaParts.pop();
  }

  if (commaParts.length >= 2) {
    // "Last, First M"
    fromComma = true;
    lastPart = cleanTokens(commaParts[0]);
    rawGivenForInitials = commaParts.slice(1).join(' ');
    givenPart = cleanTokens(rawGivenForInitials);
    while (givenPart.length > 1 && NAME_SUFFIXES.has(givenPart[givenPart.length - 1])) givenPart.pop();
  } else {
    const single = commaParts[0] || display;
    const kept = cleanTokens(single, true);
    if (kept.length === 0) return { last: '', given: [], initials: [], display };
    if (kept.length === 1) {
      return { last: kept[0].replace(/-/g, ' ').trim(), given: [], initials: [], display };
    }

    // Drop trailing suffix tokens (jr, iii, ...)
    let end = kept.length;
    while (end > 1 && NAME_SUFFIXES.has(kept[end - 1])) end--;

    // Grab the last token (keeping hyphenated surname together) and leading particles.
    let start = end - 1;
    while (start > 1 && NAME_PARTICLES.has(kept[start - 1])) start--;

    lastPart = kept.slice(start, end).flatMap((t) => t.split('-').filter(Boolean));
    givenPart = kept.slice(0, start).flatMap((t) => t.split('-').filter(Boolean));
    // Recover raw given substring (preserving case) for Scholar concatenated-initial detection.
    const rawParts = single.trim().split(/\s+/);
    const tailCount = kept.length - start;
    rawGivenForInitials = rawParts.slice(0, Math.max(0, rawParts.length - tailCount)).join(' ');
  }

  const last = lastPart.join(' ');
  const given = givenPart;
  const initials = expandGivenInitials(rawGivenForInitials, given, wholeAllCaps, fromComma);
  return { last, given, initials, display };
}

function initialsCompatible(initsA, initsB) {
  const n = Math.min(initsA.length, initsB.length);
  for (let i = 0; i < n; i++) {
    if (initsA[i] !== initsB[i]) return false;
  }
  return true;
}

/**
 * True when x starts with a given name that y leaves out: a prefix such as
 * "Md." ("Md. Habibur Rahman", "Habibur Rahman"), or an initial in front of the
 * same full given name ("J. Robert Smith", "Robert Smith").
 */
function leadDropped(x, y) {
  if (x.given.length < 2 || !y.given.length) return false;
  const lead = x.given[0];
  const prefix = GIVEN_PREFIXES.has(lead);
  if (!prefix && !(lead.length === 1 && x.given[1].length > 1 && x.given[1] === y.given[0])) return false;
  // "MD" in capitals is read as two initials, so the rest starts after them.
  const rest = x.initials.slice(Math.max(1, x.initials.length - x.given.length + 1));
  return initialsCompatible(rest, y.initials);
}

/** How two given-name tokens agree: 'full' (the same word), 'init' (an initial of it), or null. */
function tokenMatch(s, t) {
  if (s === t) return s.length > 1 ? 'full' : 'init';
  if (s.length === 1 || t.length === 1) return s[0] === t[0] ? 'init' : null;
  return GIVEN_PREFIXES.has(s) && GIVEN_PREFIXES.has(t) && s[0] === t[0] ? 'init' : null;
}

/** Compare two given-name lists. @returns {'full'|'weak'|null} */
function givenRelation(ga, gb) {
  if (!ga.length || !gb.length) return 'weak';            // a surname alone fits anyone with it
  const [s, l] = ga.length <= gb.length ? [ga, gb] : [gb, ga];
  if (!tokenMatch(s[0], l[0])) return null;
  let full = 0, j = 0;
  for (const tok of s) {
    // Each name of the shorter form has to appear, in order, in the longer one.
    let m = null;
    while (j < l.length && !(m = tokenMatch(tok, l[j]))) j++;
    if (!m) return null;
    if (m === 'full') full++;
    j++;
  }
  return s.length === l.length && full > 0 ? 'full' : 'weak';
}

/**
 * How strongly two parsed names point to one person, for joining the records
 * of one coauthor: 'full' when the surname and a full given name agree and no
 * part disagrees, 'weak' when only initials or part of the name agree, null
 * when the names disagree.
 */
function nameRelation(a, b) {
  if (!a.last || !b.last) return null;
  const whole = (p) => p.given.join('') + ' ' + p.last.replace(/ /g, '');
  // "Sung-Wook Hong" and "Sungwook Hong", "Ana Garcia-Lopez" and "Ana Garcia Lopez".
  if (whole(a) === whole(b) || [...a.given, a.last].join(' ') === [...b.given, b.last].join(' ')) {
    return a.given.some((t) => t.length > 1) ? 'full' : 'weak';
  }
  if (a.last !== b.last) return heuristicSame(a, b) ? 'weak' : null;
  // Initials written together ("MH Rahman") are compared one by one.
  const split = (p) => (p.initials.length > p.given.length ? p.initials : p.given);
  const ga = split(a), gb = split(b);
  let best = givenRelation(ga, gb);
  // One side may leave out the first given name: a prefix ("Md."), or an initial
  // in front of a full name. The initial counts only when the full name agrees.
  for (const [x, y] of [[ga, gb], [gb, ga]]) {
    if (best === 'full' || x.length < 2) continue;
    const prefix = GIVEN_PREFIXES.has(x[0]);
    if (!prefix && !(x[0].length === 1 && x[1].length > 1)) continue;
    const r = givenRelation(x.slice(1), y);
    if (r === 'full' || (r === 'weak' && prefix && !best)) best = r;
  }
  return best;
}

/**
 * Heuristic same-person test between two parsed names.
 * Rule: surnames must be equal (including compound surname match such as
 * "Ana Garcia-Lopez" vs "Ana Garcia Lopez"), AND every shared-position initial
 * that BOTH names possess must be equal. Missing given-name info does not block
 * a match (conservative). Differing first initials => not the same person.
 */
function heuristicSame(a, b) {
  if (!a.last || !b.last) return false;
  if (a.last === b.last) {
    return initialsCompatible(a.initials, b.initials) || leadDropped(a, b) || leadDropped(b, a);
  }
  // Compound surname fallback: "Ana Garcia-Lopez" (last="garcia lopez", given=["ana"])
  // vs "Ana Garcia Lopez" (last="lopez", given=["ana","garcia"]).
  if (a.last.includes(' ') && b.given.length >= 1) {
    const combinedB = `${b.given[b.given.length - 1]} ${b.last}`;
    if (combinedB === a.last) {
      return initialsCompatible(a.initials, b.initials.slice(0, Math.max(0, b.initials.length - 1)));
    }
  }
  if (b.last.includes(' ') && a.given.length >= 1) {
    const combinedA = `${a.given[a.given.length - 1]} ${a.last}`;
    if (combinedA === b.last) {
      return initialsCompatible(a.initials.slice(0, Math.max(0, a.initials.length - 1)), b.initials);
    }
  }
  return false;
}

/**
 * NameMatcher holds user-confirmed alias groups and resolves canonical
 * identities. Each alias group is a list of name strings the user has
 * confirmed to be one person.
 */
class NameMatcher {
  /** @param {Array<{id:string, names:string[]}>} aliasGroups */
  constructor(aliasGroups = []) {
    this.groups = [];
    for (const g of (aliasGroups || [])) {
      if (!g || !Array.isArray(g.names)) continue;
      const names = g.names.filter((n) => typeof n === 'string' && n.trim());
      this.groups.push({ id: g.id, parsed: names.map(parseName).filter((p) => p.last), names });
    }
    // The same names come up thousands of times in one analysis, so each raw
    // string is parsed and looked up in the alias groups only once.
    this._parsed = new Map();
    this._group = new Map();
  }

  _parse(raw) {
    let p = this._parsed.get(raw);
    if (!p) {
      if (this._parsed.size > 500000) { this._parsed.clear(); this._group.clear(); }
      p = parseName(raw);
      this._parsed.set(raw, p);
    }
    return p;
  }

  _groupOf(raw, parsed) {
    if (!this.groups.length) return null;
    let g = this._group.get(raw);
    if (g === undefined) { g = this.groupIdFor(parsed); this._group.set(raw, g); }
    return g;
  }

  /** Return the alias-group id a name belongs to, or null. */
  groupIdFor(parsed) {
    for (const g of this.groups) {
      for (const p of g.parsed) {
        // Exact normalized string match OR heuristic same within the group.
        if (heuristicSame(parsed, p)) return g.id;
      }
    }
    return null;
  }

  /** True if two raw name strings refer to the same person. */
  same(rawA, rawB) {
    const a = this._parse(rawA);
    const b = this._parse(rawB);
    if (!a.last || !b.last) return false;

    const ga = this._groupOf(rawA, a);
    const gb = this._groupOf(rawB, b);
    if (ga && gb) return ga === gb;      // both aliased: identity decided by group
    return heuristicSame(a, b);
  }

  /** Surname keys under which a name can match another one (see heuristicSame). */
  _keys(parsed) {
    if (!parsed.given.length) return [parsed.last];
    return [parsed.last, `${parsed.given[parsed.given.length - 1]} ${parsed.last}`];
  }

  /**
   * Index a name list by surname. A paper's author list is compared with the
   * author lists of all its citing papers, and with the index each comparison
   * looks up a few names where it used to test every pair.
   */
  indexNames(names) {
    const byKey = new Map();
    const grouped = [];
    (names || []).forEach((raw, i) => {
      const p = this._parse(raw);
      if (!p.last) return;
      for (const k of this._keys(p)) {
        const arr = byKey.get(k);
        if (arr) arr.push(i); else byKey.set(k, [i]);
      }
      if (this._groupOf(raw, p)) grouped.push(i);
    });
    return { names: names || [], byKey, grouped };
  }

  /**
   * Given two author-name lists, return the list of matched pairs
   * [{cited, citing}]. The cited list may be an index from indexNames().
   */
  sharedAuthors(citedNames, citingNames) {
    const idx = citedNames && citedNames.byKey ? citedNames : this.indexNames(citedNames);
    const hits = [];
    (citingNames || []).forEach((d, j) => {
      const p = this._parse(d);
      if (!p.last) return;
      const cand = new Set();
      for (const k of this._keys(p)) {
        const arr = idx.byKey.get(k);
        if (arr) for (const i of arr) cand.add(i);
      }
      if (idx.grouped.length && this._groupOf(d, p)) for (const i of idx.grouped) cand.add(i);
      for (const i of cand) if (this.same(idx.names[i], d)) hits.push([i, j]);
    });
    hits.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const shared = [];
    const seen = new Set();
    for (const [i, j] of hits) {
      const c = idx.names[i], d = citingNames[j];
      const key = `${c}||${d}`;
      if (!seen.has(key)) { seen.add(key); shared.push({ cited: c, citing: d }); }
    }
    return shared;
  }
}

/** A short, human-readable canonical label for a name (for de-duping UI lists). */
function canonicalLabel(raw) {
  const p = parseName(raw);
  if (!p.last) return String(raw || '').trim();
  const inits = p.initials.join('');
  return `${p.last}|${inits}`;
}

/** Cluster a flat list of names into probable-same-person groups (no aliases). */
function clusterNames(rawNames) {
  const matcher = new NameMatcher([]);
  const clusters = [];
  for (const raw of rawNames) {
    let placed = false;
    for (const cl of clusters) {
      if (matcher.same(cl.rep, raw)) {
        cl.variants.add(raw);
        // Prefer the longest (most complete) form as representative.
        if (raw.length > cl.rep.length) cl.rep = raw;
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push({ rep: raw, variants: new Set([raw]) });
  }
  return clusters.map((c) => ({ rep: c.rep, variants: [...c.variants] }));
}

window.Names = { parseName, heuristicSame, nameRelation, NameMatcher, canonicalLabel, clusterNames, foldAccents, normalizeOrcid };
