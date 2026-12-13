// Dashboard of tool use (stats.html). Daily counts come from daily.json on the
// stats branch, written by scripts/usage.mjs; totals come live from GoatCounter.
(function () {
  const DATA_URL = 'https://raw.githubusercontent.com/msehabibur/hacking-citation/stats/daily.json';
  const COUNTER = 'https://opensci.goatcounter.com/counter/';
  const METRICS = [
    { key: 'visits', path: 'TOTAL', label: 'Visits', one: 'visit', many: 'visits' },
    { key: 'reports', path: 'analysis-completed', label: 'Reports made', one: 'report made', many: 'reports made' },
    { key: 'imports', path: 'profile-imported', label: 'Profiles imported', one: 'profile imported', many: 'profiles imported' },
    { key: 'likes', path: 'like-submitted', label: 'Likes', one: 'like', many: 'likes' },
    { key: 'comments', path: 'comment-submitted', label: 'Comments', one: 'comment', many: 'comments' },
  ];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAY = 86400000;

  const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
  const weekStart = (d) => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
  const fmtDay = (d) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
  const fmtNum = (n) => n.toLocaleString('en-US');
  const compact = (n) => (n < 10000 ? fmtNum(n) : (n / 1000).toFixed(n < 100000 ? 1 : 0).replace(/\.0$/, '') + 'K');
  const words = (m, n) => `${fmtNum(n)} ${n === 1 ? m.one : m.many}`;

  // Bins for a range: one per day for 30 or 90 days, one per week for all time.
  function bins(data, key, range) {
    const days = (data.metrics && data.metrics[key]) || {};
    const to = data.through;
    let from;
    if (range === 'all') {
      const firsts = Object.values(data.metrics || {}).map((m) => Object.keys(m)[0]).filter(Boolean).sort();
      from = firsts[0] || to;
    } else {
      from = addDays(to, 1 - Number(range));
    }
    const out = [];
    if (range === 'all') {
      for (let w = weekStart(from); w <= to; w = addDays(w, 7)) out.push({ start: w, end: addDays(w, 6), count: 0 });
      const at = new Map(out.map((b) => [b.start, b]));
      for (const [d, n] of Object.entries(days)) { const b = at.get(weekStart(d)); if (b) b.count += n; }
    } else {
      for (let d = from; d <= to; d = addDays(d, 1)) out.push({ start: d, end: d, count: days[d] || 0 });
    }
    return out;
  }

  // Tick step of 1, 2 or 5 times a power of ten, at most five steps to the top.
  function ticks(max) {
    if (max <= 0) return { top: 4, step: 1 };
    for (let p = 1; ; p *= 10) {
      for (const m of [1, 2, 5]) {
        const step = m * p;
        if (Math.ceil(max / step) <= 5) return { top: Math.ceil(max / step) * step, step };
      }
    }
  }

  const sum = (list) => list.reduce((a, b) => a + b.count, 0);

  const api = { bins, ticks, addDays, weekStart };
  window.UsageView = api;
  if (typeof document === 'undefined' || !document.getElementById('chart')) return;

  const state = { range: 'all', metric: 'visits', data: null };
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const el = (name, attrs) => {
    const n = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };

  function renderTiles() {
    const box = $('tiles');
    box.textContent = '';
    for (const m of METRICS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tile';
      b.setAttribute('aria-pressed', String(m.key === state.metric));
      const label = document.createElement('span');
      label.className = 't-label';
      label.textContent = m.label;
      const value = document.createElement('span');
      value.className = 't-value';
      value.textContent = state.data ? compact(sum(bins(state.data, m.key, state.range))) : '–';
      b.append(label, value);
      b.addEventListener('click', () => { state.metric = m.key; render(); });
      box.append(b);
    }
  }

  function renderChart() {
    const svg = $('chart');
    svg.textContent = '';
    const m = METRICS.find((x) => x.key === state.metric);
    const weekly = state.range === 'all';
    $('chartTitle').textContent = `${m.label} per ${weekly ? 'week' : 'day'}`;
    if (!state.data) return;
    const list = bins(state.data, m.key, state.range);
    const first = list[0].start, last = list[list.length - 1].end;
    const shownEnd = last > state.data.through ? state.data.through : last;
    $('chartSub').textContent = `${words(m, sum(list))} from ${fmtDay(first)} to ${fmtDay(shownEnd)}`;

    const W = svg.clientWidth || 800, H = 320, L = 44, R = 8, T = 12, B = 30;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const pw = W - L - R, ph = H - T - B;
    const { top, step } = ticks(Math.max(...list.map((b) => b.count)));
    const y = (v) => T + ph - (v / top) * ph;
    for (let v = 0; v <= top; v += step) {
      svg.append(el('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
      const t = el('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' });
      t.textContent = compact(v);
      svg.append(t);
    }
    const band = pw / list.length;
    const bw = Math.min(24, Math.max(2, band - 2));
    let lastMonth = '', lastX = -100;
    list.forEach((b, i) => {
      const x0 = L + i * band;
      const hit = el('rect', { class: 'hit', x: x0, y: T, width: band, height: ph, tabindex: 0 });
      const label = weekly ? `Week of ${fmtDay(b.start)}` : fmtDay(b.start);
      hit.setAttribute('aria-label', `${label}: ${words(m, b.count)}`);
      const x = x0 + (band - bw) / 2;
      const top0 = y(b.count), h = T + ph - top0, r = Math.min(4, bw / 2, h);
      const bar = el('path', {
        class: 'bar',
        d: b.count > 0 ? `M${x} ${T + ph}V${top0 + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${T + ph}Z` : '',
      });
      const show = () => tip(x0 + band / 2, top0, label, b.count, m);
      hit.addEventListener('pointerenter', show);
      hit.addEventListener('focus', show);
      hit.addEventListener('pointerleave', hideTip);
      hit.addEventListener('blur', hideTip);
      svg.append(hit, bar);
      const month = b.start.slice(0, 7);
      if (month !== lastMonth && x0 - lastX > 34) {
        lastMonth = month;
        lastX = x0;
        const t = el('text', { x: x0, y: H - 8 });
        t.textContent = MONTHS[Number(month.slice(5)) - 1] + (b.start.slice(5) === '01-01' || i === 0 ? ' ' + b.start.slice(0, 4) : '');
        svg.append(t);
      }
    });
    svg.append(el('line', { class: 'base', x1: L, x2: W - R, y1: T + ph, y2: T + ph }));
    svg.setAttribute('aria-label', `${$('chartTitle').textContent}: ${$('chartSub').textContent}`);
  }

  function tip(cx, top, label, count, m) {
    const t = $('tip');
    t.textContent = '';
    const v = document.createElement('b');
    v.textContent = fmtNum(count);
    const s = document.createElement('span');
    s.textContent = `${count === 1 ? m.one : m.many} · ${label}`;
    t.append(v, s);
    t.hidden = false;
    const wrap = $('chartWrap').clientWidth;
    const w = t.offsetWidth;
    t.style.left = Math.max(0, Math.min(wrap - w, cx - w / 2)) + 'px';
    t.style.top = Math.max(0, top - t.offsetHeight - 10) + 'px';
  }
  function hideTip() { $('tip').hidden = true; }

  function renderTable() {
    const table = $('table');
    table.textContent = '';
    if (!state.data) return;
    const weekly = state.range === 'all';
    const cols = METRICS.map((m) => bins(state.data, m.key, state.range));
    const head = table.insertRow();
    for (const name of [weekly ? 'Week of' : 'Day', ...METRICS.map((m) => m.label)]) {
      const th = document.createElement('th');
      th.textContent = name;
      head.append(th);
    }
    for (let i = cols[0].length - 1; i >= 0; i--) {
      if (cols.every((c) => c[i].count === 0)) continue;
      const row = table.insertRow();
      row.insertCell().textContent = fmtDay(cols[0][i].start);
      for (const c of cols) row.insertCell().textContent = fmtNum(c[i].count);
    }
    if (table.rows.length === 1) {
      const row = table.insertRow();
      const cell = row.insertCell();
      cell.colSpan = METRICS.length + 1;
      cell.textContent = 'No use in this range.';
    }
  }

  function render() {
    hideTip();
    for (const b of document.querySelectorAll('.ranges button')) b.setAttribute('aria-pressed', String(b.dataset.range === state.range));
    renderTiles();
    renderChart();
    renderTable();
  }

  async function liveTotals() {
    const read = (p) => fetch(COUNTER + encodeURIComponent(p) + '.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : r.status === 404 ? { count: '0' } : null)).catch(() => null);
    const got = await Promise.all(METRICS.map((m) => read(m.path)));
    if (got.every((g) => !g)) return;
    const parts = METRICS.map((m, i) => (got[i] ? words(m, Number(String(got[i].count).replace(/\D/g, '')) || 0) : null)).filter(Boolean);
    $('liveLine').textContent = 'Right now: ' + parts.join(' · ');
  }

  for (const b of document.querySelectorAll('.ranges button')) {
    b.addEventListener('click', () => { state.range = b.dataset.range; render(); });
  }
  let resizeTimer;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(renderChart, 150); });

  render();
  liveTotals();
  fetch(DATA_URL, { cache: 'no-store' })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((data) => { state.data = data; $('chartWrap').classList.remove('loading'); render(); })
    .catch(() => { $('chartSub').textContent = 'The daily counts could not be read just now. Reload the page to try again.'; });
})();
