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

const NAME_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);

/** Strip accents/diacritics and lowercase. */
function foldAccents(s) {
  return (s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

/** Collapse to a clean token stream: letters and single spaces only. */
function cleanTokens(s) {
  return foldAccents(s)
    .replace(/[.\-'`]/g, ' ')     // treat punctuation as separators
    .replace(/[^a-z\s]/g, ' ')    // drop anything non-alpha
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/**
 * Parse a raw name string into { last, given: [tokens], initials: [chars] }.
 * Handles "Last, First M", "First M Last", "F. M. Last", "A Jain", etc.
 */
function parseName(raw) {
  if (!raw) return { last: '', given: [], initials: [], display: '' };
  const display = String(raw).trim();

  let lastPart, givenPart;
  if (display.includes(',')) {
    // "Last, First M"
    const [l, g] = display.split(',');
    lastPart = cleanTokens(l);
    givenPart = cleanTokens(g || '');
  } else {
    const toks = cleanTokens(display);
    if (toks.length === 0) return { last: '', given: [], initials: [], display };
    if (toks.length === 1) return { last: toks[0], given: [], initials: [], display };

    // Drop trailing suffix tokens (jr, iii, ...)
    let end = toks.length;
    while (end > 1 && NAME_SUFFIXES.has(toks[end - 1])) end--;

    // Grab the last token as surname, absorbing leading particles.
    let start = end - 1;
    while (start > 1 && NAME_PARTICLES.has(toks[start - 1])) start--;

    lastPart = toks.slice(start, end);
    givenPart = toks.slice(0, start);
  }

  const last = lastPart.join(' ');
  const given = givenPart;
  const initials = given.map((t) => t[0]).filter(Boolean);
  return { last, given, initials, display };
}

/**
 * Heuristic same-person test between two parsed names.
 * Rule: surnames must be equal, AND every shared-position initial that BOTH
 * names possess must be equal. Missing given-name info does not block a match
 * (conservative). Differing first initials => not the same person.
 */
function heuristicSame(a, b) {
  if (!a.last || !b.last) return false;
  if (a.last !== b.last) return false;

  const n = Math.min(a.initials.length, b.initials.length);
  for (let i = 0; i < n; i++) {
    if (a.initials[i] !== b.initials[i]) return false;
  }
  // Same surname + compatible initials (or one side initial-less) => match.
  return true;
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
    for (const g of aliasGroups) {
      this.groups.push({
        id: g.id,
        parsed: (g.names || []).map(parseName).filter((p) => p.last),
        names: g.names || [],
      });
    }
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
    const a = parseName(rawA);
    const b = parseName(rawB);
    if (!a.last || !b.last) return false;

    const ga = this.groupIdFor(a);
    const gb = this.groupIdFor(b);
    if (ga && gb) return ga === gb;      // both aliased: identity decided by group
    if (ga || gb) {
      // One is aliased. They match only if the other also maps into that group
      // OR they heuristically match anyway.
      return heuristicSame(a, b) || ga === gb;
    }
    return heuristicSame(a, b);
  }

  /**
   * Given two author-name lists, return the list of matched pairs
   * [{cited, citing}]. Used to surface shared authors.
   */
  sharedAuthors(citedNames, citingNames) {
    const shared = [];
    const seen = new Set();
    for (const c of citedNames) {
      for (const d of citingNames) {
        if (this.same(c, d)) {
          const key = `${c}||${d}`;
          if (!seen.has(key)) {
            seen.add(key);
            shared.push({ cited: c, citing: d });
          }
        }
      }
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

window.Names = { parseName, heuristicSame, NameMatcher, canonicalLabel, clusterNames, foldAccents };
