/*
 * profile.js — the research profile behind a publication list: the research
 * areas of the papers, the coauthors with their affiliations, and the
 * coauthor network.
 *
 * Everything here is computed from the verified author lists of the profile's
 * papers. A coauthor is identified without any input from the user: by the
 * OpenAlex author id, by the ORCID, and by the name, so one person with two
 * database records or two affiliations is listed once.
 */
(function () {
  const BIG_TEAM = 30;      // above this many authors a paper adds no coauthors and no coauthor links
  const GRAPH_NODES = 40;   // coauthors drawn in the network
  const KEYWORD_NODES = 24; // keywords drawn in the keyword map
  const PAPER_NODES = 40;   // papers drawn in the paper graph
  const PAPER_LINKS = 80;   // links drawn in the paper graph

  /** The bare OpenAlex work id of an id or its URL. */
  function workId(id) {
    const m = String(id || '').match(/W\d+$/i);
    return m ? m[0].toUpperCase() : null;
  }

  /** The bare OpenAlex author id of an id or its URL. */
  function bareId(id) {
    const m = String(id || '').match(/A\d+$/i);
    return m ? m[0].toUpperCase() : null;
  }

  /** A paper of the report: ticked, no repeated entry, and no tentative match (its OpenAlex record may be another paper). */
  const shown = (p) => window.Util.counted(p) && p.resolveStatus !== 'ambiguous';

  function includedPapers(project) {
    // A tentative match is left out until it is confirmed: its author list may belong to another paper.
    return (project.papers || []).filter((p) => window.Util.counted(p) && p.resolveStatus !== 'ambiguous' && (p.authors || []).length);
  }

  /** A test for "this author is the profile owner", by name form. */
  function ownerTest(project) {
    const m = project.meta || {};
    const names = [m.authorConfirmedName, ...(m.authorNameVariants || [])].filter(Boolean);
    const matcher = new window.Names.NameMatcher([]);
    const parsed = names.map(window.Names.parseName).filter((p) => p.last);
    return {
      same: (name) => names.some((v) => matcher.same(v, name)),
      relation: (p) => best(parsed.map((o) => window.Names.nameRelation(o, p))),
    };
  }

  /** The stronger of several name relations: 'full', then 'weak', then null. */
  function best(list) {
    return list.includes('full') ? 'full' : (list.includes('weak') ? 'weak' : null);
  }

  function intersects(a, b) {
    const [s, l] = a.size <= b.size ? [a, b] : [b, a];
    for (const x of s) if (l.has(x)) return true;
    return false;
  }

  /**
   * Group the author entries of all papers into people.
   *
   * 1. Entries with the same OpenAlex author id or the same ORCID are one person.
   * 2. The profile owner is the group that fits the owner's name and is on the
   *    most papers, with every other fitting group that is on other papers.
   * 3. Two groups whose names fit are one person: the databases often keep two
   *    records of one author, an author who moves gets a new affiliation, and a
   *    paper may print a short form ("E. H. Chowdhury"). A name that fits two
   *    different people joins the one it shares an institution or a coauthor
   *    with. Two different ORCIDs need the same full name and such a link.
   * Two authors of the same paper are never joined.
   *
   * @returns {{groups: Array, owner: object|null}}
   */
  /**
   * The papers whose authors are counted as coauthors. A paper with more than BIG_TEAM
   * authors, such as a consortium or hackathon report, is left out, unless every paper is
   * that large.
   */
  function coauthorPapers(project) {
    const all = includedPapers(project);
    const small = all.filter((p) => p.authors.length <= BIG_TEAM);
    return small.length ? small : all;
  }

  function people(project) {
    const N = window.Names;
    const parent = new Map();
    const add = (k) => { if (!parent.has(k)) parent.set(k, k); return k; };
    const find = (k) => { while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); } return k; };
    const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent.set(b, a); return a; };

    // Step 1: one key per entry, joined through the identifiers.
    const entries = [];
    for (const paper of coauthorPapers(project)) {
      const orcidUse = new Map();
      for (const a of paper.authors) if (a && a.orcid) orcidUse.set(a.orcid, (orcidUse.get(a.orcid) || 0) + 1);
      for (const a of paper.authors) {
        if (!a || !a.name) continue;
        const parsed = N.parseName(a.name);
        if (!parsed.last) continue;
        const id = bareId(a.openalexId);
        // An ORCID printed on two authors of one paper is an error in the record.
        const orcid = a.orcid && orcidUse.get(a.orcid) === 1 ? a.orcid : null;
        const keys = [];
        if (id) keys.push(add('A:' + id));
        if (orcid) keys.push(add('O:' + orcid));
        if (!keys.length) keys.push(add('N:' + [...parsed.given, parsed.last].join(' ')));
        if (keys.length === 2) union(keys[0], keys[1]);
        entries.push({ a, paper, key: keys[0], parsed, id, orcid });
      }
    }

    const groups = () => {
      const map = new Map();
      const onPaper = new Map();
      for (const e of entries) {
        const root = find(e.key);
        let g = map.get(root);
        if (!g) { g = { root, entries: [], parsed: new Map(), papers: new Set(), inst: new Set(), orcids: new Set(), mates: new Set() }; map.set(root, g); }
        g.entries.push(e);
        g.parsed.set(e.a.name, e.parsed);
        g.papers.add(e.paper.id);
        if (e.orcid) g.orcids.add(e.orcid);
        for (const inst of (e.a.institutions || [])) g.inst.add(inst);
        if (e.paper.authors.length <= BIG_TEAM) {
          const set = onPaper.get(e.paper.id);
          if (set) set.add(root); else onPaper.set(e.paper.id, new Set([root]));
        }
      }
      for (const set of onPaper.values()) for (const r of set) for (const q of set) if (q !== r) map.get(r).mates.add(q);
      return map;
    };
    const relation = (g, h) => {
      const out = [];
      for (const p of g.parsed.values()) for (const q of h.parsed.values()) {
        const r = N.nameRelation(p, q);
        if (r === 'full') return 'full';
        out.push(r);
      }
      return best(out);
    };

    // Step 2: the profile owner.
    const test = ownerTest(project);
    let ownerRoot = null;
    const ownerPapers = new Set();
    const fits = [...groups().values()]
      .map((g) => ({ g, rel: best([...g.parsed.values()].map(test.relation)) || ([...g.parsed.keys()].some(test.same) ? 'weak' : null) }))
      .filter((x) => x.rel)
      .sort((x, y) => (x.rel === y.rel ? y.g.papers.size - x.g.papers.size : (x.rel === 'full' ? -1 : 1)));
    for (const { g } of fits) {
      if (intersects(g.papers, ownerPapers)) continue;   // listed next to the owner: another person
      for (const id of g.papers) ownerPapers.add(id);
      ownerRoot = ownerRoot === null ? g.root : union(ownerRoot, g.root);
    }

    // Step 3, repeated until nothing changes: a join can bring the shared
    // coauthor that the next join needs.
    for (let pass = 0; pass < 8; pass++) {
      const map = groups();
      const owner = ownerRoot === null ? null : find(ownerRoot);
      const bySurname = new Map();
      for (const g of map.values()) {
        if (g.root === owner) continue;
        g.mates.delete(owner);
        for (const last of new Set([...g.parsed.values()].map((p) => p.last))) {
          const list = bySurname.get(last);
          if (list) list.push(g); else bySurname.set(last, [g]);
        }
      }
      const partners = new Map();   // group -> Map(other group -> {rel, evidence})
      const link = (g, h, info) => { const m = partners.get(g); if (m) m.set(h, info); else partners.set(g, new Map([[h, info]])); };
      for (const list of bySurname.values()) {
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
          const g = list[i], h = list[j];
          if (g === h || (partners.get(g) && partners.get(g).has(h))) continue;
          if (intersects(g.papers, h.papers)) continue;
          const rel = relation(g, h);
          if (!rel) continue;
          const evidence = intersects(g.inst, h.inst) || intersects(g.mates, h.mates);
          const twoOrcids = g.orcids.size > 0 && h.orcids.size > 0 && !intersects(g.orcids, h.orcids);
          if (twoOrcids && !(rel === 'full' && evidence)) continue;
          link(g, h, { rel, evidence }); link(h, g, { rel, evidence });
        }
      }
      // A group joins another only when it points to one person: all the groups it
      // fits also fit each other, or one of them alone shares an institution or a coauthor.
      const accepts = (g, h) => {
        const m = partners.get(g);
        const all = [...m.keys()];
        if (all.every((x) => all.every((y) => x === y || partners.get(x).has(y)))) return true;
        const proven = all.filter((x) => m.get(x).evidence);
        return proven.length === 1 && proven[0] === h;
      };
      const joins = [];
      for (const [g, m] of partners) for (const [h, info] of m) if (accepts(g, h) && accepts(h, g)) joins.push([g, h, info.evidence]);
      if (!joins.length) break;
      // Joins with a shared institution or coauthor go first. A join that would put
      // two authors of one paper into one person is left out.
      joins.sort((x, y) => (y[2] ? 1 : 0) - (x[2] ? 1 : 0) || y[0].papers.size + y[1].papers.size - x[0].papers.size - x[1].papers.size);
      const papersOf = new Map([...map.values()].map((g) => [g.root, g.papers]));
      let joined = 0;
      for (const [g, h] of joins) {
        const a = find(g.root), b = find(h.root);
        if (a === b || intersects(papersOf.get(a), papersOf.get(b))) continue;
        union(a, b);
        papersOf.set(a, new Set([...papersOf.get(a), ...papersOf.get(b)]));
        joined++;
      }
      if (!joined) break;
    }

    const map = groups();
    const owner = ownerRoot === null ? null : find(ownerRoot);
    return { groups: [...map.values()].filter((g) => g.root !== owner), owner: owner === null ? null : map.get(owner) };
  }

  /**
   * Every coauthor of the profile, one entry per person.
   * @returns {Array<{key, name, variants, openalexId, openalexIds, orcid, orcids, affiliation,
   *   affiliations, institutions, country, papers, paperIds, firstYear, lastYear}>} sorted by shared papers
   */
  function coauthors(project) {
    const top = (map) => [...map.entries()].sort((p, q) => q[1] - p[1])[0];
    return people(project).groups.map((g) => {
      const names = new Map(), ids = new Map(), orcids = new Map(), inst = new Map(), countries = new Map();
      const paperIds = [], years = [];
      const seen = new Set();
      for (const e of g.entries) {
        if (seen.has(e.paper.id)) continue;      // listed twice on one paper
        seen.add(e.paper.id);
        const year = e.paper.year || 0;
        names.set(e.a.name, (names.get(e.a.name) || 0) + 1);
        if (e.id) ids.set(e.id, (ids.get(e.id) || 0) + 1);
        if (e.orcid) orcids.set(e.orcid, (orcids.get(e.orcid) || 0) + 1);
        paperIds.push(e.paper.id);
        if (year) years.push(year);
        (e.a.institutions || []).forEach((name, i) => {
          const x = inst.get(name) || { name, count: 0, first: year || Infinity, last: 0, country: null };
          x.count++; x.first = Math.min(x.first, year || Infinity); x.last = Math.max(x.last, year);
          x.country = x.country || (e.a.institutionCountries || [])[i] || null;
          inst.set(name, x);
        });
        for (const c of (e.a.countries || [])) {
          const x = countries.get(c) || { count: 0, last: 0 };
          x.count++; x.last = Math.max(x.last, year);
          countries.set(c, x);
        }
      }
      // The affiliation and country shown are those on the most recent shared paper.
      const recent = (p, q) => q.last - p.last || q.count - p.count;
      const affiliations = [...inst.values()].sort(recent)
        .map((x) => ({ name: x.name, country: x.country, firstYear: Number.isFinite(x.first) ? x.first : null, lastYear: x.last || null, papers: x.count }));
      const countryList = [...countries.entries()].sort((p, q) => recent(p[1], q[1])).map(([c]) => c);
      const variants = [...names.keys()];
      // The longest spelling is the most complete one.
      const name = variants.slice().sort((p, q) => q.length - p.length || names.get(q) - names.get(p))[0];
      const openalexId = ids.size ? top(ids)[0] : null;
      const orcid = orcids.size ? top(orcids)[0] : null;
      return {
        key: openalexId || orcid || name,
        name,
        variants,
        openalexId,
        openalexIds: [...ids.keys()],
        orcid,
        orcids: [...orcids.keys()],
        affiliation: affiliations.length ? affiliations[0].name : null,
        affiliations,
        institutions: affiliations.map((x) => x.name),
        country: (affiliations.length && affiliations[0].country) || countryList[0] || null,   // the country of the affiliation shown
        papers: paperIds.length,
        paperIds,
        firstYear: years.length ? Math.min(...years) : null,
        lastYear: years.length ? Math.max(...years) : null,
      };
    }).sort((p, q) => q.papers - p.papers || p.name.localeCompare(q.name));
  }

  function tally(map, key) { if (key) map.set(key, (map.get(key) || 0) + 1); }
  function ranked(map) { return [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)); }

  /**
   * The citations of each counted paper. After an analysis these are the citing
   * papers it found, with the independent ones. Before it they are the counts
   * of the imported profile; the entries of one paper are added up.
   * @returns {{of: Map<string,{total:number, independent:number|null}>, source:'analysis'|'profile'}}
   */
  function citationCounts(project) {
    const of = new Map();
    const a = project.analysis;
    const rows = a && (Array.isArray(a.perPaper) ? a.perPaper : (a.summary && a.summary.perPaper));
    if (Array.isArray(rows) && rows.length) {
      for (const r of rows) if (r && r.paperId) of.set(r.paperId, { total: r.total || 0, independent: r.independent || 0 });
      return { of, source: 'analysis' };
    }
    const num = (p) => (typeof p.scholarCitedBy === 'number' ? p.scholarCitedBy : (typeof p.oaCitedBy === 'number' ? p.oaCitedBy : 0));
    for (const p of (project.papers || [])) {
      if (!p || !p.include) continue;
      const id = p.duplicateOf || p.id;
      const x = of.get(id) || { total: 0, independent: null };
      x.total += num(p);
      of.set(id, x);
    }
    return { of, source: 'profile' };
  }

  /** Add one paper to the row of an area or a keyword. */
  function addTo(map, name, c, paperId) {
    if (!name) return null;
    const key = String(name).toLowerCase();
    let row = map.get(key);
    if (!row) { row = { key, name, count: 0, citations: 0, independent: null, paperIds: [] }; map.set(key, row); }
    row.count++;
    row.citations += c.total;
    // Independent citations are known after the analysis only.
    if (c.independent != null) row.independent = (row.independent || 0) + c.independent;
    row.paperIds.push(paperId);
    return row;
  }
  function rows(map) {
    return [...map.values()].map((r) => ({ ...r, perPaper: r.count ? Math.round(10 * r.citations / r.count) / 10 : 0 }))
      .sort((a, b) => b.count - a.count || b.citations - a.citations || a.name.localeCompare(b.name));
  }

  /**
   * Research areas of the papers, from the topic OpenAlex assigns to each one,
   * with the papers and the citations of each area.
   * @returns {{fields, subfields, topics, tagged:number, untagged:number, source}}
   */
  function areas(project) {
    const fields = new Map(), subfields = new Map(), topics = new Map();
    const cites = citationCounts(project);
    let tagged = 0, untagged = 0;
    for (const p of (project.papers || [])) {
      if (!shown(p)) continue;
      if (!p.topic || !p.topic.topic) { untagged++; continue; }
      tagged++;
      const c = cites.of.get(p.id) || { total: 0, independent: null };
      addTo(fields, p.topic.field, c, p.id); addTo(subfields, p.topic.subfield, c, p.id); addTo(topics, p.topic.topic, c, p.id);
    }
    return { fields: rows(fields), subfields: rows(subfields), topics: rows(topics), tagged, untagged, source: cites.source };
  }

  /**
   * The keywords of the papers with their papers and citations, and how often
   * two keywords are on the same paper. A paper with several keywords counts
   * for each of them, so the rows do not add up to the profile total.
   * @returns {{rows, pairs:Map<string,number>, tagged, untagged, pending, source}}
   */
  function keywords(project) {
    const map = new Map(), pairs = new Map();
    const cites = citationCounts(project);
    let tagged = 0, untagged = 0, pending = 0;
    for (const p of (project.papers || [])) {
      if (!shown(p)) continue;
      if (!Array.isArray(p.keywords)) { if (p.openalexId && p.keywords === undefined) pending++; else untagged++; continue; }
      const names = [...new Map(p.keywords.filter((k) => typeof k === 'string' && k.trim()).map((k) => [k.trim().toLowerCase(), k.trim()])).values()];
      if (!names.length) { untagged++; continue; }
      tagged++;
      const c = cites.of.get(p.id) || { total: 0, independent: null };
      const keys = names.map((name) => addTo(map, name, c, p.id).key).sort();
      for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
        const k = keys[i] + '\u0001' + keys[j];
        pairs.set(k, (pairs.get(k) || 0) + 1);
      }
    }
    return { rows: rows(map), pairs, tagged, untagged, pending, source: cites.source };
  }

  /**
   * Keep the links worth drawing: the strongest two of every node first, then
   * the strongest of the rest, up to `cap`.
   */
  function strongest(links, cap) {
    const order = links.slice().sort((a, b) => b.strength - a.strength || b.weight - a.weight);
    const perNode = new Map();
    const keep = new Set();
    for (const l of order) {
      const a = perNode.get(l.source) || 0, b = perNode.get(l.target) || 0;
      if (a >= 2 && b >= 2) continue;
      keep.add(l); perNode.set(l.source, a + 1); perNode.set(l.target, b + 1);
    }
    for (const l of order) { if (keep.size >= cap) break; keep.add(l); }
    return order.filter((l) => keep.has(l));
  }

  /**
   * The keyword map: the keywords with the most papers and those with the most
   * citations, and a link between two keywords that are on the same papers.
   */
  function keywordGraph(kw, maxNodes = KEYWORD_NODES) {
    const by = (f) => kw.rows.slice().sort((a, b) => f(b) - f(a) || a.name.localeCompare(b.name));
    const byPapers = by((r) => r.count), byCites = by((r) => r.citations);
    const pick = new Map();
    for (let i = 0; i < kw.rows.length && pick.size < maxNodes; i++) {
      for (const r of [byPapers[i], byCites[i]]) if (pick.size < maxNodes) pick.set(r.key, r);
    }
    const nodes = [...pick.values()].sort((a, b) => b.count - a.count || b.citations - a.citations || a.name.localeCompare(b.name));
    const index = new Map(nodes.map((n, i) => [n.key, i]));
    let links = [];
    for (const [k, weight] of kw.pairs) {
      const [a, b] = k.split('\u0001');
      if (!index.has(a) || !index.has(b)) continue;
      const i = index.get(a), j = index.get(b);
      links.push({ source: i, target: j, weight, strength: weight / Math.sqrt(nodes[i].count * nodes[j].count) });
    }
    // Two keywords on one paper only say little; they are drawn when nothing stronger exists.
    const twice = links.filter((l) => l.weight >= 2);
    if (twice.length >= nodes.length / 2) links = twice;
    return { nodes, links: strongest(links, Math.round(nodes.length * 1.6)) };
  }

  /**
   * How the papers of the profile connect. Three kinds of link:
   *   cocited: two papers that the same citing paper cites (needs the analysis);
   *   direct:  one paper of the profile cites another;
   *   coupled: two papers with shared references.
   * The papers with the most citations are drawn.
   * @returns {{nodes, links, mode, modes, total}} `modes` says which kinds have data
   */
  function paperGraph(project, mode, maxNodes = PAPER_NODES) {
    const { normTitle } = window.Util;
    const cites = citationCounts(project);
    const all = (project.papers || []).filter(shown).map((p) => {
      const c = cites.of.get(p.id) || { total: 0, independent: null };
      return { id: p.id, title: p.canonicalTitle || p.title || '', year: p.year || null, field: (p.topic && p.topic.field) || null,
        citations: c.total, independent: c.independent, paper: p };
    }).sort((a, b) => b.citations - a.citations || (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title));
    const chosen = all.slice(0, maxNodes);
    const index = new Map(chosen.map((n, i) => [n.id, i]));
    const refs = chosen.map((n) => new Set(Array.isArray(n.paper.refs) ? n.paper.refs : []));
    const records = Array.isArray(project.analysis && project.analysis.citations) ? project.analysis.citations : [];
    const modes = { cocited: records.length > 0, direct: refs.some((r) => r.size), coupled: refs.filter((r) => r.size).length > 1 };
    if (!modes[mode]) mode = ['cocited', 'coupled', 'direct'].find((m) => modes[m]) || null;

    let links = [];
    if (mode === 'cocited') {
      const groups = new Map();   // citing paper -> the drawn papers it cites
      for (const c of records) {
        const i = index.get(c.citedPaperId);
        if (i === undefined) continue;
        const key = c.doi ? 'doi:' + String(c.doi).toLowerCase() : (c.sourceUrl || `${normTitle(c.citingTitle)}:${c.year || ''}`);
        const set = groups.get(key);
        if (set) set.add(i); else groups.set(key, new Set([i]));
      }
      const citers = new Array(chosen.length).fill(0);
      const weights = new Map();
      for (const set of groups.values()) {
        const list = [...set].sort((a, b) => a - b);
        for (const i of list) citers[i]++;
        for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
          const k = list[a] * 1000 + list[b];
          weights.set(k, (weights.get(k) || 0) + 1);
        }
      }
      for (const [k, weight] of weights) {
        const i = Math.floor(k / 1000), j = k % 1000;
        links.push({ source: i, target: j, weight, strength: weight / Math.sqrt(citers[i] * citers[j]) });
      }
      const twice = links.filter((l) => l.weight >= 2);
      if (twice.length >= chosen.length / 2) links = twice;
      links = strongest(links, Math.min(PAPER_LINKS, Math.round(chosen.length * 1.6)));
    } else if (mode === 'direct') {
      const own = new Map();   // OpenAlex record -> the drawn paper it belongs to
      chosen.forEach((n, i) => {
        for (const id of [n.paper.openalexId, ...(n.paper.versions || []).map((v) => v && v.openalexId)]) {
          const k = workId(id);
          if (k && !own.has(k)) own.set(k, i);
        }
      });
      const seen = new Set();
      refs.forEach((set, i) => {
        for (const r of set) {
          const j = own.get(r);
          if (j === undefined || j === i || seen.has(i * 1000 + j)) continue;
          seen.add(i * 1000 + j);
          links.push({ source: i, target: j, weight: 1, strength: 1, directed: true });   // i cites j
        }
      });
    } else if (mode === 'coupled') {
      for (let i = 0; i < chosen.length; i++) for (let j = i + 1; j < chosen.length; j++) {
        if (!refs[i].size || !refs[j].size) continue;
        const [s, l] = refs[i].size <= refs[j].size ? [refs[i], refs[j]] : [refs[j], refs[i]];
        let shared = 0;
        for (const r of s) if (l.has(r)) shared++;
        if (shared >= 2) links.push({ source: i, target: j, weight: shared, strength: shared / Math.sqrt(refs[i].size * refs[j].size) });
      }
      links = strongest(links, Math.min(PAPER_LINKS, Math.round(chosen.length * 1.6)));
    }
    const linked = new Array(chosen.length).fill(0);
    for (const l of links) { linked[l.source]++; linked[l.target]++; }
    return {
      nodes: chosen.map(({ paper, ...n }, i) => ({ ...n, links: linked[i] })),
      links, mode, modes, total: all.length, source: cites.source,
    };
  }

  /**
   * Place the nodes of a graph with no centre (Fruchterman and Reingold, 1991):
   * every two nodes push apart, links pull, and the picture is stretched to the
   * drawing area. Then boxes that still overlap are moved apart, so the labels
   * under the nodes can be read. `sizes` are the node radii and `labels` the
   * label widths. The start positions are fixed, so the same data always gives
   * the same picture.
   * @returns {Array<{x:number, y:number}>}
   */
  function layoutFree(count, links, width, height, sizes = [], labels = []) {
    if (!count) return [];
    const S = height, wide = width / height;
    const k = 0.9 * Math.sqrt(S * S / count);
    const pos = Array.from({ length: count }, (_, i) => {
      const ang = i * 2.399963;
      const r = S * 0.42 * Math.sqrt((i + 0.5) / count);
      return { x: S / 2 + r * Math.cos(ang), y: S / 2 + r * Math.sin(ang) };
    });
    links = (links || []).filter((l) => l && l.source >= 0 && l.source < count && l.target >= 0 && l.target < count && l.source !== l.target);
    const str = (l) => (Number.isFinite(l.strength) ? l.strength : 1);
    const top = Math.max(1e-9, ...links.map(str));
    const degree = new Array(count).fill(0);
    for (const l of links) { degree[l.source]++; degree[l.target]++; }
    const STEPS = 300;
    // The pull to the middle. With this strength, nodes that have no link settle
    // about as far from each other as two linked nodes.
    const PULL = 2;
    for (let step = 0; step < STEPS; step++) {
      const heat = (S / 8) * (1 - step / STEPS);
      const fx = new Array(count).fill(0), fy = new Array(count).fill(0);
      for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
        const dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y;
        const d = Math.max(Math.sqrt(dx * dx + dy * dy), 0.5);
        const f = (k * k) / d;
        fx[i] += (dx / d) * f; fy[i] += (dy / d) * f; fx[j] -= (dx / d) * f; fy[j] -= (dy / d) * f;
      }
      for (const l of links) {
        const a = pos[l.source], b = pos[l.target];
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 0.5;
        // A node with many links is not pulled into the middle by all of them at once.
        const f = (d * d / k) * (0.3 + 0.7 * str(l) / top) / Math.sqrt(Math.max(degree[l.source], degree[l.target]));
        fx[l.source] += (dx / d) * f; fy[l.source] += (dy / d) * f;
        fx[l.target] -= (dx / d) * f; fy[l.target] -= (dy / d) * f;
      }
      for (let i = 0; i < count; i++) {
        fx[i] += (S / 2 - pos[i].x) * PULL; fy[i] += (S / 2 - pos[i].y) * PULL;
        const f = Math.sqrt(fx[i] * fx[i] + fy[i] * fy[i]) || 1;
        const move = Math.min(f, heat);
        // No walls: the pull to the middle holds the cloud together, so loose nodes
        // settle around it and do not line up along an edge.
        pos[i].x += (fx[i] / f) * move;
        pos[i].y += (fy[i] / f) * move;
      }
    }
    // Fill the drawing area: the cloud of nodes is scaled to it, with room for the labels.
    const xs = pos.map((p) => p.x), ys = pos.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const half = (i) => Math.max(sizes[i] || 8, (Number(labels[i]) || 0) / 2) + 6;
    const padX = Math.min(width * 0.2, Math.max(...pos.map((_, i) => half(i))));
    const top0 = 30, bottom = 36;
    for (const p of pos) {
      p.x = x1 > x0 ? padX + (p.x - x0) / (x1 - x0) * (width - 2 * padX) : width / 2;
      p.y = y1 > y0 ? top0 + (p.y - y0) / (y1 - y0) * (height - top0 - bottom) : height / 2;
    }
    // A node and the label under it are one box. Two boxes that overlap move apart
    // along the direction in which they overlap less.
    const box = (i) => ({ w: half(i), up: (sizes[i] || 8) + 3, down: (sizes[i] || 8) + (labels[i] ? 22 : 3) });
    for (let pass = 0; pass < 120; pass++) {
      let moved = false;
      for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
        const a = box(i), b = box(j);
        const ox = a.w + b.w - Math.abs(pos[i].x - pos[j].x);
        const upper = pos[i].y <= pos[j].y ? i : j, lower = upper === i ? j : i;
        const oy = box(upper).down + box(lower).up - (pos[lower].y - pos[upper].y);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        if (oy < ox * 0.6) { pos[upper].y -= oy / 2; pos[lower].y += oy / 2; }
        else { const left = pos[i].x <= pos[j].x ? i : j, right = left === i ? j : i; pos[left].x -= ox / 2; pos[right].x += ox / 2; }
      }
      for (let i = 0; i < count; i++) {
        const b = box(i);
        pos[i].x = Math.min(width - b.w, Math.max(b.w, pos[i].x));
        pos[i].y = Math.min(height - b.down, Math.max(b.up, pos[i].y));
      }
      if (!moved) break;
    }
    return pos;
  }

  /**
   * The coauthor network: the profile owner in the middle, the coauthors with
   * the most shared papers around, and a link for every pair that wrote a
   * paper of this profile together.
   */
  function network(project, people, maxNodes = GRAPH_NODES) {
    const top = people.slice(0, maxNodes);
    const index = new Map(top.map((x, i) => [x.key, i + 1]));
    const owner = { key: 'owner', name: (project.meta && project.meta.authorConfirmedName) || 'Profile owner', owner: true,
      papers: includedPapers(project).length, affiliation: (project.meta && project.meta.affiliation) || null, country: null };
    const nodes = [owner, ...top];
    const onPaper = new Map();
    top.forEach((x) => x.paperIds.forEach((id) => { const l = onPaper.get(id); if (l) l.push(index.get(x.key)); else onPaper.set(id, [index.get(x.key)]); }));
    const size = new Map(includedPapers(project).map((p) => [p.id, p.authors.length]));
    const weights = new Map();
    for (const [paperId, list] of onPaper) {
      if ((size.get(paperId) || 0) > BIG_TEAM) continue;
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const k = `${list[i]}-${list[j]}`;
        weights.set(k, (weights.get(k) || 0) + 1);
      }
    }
    const links = top.map((x, i) => ({ source: 0, target: i + 1, weight: x.papers, owner: true }));
    for (const [k, weight] of weights) {
      const [a, b] = k.split('-').map(Number);
      links.push({ source: a, target: b, weight, owner: false });
    }
    return { nodes, links };
  }

  /**
   * Place the nodes of the network: links pull, nodes push apart, the owner
   * stays in the middle. The start positions are fixed, so the same profile
   * always gives the same picture.
   * @returns {Array<{x:number, y:number}>}
   */
  function layout(graph, width, height) {
    const n = graph.nodes.length;
    const cx = width / 2, cy = height / 2;
    const R = Math.min(width, height) * 0.44;
    const pos = graph.nodes.map((node, i) => {
      if (i === 0) return { x: cx, y: cy };
      const ang = (i - 1) * 2.399963;   // golden angle: neighbours in rank end up apart
      const r = R * (0.4 + 0.6 * Math.sqrt(i / n));
      return { x: cx + r * Math.cos(ang) * (width / height), y: cy + r * Math.sin(ang) };
    });
    const maxW = Math.max(1, ...graph.links.map((l) => l.weight));
    const GAP = 34;   // nodes are kept at least this far apart, so labels have room
    for (let step = 0; step < 400; step++) {
      const heat = 1 - step / 400;
      const fx = new Array(n).fill(0), fy = new Array(n).fill(0);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        let dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y;
        const d = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
        dx /= d; dy /= d;
        const f = 5200 / (d * d) + (d < GAP ? (GAP - d) * 0.5 : 0);
        fx[i] += dx * f; fy[i] += dy * f; fx[j] -= dx * f; fy[j] -= dy * f;
      }
      for (const l of graph.links) {
        const a = pos[l.source], b = pos[l.target];
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        // Frequent coauthors sit closer to the owner and to each other.
        const rest = l.owner ? R * (1.0 - 0.62 * Math.sqrt(l.weight / maxW)) : R * 0.5;
        const f = (d - rest) * (l.owner ? 0.03 : 0.006 * Math.min(l.weight, 4));
        fx[l.source] += (dx / d) * f; fy[l.source] += (dy / d) * f;
        fx[l.target] -= (dx / d) * f; fy[l.target] -= (dy / d) * f;
      }
      for (let i = 1; i < n; i++) {
        // The drawing area is wider than tall, so the picture is stretched sideways.
        pos[i].x = Math.min(width - 70, Math.max(70, pos[i].x + Math.max(-10, Math.min(10, fx[i] * (width / height))) * heat));
        pos[i].y = Math.min(height - 24, Math.max(24, pos[i].y + Math.max(-10, Math.min(10, fy[i])) * heat));
      }
    }
    return pos;
  }

  /** The whole profile in one object: what step 4 shows and what the Excel file lists. */
  function build(project) {
    const people = coauthors(project);
    const papers = includedPapers(project);
    const institutions = new Map(), countries = new Map();
    for (const x of people) { tally(institutions, x.affiliation); tally(countries, x.country); }
    const years = papers.map((p) => p.year).filter(Boolean);
    const used = new Set(coauthorPapers(project));
    return {
      papers: papers.length,
      largePapers: papers.filter((p) => !used.has(p)).map((p) => ({ title: p.title, authors: p.authors.length })),
      firstYear: years.length ? Math.min(...years) : null,
      lastYear: years.length ? Math.max(...years) : null,
      coauthors: people,
      identified: people.filter((x) => x.openalexId || x.orcid).length,
      institutions: ranked(institutions),
      countries: ranked(countries),
      areas: areas(project),
      keywords: keywords(project),
      graph: network(project, people),
    };
  }

  /** The papers whose keywords, research area or reference list have not been read yet. */
  function missingExtras(project) {
    return (project.papers || []).filter((p) => window.Util.counted(p) && p.resolveStatus !== 'ambiguous' && workId(p.openalexId)
      && (p.keywords === undefined || p.refs === undefined || p.topic === undefined));
  }

  /**
   * Read the keywords, the research area and the reference list of every matched
   * paper that has none yet, the most cited papers first. These are
   * single-record lookups, which OpenAlex serves free of charge.
   * @returns {Promise<number>} how many papers were read
   */
  async function fillExtras(project, onProgress) {
    const todo = missingExtras(project).sort((a, b) => (b.scholarCitedBy || 0) - (a.scholarCitedBy || 0));
    let filled = 0;
    await window.Util.mapLimit(todo, async (p) => {
      try {
        const x = await window.OpenAlex.getExtras(p.openalexId);
        p.keywords = (x && x.keywords) || [];
        p.refs = (x && x.refs) || [];
        if (!p.topic) p.topic = (x && x.topic) || null;
        filled++;
      } catch (e) { /* left as it is; the next visit asks again */ }
    }, { concurrency: 5, onProgress });
    return filled;
  }

  /**
   * Move circles apart until no two of them touch and every circle is inside the picture.
   * @param {Array<{x,y}>} pos  changed in place
   */
  function separateCircles(pos, radii, width, height, gap = 4) {
    const n = pos.length;
    const keepIn = (i) => {
      const r = radii[i] || 8;
      pos[i].x = Math.min(width - r - 2, Math.max(r + 2, pos[i].x));
      pos[i].y = Math.min(height - r - 2, Math.max(r + 2, pos[i].y));
    };
    for (let i = 0; i < n; i++) keepIn(i);
    for (let pass = 0; pass < 500; pass++) {
      let moved = false;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        let dx = pos[j].x - pos[i].x, dy = pos[j].y - pos[i].y;
        let d = Math.sqrt(dx * dx + dy * dy);
        const need = (radii[i] || 8) + (radii[j] || 8) + gap;
        if (d >= need) continue;
        if (d < 1e-6) { const a = (i * 7 + j * 13) % 360 * Math.PI / 180; dx = Math.cos(a); dy = Math.sin(a); d = 1; }
        const push = (need - d) / 2 + 0.01;
        pos[i].x -= (dx / d) * push; pos[i].y -= (dy / d) * push;
        pos[j].x += (dx / d) * push; pos[j].y += (dy / d) * push;
        keepIn(i); keepIn(j);
        moved = true;
      }
      if (!moved) break;
    }
    return pos;
  }

  /** Does the segment from a to b pass through the box? */
  function crossesBox(a, b, box) {
    let t0 = 0, t1 = 1;
    const dx = b.x - a.x, dy = b.y - a.y;
    for (const [p, q] of [[-dx, a.x - box.x0], [dx, box.x1 - a.x], [-dy, a.y - box.y0], [dy, box.y1 - a.y]]) {
      if (p === 0) { if (q < 0) return false; continue; }
      const t = q / p;
      if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
    return true;
  }

  /**
   * Place the names of the nodes so that no name covers a circle or another name,
   * and every name stays inside the picture. Each name tries below its circle,
   * above, right, left and the four corners, close first and then further out; of
   * the places that are free, the one with the lowest cost is taken, where a line
   * through the name costs more than a less usual side. A name with no free place moves its node, with
   * the name under it, to the nearest spot where both fit (the node's x and y in
   * `nodes` change). A name that fits nowhere is left out; its node keeps its tooltip.
   * Names are placed in the given order, the most important first.
   * @param {Array<{x,y,r}>} nodes
   * @param {Array<{w:number,h:number}|null>} labels  null: the node has no name
   * @param {Array<{a:{x,y}, b:{x,y}}>} lines
   * @returns {Array<{x0,y0,x1,y1}|null>}
   */
  function placeLabels(nodes, labels, width, height, lines = [], order = null) {
    // A name keeps 3 units from its own circle, and more from other circles and names,
    // so it is clear which circle it belongs to.
    const GAP = 3, APART = 7, EDGE = 2;
    const out = new Array(nodes.length).fill(null);
    const boxes = [];
    let owner = -1;
    const hitsCircle = (b) => nodes.some((c, j) => {
      const nx = Math.max(b.x0, Math.min(c.x, b.x1)), ny = Math.max(b.y0, Math.min(c.y, b.y1));
      return (nx - c.x) ** 2 + (ny - c.y) ** 2 < (c.r + (j === owner ? GAP : APART)) ** 2;
    });
    const hitsName = (b) => boxes.some((o) => b.x0 < o.x1 + APART && o.x0 < b.x1 + APART && b.y0 < o.y1 + APART && o.y0 < b.y1 + APART);
    const inside = (b) => b.x0 >= EDGE && b.y0 >= EDGE && b.x1 <= width - EDGE && b.y1 <= height - EDGE;
    for (const i of order || nodes.map((_, k) => k)) {
      const lab = labels[i];
      if (!lab || !(lab.w > 0)) continue;
      const { x, y, r } = nodes[i], { w, h } = lab;
      owner = i;
      const tries = [];
      // Close to the circle first; then the same places a little further out.
      for (const extra of [0, 8, 18]) {
        const s = r + GAP + 1 + extra, k = r * 0.75 + GAP + 1 + extra;
        for (const [x0, y0] of [
          [x - w / 2, y + s], [x - w / 2, y - s - h], [x + s, y - h / 2], [x - s - w, y - h / 2],
          [x + k, y + k], [x - k - w, y + k], [x + k, y - k - h], [x - k - w, y - k - h],
          [x - w * 0.15, y + s], [x - w * 0.85, y + s], [x - w * 0.15, y - s - h], [x - w * 0.85, y - s - h],
        ]) tries.push({ x0, y0, x1: x0 + w, y1: y0 + h });
      }
      // Below the circle is best, then above, the sides and the corners; a place
      // further out and a line through the name each cost more.
      const SLOT = [0, 1, 1.5, 1.5, 2, 2, 2.5, 2.5, 0.5, 0.5, 1.2, 1.2];
      let best = null, bestCost = Infinity;
      tries.forEach((b, t) => {
        const base = SLOT[t % 12] + 2 * Math.floor(t / 12);
        if (base >= bestCost || !inside(b) || hitsCircle(b) || hitsName(b)) return;
        const cost = base + 2 * lines.filter((l) => crossesBox(l.a, l.b, b)).length;
        if (cost < bestCost) { best = b; bestCost = cost; }
      });
      if (best) { out[i] = best; boxes.push(best); continue; }
      // No free place next to the circle: the node moves, with its name under it, to the
      // nearest spot where both fit. Its lines follow it.
      const me = nodes[i];
      const clearOf = (cx, cy) => nodes.every((c, j) => j === i || (c.x - cx) ** 2 + (c.y - cy) ** 2 >= (c.r + r + 4) ** 2)
        && boxes.every((o) => { const nx = Math.max(o.x0, Math.min(cx, o.x1)), ny = Math.max(o.y0, Math.min(cy, o.y1)); return (nx - cx) ** 2 + (ny - cy) ** 2 >= (r + APART) ** 2; });
      let spot = null, far = Infinity;
      for (let cy = r + EDGE; cy <= height - r - EDGE; cy += 6) for (let cx = r + EDGE; cx <= width - r - EDGE; cx += 6) {
        const d = (cx - x) ** 2 + (cy - y) ** 2;
        if (d >= far) continue;
        const b = { x0: cx - w / 2, y0: cy + r + GAP + 1, x1: cx + w / 2, y1: cy + r + GAP + 1 + h };
        if (!inside(b) || hitsName(b) || !clearOf(cx, cy)) continue;
        const save = [me.x, me.y]; me.x = cx; me.y = cy;
        const ok = !hitsCircle(b);
        [me.x, me.y] = save;
        if (ok) { spot = { cx, cy, b }; far = d; }
      }
      if (spot) { me.x = spot.cx; me.y = spot.cy; out[i] = spot.b; boxes.push(spot.b); }
    }
    return out;
  }

  window.Profile = { build, coauthors, areas, keywords, keywordGraph, paperGraph, citationCounts, network, layout, layoutFree, separateCircles, placeLabels, missingExtras, fillExtras };
})();
