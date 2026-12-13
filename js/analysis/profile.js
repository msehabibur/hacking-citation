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
  const BIG_TEAM = 30;      // above this many authors a paper adds no coauthor-to-coauthor links
  const GRAPH_NODES = 40;   // coauthors drawn in the network

  /** The bare OpenAlex author id of an id or its URL. */
  function bareId(id) {
    const m = String(id || '').match(/A\d+$/i);
    return m ? m[0].toUpperCase() : null;
  }

  function includedPapers(project) {
    return (project.papers || []).filter((p) => window.Util.counted(p) && (p.authors || []).length);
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
  function people(project) {
    const N = window.Names;
    const parent = new Map();
    const add = (k) => { if (!parent.has(k)) parent.set(k, k); return k; };
    const find = (k) => { while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); } return k; };
    const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent.set(b, a); return a; };

    // Step 1: one key per entry, joined through the identifiers.
    const entries = [];
    for (const paper of includedPapers(project)) {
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
   * Research areas of the papers, from the topic OpenAlex assigns to each one.
   * @returns {{fields, subfields, topics, tagged:number, untagged:number}}
   */
  function areas(project) {
    const fields = new Map(), subfields = new Map(), topics = new Map();
    let tagged = 0, untagged = 0;
    for (const p of (project.papers || [])) {
      if (!window.Util.counted(p)) continue;
      if (!p.topic) { untagged++; continue; }
      tagged++;
      tally(fields, p.topic.field); tally(subfields, p.topic.subfield); tally(topics, p.topic.topic);
    }
    return { fields: ranked(fields), subfields: ranked(subfields), topics: ranked(topics), tagged, untagged };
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
    return {
      papers: papers.length,
      firstYear: years.length ? Math.min(...years) : null,
      lastYear: years.length ? Math.max(...years) : null,
      coauthors: people,
      identified: people.filter((x) => x.openalexId || x.orcid).length,
      institutions: ranked(institutions),
      countries: ranked(countries),
      areas: areas(project),
      graph: network(project, people),
    };
  }

  /**
   * Read the topic of every matched paper that has none yet. These are
   * single-record lookups, which OpenAlex serves free of charge.
   * @returns {Promise<number>} how many papers got a topic
   */
  async function fillTopics(project, onProgress) {
    const todo = (project.papers || []).filter((p) => p.include && p.openalexId && p.topic === undefined);
    let filled = 0;
    await window.Util.mapLimit(todo, async (p) => {
      try {
        const w = await window.OpenAlex.getById(p.openalexId);
        p.topic = (w && w.topic) || null;
        if (p.topic) filled++;
      } catch (e) { /* left without a topic; the next visit asks again */ }
    }, { concurrency: 4, onProgress });
    return filled;
  }

  window.Profile = { build, coauthors, areas, network, layout, fillTopics };
})();
