#!/usr/bin/env node
// Reads daily use counts from the public GoatCounter counter and writes
// daily.json (for stats.html) and usage.svg (for the README) into a folder.
// Run by .github/workflows/usage.yml every six hours: node scripts/usage.mjs <folder>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const COUNTER = 'https://opensci.goatcounter.com/counter/';
export const FIRST_DAY = '2026-07-01';
export const METRICS = [
  { key: 'visits', path: 'TOTAL', label: 'Visits' },
  { key: 'reports', path: 'analysis-completed', label: 'Reports made' },
  { key: 'imports', path: 'profile-imported', label: 'Profiles imported' },
  { key: 'likes', path: 'like-submitted', label: 'Likes' },
  { key: 'comments', path: 'comment-submitted', label: 'Comments' },
];

const DAY = 86400000;
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

// Counts per day in [from, to) for one path. The counter answers one total per
// range of whole days, and two ranges that touch can both hold an event near
// midnight, so single days do not add up to their range. Totals counted from one
// fixed first day do grow with the end day, so each day is the difference of two
// of them: no day is negative and the days add up to the total. A range whose two
// ends have the same total has no events and is not split.
export async function dailyCounts(get, pathName, from, to, origin = FIRST_DAY) {
  const cum = new Map([[origin, 0]]);
  const at = async (d) => {
    if (!cum.has(d)) cum.set(d, await get(pathName, origin, d));
    return cum.get(d);
  };
  const out = {};
  const walk = async (a, b) => {
    const ca = await at(a), cb = await at(b);
    if (cb <= ca) return;
    const span = daysBetween(a, b);
    if (span <= 1) { out[a] = cb - ca; return; }
    const mid = addDays(a, Math.floor(span / 2));
    await walk(a, mid);
    await walk(mid, b);
  };
  await walk(from, to);
  return out;
}

// Asks the counter slowly: it refuses callers that ask many times a second.
export function counterGetter({ fetchImpl = fetch, pause = 2000, tries = 5 } = {}) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let last = 0;
  return async (pathName, from, to) => {
    for (let i = 1; ; i++) {
      const gap = last + pause - Date.now();
      if (gap > 0) await wait(gap);
      last = Date.now();
      try {
        const r = await fetchImpl(`${COUNTER}${encodeURIComponent(pathName)}.json?start=${from}&end=${to}`);
        if (r.status === 404) return 0;
        if (r.ok) return Number((await r.json()).count) || 0;
        throw new Error(`HTTP ${r.status}`);
      } catch (e) {
        if (i >= tries) throw new Error(`counter ${pathName} ${from}..${to}: ${e.message}`);
        await wait(pause * 15 * i);
      }
    }
  };
}

// Fetches from two days before the last run (or from FIRST_DAY) to today and
// merges into the old data. Days are UTC days.
export async function update(old, get, today) {
  const through = old && old.through ? old.through : null;
  const from = through ? addDays(through, -2) : FIRST_DAY;
  const to = addDays(today, 1);
  const out = { through: today, metrics: {} };
  for (const m of METRICS) {
    const kept = {};
    for (const [d, n] of Object.entries((old && old.metrics && old.metrics[m.key]) || {})) if (d < from) kept[d] = n;
    const fresh = await dailyCounts(get, m.path, from, to);
    const merged = { ...kept, ...fresh };
    out.metrics[m.key] = Object.fromEntries(Object.keys(merged).sort().map((d) => [d, merged[d]]));
  }
  return out;
}

// Monday of the week that holds day d.
export const weekStart = (d) => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));

export function weekly(days, from, to) {
  const weeks = [];
  for (let w = weekStart(from); w <= to; w = addDays(w, 7)) weeks.push({ week: w, count: 0 });
  const at = new Map(weeks.map((w) => [w.week, w]));
  for (const [d, n] of Object.entries(days)) {
    const w = at.get(weekStart(d));
    if (w) w.count += n;
  }
  return weeks;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (d) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
// Tick step of 1, 2 or 5 times a power of ten, at most five steps to the top.
export function ticks(max) {
  if (max <= 0) return { top: 4, step: 1 };
  for (let p = 1; ; p *= 10) {
    for (const m of [1, 2, 5]) {
      const step = m * p;
      if (Math.ceil(max / step) <= 5) return { top: Math.ceil(max / step) * step, step };
    }
  }
}

// Columns of weekly visits for the README image.
export function chartSvg(data) {
  const W = 820, H = 300, L = 48, R = 16, T = 74, B = 36;
  const visits = data.metrics.visits || {};
  const reports = data.metrics.reports || {};
  const first = Object.keys(visits)[0] || data.through;
  const weeks = weekly(visits, first, data.through);
  const total = Object.values(visits).reduce((a, b) => a + b, 0);
  const made = Object.values(reports).reduce((a, b) => a + b, 0);
  const { top: max, step } = ticks(Math.max(...weeks.map((w) => w.count)));
  const pw = W - L - R, ph = H - T - B;
  const band = pw / weeks.length;
  const bw = Math.min(24, Math.max(2, band - 2));
  const y = (v) => T + ph - (v / max) * ph;
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial Narrow, Arial, sans-serif">`);
  parts.push(`<rect width="${W}" height="${H}" rx="12" fill="#ffffff"/>`);
  parts.push(`<text x="${L}" y="30" font-size="20" fill="#111827">Visits per week</text>`);
  parts.push(`<text x="${L}" y="52" font-size="14" fill="#5b6676">${total.toLocaleString('en-US')} visits and ${made.toLocaleString('en-US')} reports made from ${fmtDay(first)} to ${fmtDay(data.through)}</text>`);
  for (let v = 0; v <= max; v += step) {
    const yy = y(v).toFixed(1);
    parts.push(`<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#e5e9ef" stroke-width="1"/>`);
    parts.push(`<text x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" font-size="12" fill="#5b6676" text-anchor="end">${v.toLocaleString('en-US')}</text>`);
  }
  let lastMonth = '';
  weeks.forEach((w, i) => {
    const x = L + i * band + (band - bw) / 2;
    if (w.count > 0) {
      const top = y(w.count), h = T + ph - top, r = Math.min(4, bw / 2, h);
      parts.push(`<path d="M${x.toFixed(1)} ${(T + ph).toFixed(1)}V${(top + r).toFixed(1)}q0 -${r} ${r} -${r}h${(bw - 2 * r).toFixed(1)}q${r} 0 ${r} ${r}V${(T + ph).toFixed(1)}Z" fill="#0891B2"><title>Week of ${fmtDay(w.week)}: ${w.count}</title></path>`);
    }
    const month = w.week.slice(0, 7);
    if (month !== lastMonth) {
      lastMonth = month;
      parts.push(`<text x="${(L + i * band).toFixed(1)}" y="${H - 14}" font-size="12" fill="#5b6676">${MONTHS[Number(month.slice(5)) - 1]}</text>`);
    }
  });
  parts.push(`<line x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}" stroke="#c9d1db" stroke-width="1"/>`);
  parts.push('</svg>');
  return parts.join('\n') + '\n';
}

async function main() {
  const dir = process.argv[2] || '.';
  const file = path.join(dir, 'daily.json');
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const today = new Date().toISOString().slice(0, 10);
  const data = await update(old, counterGetter(), today);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 1) + '\n');
  fs.writeFileSync(path.join(dir, 'usage.svg'), chartSvg(data));
  for (const m of METRICS) {
    const n = Object.values(data.metrics[m.key]).reduce((a, b) => a + b, 0);
    console.log(`${m.label}: ${n}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
