/*
 * profile.js — the research profile behind a publication list: the research
 * areas of the papers, the coauthors with their affiliations, and the
 * coauthor network.
 *
 * Everything here is computed from the verified author lists of the profile's
 * papers. A coauthor is identified without any input from the user, in this
 * order: the OpenAlex author id, the ORCID, then the normalized name.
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
    return (project.papers || []).filter((p) => p.include && (p.authors || []).length);
  }

  /** A test for "this author is the profile owner", by name form. */
  function ownerTest(project) {
    const m = project.meta || {};
    const names = [m.authorConfirmedName, ...(m.authorNameVariants || [])].filter(Boolean);
    const matcher = new window.Names.NameMatcher([]);
    return (name) => names.some((v) => matcher.same(v, name));
  }

  /**
   * Every coauthor of the profile, one entry per person.
   * @returns {Array<{key, name, variants, openalexId, orcid, affiliation, institutions,
   *   country, papers, paperIds, firstYear, lastYear}>} sorted by shared papers
   */
  function coauthors(project) {
    const isOwner = ownerTest(project);
    const matcher = new window.Names.NameMatcher([]);
    const people = [];
    const byId = new Map();
    const byOrcid = new Map();

    const personFor = (a) => {
      const id = bareId(a.openalexId);
      const orcid = a.orcid || null;
      let person = (id && byId.get(id)) || (orcid && byOrcid.get(orcid)) || null;
      if (!person && !id && !orcid) {
        // No identifier on this paper: join a person already known under the same name.
        person = people.find((x) => x.variants.some((v) => matcher.same(v, a.name))) || null;
      }
      if (!person) {
        person = { openalexId: id, orcid, variants: [], names: new Map(), inst: new Map(), countries: new Map(), paperIds: [], years: [] };
        people.push(person);
      }
      if (id) { byId.set(id, person); person.openalexId = person.openalexId || id; }
      if (orcid) { byOrcid.set(orcid, person); person.orcid = person.orcid || orcid; }
      return person;
    };

    for (const paper of includedPapers(project)) {
      const seen = new Set();
      for (const a of paper.authors) {
        if (!a || !a.name || isOwner(a.name)) continue;
        const person = personFor(a);
        if (seen.has(person)) continue;        // listed twice on one paper
        seen.add(person);
        person.names.set(a.name, (person.names.get(a.name) || 0) + 1);
        if (!person.variants.includes(a.name)) person.variants.push(a.name);
        person.paperIds.push(paper.id);
        if (paper.year) person.years.push(paper.year);
        for (const inst of (a.institutions || [])) {
          const e = person.inst.get(inst) || { count: 0, last: 0 };
          e.count++; e.last = Math.max(e.last, paper.year || 0);
          person.inst.set(inst, e);
        }
        for (const c of (a.countries || [])) {
          const e = person.countries.get(c) || { count: 0, last: 0 };
          e.count++; e.last = Math.max(e.last, paper.year || 0);
          person.countries.set(c, e);
        }
      }
    }

    return people.map((x) => {
      // The affiliation and country shown are those on the most recent shared paper.
      const recent = (map) => [...map.entries()].sort((p, q) => q[1].last - p[1].last || q[1].count - p[1].count).map(([n]) => n);
      const institutions = recent(x.inst);
      const countries = recent(x.countries);
      // The longest spelling is the most complete one.
      const name = x.variants.slice().sort((p, q) => q.length - p.length || (x.names.get(q) - x.names.get(p)))[0];
      return {
        key: x.openalexId || x.orcid || name,
        name,
        variants: x.variants,
        openalexId: x.openalexId,
        orcid: x.orcid,
        affiliation: institutions[0] || null,
        institutions,
        country: countries[0] || null,
        papers: x.paperIds.length,
        paperIds: x.paperIds,
        firstYear: x.years.length ? Math.min(...x.years) : null,
        lastYear: x.years.length ? Math.max(...x.years) : null,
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
      if (!p.include) continue;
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
