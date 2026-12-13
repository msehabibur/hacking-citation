/*
 * evidence.js — "Evidence pack" exports for cases that require citation proof
 * in the Google-Scholar-screenshot format (tenure/promotion dossiers, award
 * nominations, formal evidence submissions):
 *
 *   1. Highlight kit (HTML)  — a self-contained workflow page: one row per
 *      cited paper linking to its Scholar "Cited by" page, plus a bookmarklet
 *      that highlights the verified-INDEPENDENT citing titles in yellow
 *      directly on the real Scholar page so the user prints each page to PDF.
 *      Nothing is fabricated: the record is the genuine Scholar page; this
 *      tool only automates the highlighting that would otherwise be manual.
 *   2. Pie chart (PNG)       — dated independent vs dependent breakdown.
 *   3. Citation-examples shortlist (HTML) — independent citations ranked by
 *      implementation strength (influential flag, methodology/result intent,
 *      citing sentences), bucketed as implemented / compared / verified /
 *      review-discussed.
 */
(function () {
  const LS_KEY_NAME = 'icrHighlightKey';

  function util() { return window.Util; }

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
  }

  function slugName(project) {
    return ((project.meta && project.meta.authorConfirmedName) || 'author')
      .replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  }

  function requireAnalysis(project) {
    const cites = project.analysis && project.analysis.citations;
    if (!cites || !cites.length) {
      alert('Run the analysis first (step 6). The evidence pack is built from the verified classification.');
      return null;
    }
    return cites;
  }

  /* ------------------------------------------------------------------ *
   * Highlight key: per cited paper, the normalized titles of its
   * verified-independent citing papers. Stored by the bookmarklet in
   * scholar.google.com localStorage so pasting is a one-time step.
   * ------------------------------------------------------------------ */
  function buildKey(project) {
    const { normTitle, cleanText, nowIso } = util();
    const cites = (project.analysis && project.analysis.citations) || [];
    const byPaper = new Map(); // citedPaperId -> {citedTitle, set}
    for (const c of cites) {
      if (c.classification !== 'independent') continue;
      const id = c.citedPaperId || c.citedPaperTitle;
      if (!byPaper.has(id)) byPaper.set(id, { cited: normTitle(cleanText(c.citedPaperTitle)), titles: new Set() });
      const t = normTitle(cleanText(c.citingTitle));
      if (t) byPaper.get(id).titles.add(t);
    }
    return {
      v: 1,
      author: (project.meta && project.meta.authorConfirmedName) || '',
      generated: nowIso(),
      papers: [...byPaper.values()].map((p) => ({ cited: p.cited, independent: [...p.titles] })),
    };
  }

  /* The bookmarklet body. Kept dependency-free and inlined (Scholar CSP-safe:
   * no external script is loaded). It matches page result titles against the
   * key, highlights hits in yellow, and shows a non-printing status badge. */
  const BOOKMARKLET_SRC = `(function(){
var LSK='${LS_KEY_NAME}';
function norm(t){return (t||'').normalize('NFKD').replace(/[\\u0300-\\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();}
function run(key){
 var dt=(document.title||'').replace(/\\s*-\\s*Google Scholar\\s*$/i,'').replace(/(\\.\\.\\.|\\u2026)\\s*$/,'').trim();
 var ndt=norm(dt),paper=null,i;
 for(i=0;i<key.papers.length;i++){var p=key.papers[i];
  if(p.cited===ndt||(ndt.length>20&&(p.cited.indexOf(ndt)===0||ndt.indexOf(p.cited)===0))){paper=p;break;}}
 var titles={},src=paper?[paper]:key.papers,j,k;
 for(j=0;j<src.length;j++)for(k=0;k<src[j].independent.length;k++)titles[src[j].independent[k]]=1;
 var keys=Object.keys(titles);
 var rows=document.querySelectorAll('h3.gs_rt');var hi=0;
 rows.forEach(function(h){
  var a=h.querySelector('a');var el=a||h;
  var n=norm(el.textContent||'');if(!n)return;
  var hit=titles[n]===1;
  if(!hit&&n.length>=25){for(var x=0;x<keys.length;x++){var kk=keys[x];
   if(kk.length>=25&&(kk.indexOf(n)===0||n.indexOf(kk)===0)){hit=true;break;}}}
  if(hit){el.style.background='#ff0';el.style.boxShadow='0 0 0 3px #ff0';el.style.borderRadius='2px';hi++;}
 });
 var b=document.getElementById('icrBadge');if(b)b.remove();
 b=document.createElement('div');b.id='icrBadge';
 var esc=function(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');};
 b.innerHTML='<b>'+hi+'</b> independent citation title(s) highlighted'+(paper?' for \\u201c'+esc(dt)+'\\u201d':' (cited paper not auto-matched; matched against all independent titles)')+'. Print: Cmd/Ctrl+P with \\u201cHeaders and footers\\u201d ON. Re-click the bookmarklet on every results page. Double-click this bar to clear the stored key.';
 b.style.cssText='position:fixed;top:0;left:0;right:0;z-index:99999;background:#0a7a3d;color:#fff;padding:10px 16px;font:13px/1.5 Arial;box-shadow:0 2px 8px rgba(0,0,0,.35)';
 b.ondblclick=function(){try{localStorage.removeItem(LSK);}catch(e){}b.remove();alert('Stored highlight key cleared.');};
 var st=document.createElement('style');st.textContent='@media print{#icrBadge{display:none!important}}';
 document.head.appendChild(st);document.body.appendChild(b);
}
var raw=null;try{raw=localStorage.getItem(LSK);}catch(e){}
if(raw){try{run(JSON.parse(raw));return;}catch(e){try{localStorage.removeItem(LSK);}catch(_){}}}
var w=document.createElement('div');
w.style.cssText='position:fixed;top:10%;left:50%;transform:translateX(-50%);z-index:99999;background:#fff;color:#111;border:2px solid #0a7a3d;border-radius:8px;padding:16px;width:540px;max-width:92vw;font:14px Arial;box-shadow:0 8px 30px rgba(0,0,0,.4)';
w.innerHTML='<b>Paste your highlight key</b><p style="margin:6px 0 8px;color:#444">Copy it in the app (Evidence pack \\u2192 Copy highlight key), paste below, click Highlight. It is stored on scholar.google.com, so this is a one-time step.</p><textarea style="width:100%;height:110px;box-sizing:border-box"></textarea><div style="margin-top:8px;text-align:right"><button data-x=1 style="margin-right:8px">Cancel</button><button data-go=1 style="background:#0a7a3d;color:#fff;border:0;padding:6px 14px;border-radius:4px;cursor:pointer">Highlight</button></div>';
document.body.appendChild(w);
w.querySelector('[data-x]').onclick=function(){w.remove();};
w.querySelector('[data-go]').onclick=function(){
 var v=w.querySelector('textarea').value.trim();if(!v)return;
 var key;try{key=JSON.parse(v);if(!key.papers)throw 0;}catch(e){alert('That does not look like a valid highlight key \\u2014 copy it again from the app.');return;}
 try{localStorage.setItem(LSK,v);}catch(e){}
 w.remove();run(key);
};
})();`;

  function bookmarkletHref() {
    return 'javascript:' + encodeURIComponent(BOOKMARKLET_SRC);
  }

  /* ------------------------------------------------------------------ *
   * 1. Highlight kit (HTML)
   * ------------------------------------------------------------------ */
  function downloadEvidencePack(project) {
    if (!requireAnalysis(project)) return;
    const { escapeHtml, cleanText, normTitle, nowIso } = util();
    const key = buildKey(project);
    const s = (project.analysis && project.analysis.summary) || {};
    const m = project.meta || {};
    const cites = project.analysis.citations;

    // Per cited paper: counts + Scholar link + list of independent titles.
    const byPaper = new Map();
    for (const c of cites) {
      const id = c.citedPaperId || c.citedPaperTitle;
      if (!byPaper.has(id)) {
        byPaper.set(id, { id, title: cleanText(c.citedPaperTitle), year: null, total: 0, independent: 0, titles: [] });
      }
      const rec = byPaper.get(id);
      rec.total++;
      if (c.classification === 'independent') { rec.independent++; rec.titles.push(cleanText(c.citingTitle)); }
    }
    // Attach Scholar links + years from the paper objects (match by id, then title).
    const papersById = new Map((project.papers || []).map((p) => [p.id, p]));
    const papersByTitle = new Map((project.papers || []).map((p) => [normTitle(p.title), p]));
    for (const rec of byPaper.values()) {
      const p = papersById.get(rec.id) || papersByTitle.get(normTitle(rec.title));
      if (p) {
        rec.year = p.year;
        rec.citedByUrl = p.citedByUrl || null;
        rec.scholarCitedBy = p.scholarCitedBy;
      }
      rec.link = rec.citedByUrl ||
        ('https://scholar.google.com/scholar?q=%22' + encodeURIComponent(rec.title).replace(/%20/g, '+') + '%22');
      rec.linkIsSearch = !rec.citedByUrl;
    }
    const rows = [...byPaper.values()].filter((r) => r.total > 0).sort((a, b) => b.independent - a.independent);

    const keyJson = JSON.stringify(key).replace(/</g, '\\u003c');
    const genDate = (project.analysis.runAt || nowIso()).slice(0, 10);
    const author = escapeHtml(m.authorConfirmedName || '');
    const profileUrl = m.scholarProfileUrl ||
      (m.scholarUserId ? 'https://scholar.google.com/citations?user=' + m.scholarUserId : '');

    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<title>Independent citation record, highlight kit, ${author}</title>
<style>
 body{font:15px/1.55 Arial,Helvetica,sans-serif;color:#16202a;max-width:960px;margin:24px auto;padding:0 18px}
 h1{font-size:22px;margin-bottom:2px} h2{font-size:17px;margin:26px 0 8px} .muted{color:#5a6773}
 .step{background:#f4f8f5;border:1px solid #cfe3d4;border-radius:8px;padding:12px 16px;margin:10px 0}
 .step b.n{display:inline-block;background:#0a7a3d;color:#fff;border-radius:50%;width:22px;height:22px;text-align:center;line-height:22px;margin-right:8px}
 table{border-collapse:collapse;width:100%;margin-top:10px;font-size:13.5px}
 th,td{border:1px solid #d5dbe2;padding:6px 8px;text-align:left;vertical-align:top}
 th{background:#21426f;color:#fff} tr:nth-child(even){background:#f7f9fb}
 .bm{display:inline-block;background:#ffe94d;border:2px dashed #b39b00;border-radius:6px;padding:8px 14px;font-weight:bold;color:#4a4200;text-decoration:none;cursor:grab}
 button.copy{background:#0a7a3d;color:#fff;border:0;border-radius:5px;padding:8px 14px;font-size:14px;cursor:pointer}
 .warn{background:#fff7e0;border:1px solid #e8d48a;border-radius:8px;padding:10px 14px;margin:10px 0}
 details{margin:2px 0} summary{cursor:pointer;color:#21426f}
 .done{width:18px;height:18px}
 @media print{.noprint{display:none} body{max-width:none}}
</style></head><body>
<h1>Independent citation record: highlight and print kit</h1>
<p class="muted">${author}${profileUrl ? ' · <a href="' + escapeHtml(profileUrl) + '">' + escapeHtml(profileUrl) + '</a>' : ''} · classification generated ${genDate} ·
${s.totalIndependent || 0} verified independent / ${s.totalVerified || 0} verified citations (${s.independentRatio != null ? Math.round(s.independentRatio * 1000) / 10 + '%' : ''} independent)</p>

<div class="warn"><b>What this kit does.</b> The required record format is a PDF of each <i>real</i> Google Scholar
“Cited by” page with the independent citations highlighted and your paper’s title at the top. This kit does not
generate any pages. It highlights the titles on the genuine Scholar pages using your verified
classification, and you print each page yourself. The printed browser header supplies the paper title, date, and URL.</div>

<h2 class="noprint">One-time setup</h2>
<div class="step noprint"><b class="n">A</b><b>Install the highlighter:</b> drag this button to your browser’s bookmarks bar:
 <a class="bm" href="${bookmarkletHref()}">Highlight independent citations</a>
 <span class="muted">(if the bookmarks bar is hidden: Cmd/Ctrl+Shift+B)</span></div>
<div class="step noprint"><b class="n">B</b><b>Copy your highlight key:</b>
 <button class="copy" onclick="(function(btn){var txt=document.getElementById('key').textContent;function ok(){btn.textContent='Copied. Paste it when the bookmarklet asks';}if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(ok).catch(fb);}else fb();function fb(){var ta=document.createElement('textarea');ta.value=txt;document.body.appendChild(ta);ta.select();try{document.execCommand('copy');ok();}finally{document.body.removeChild(ta);}}})(this)">Copy highlight key</button>
 <span class="muted">The first time you click the bookmarklet on scholar.google.com it will ask you to paste this. It is stored there afterwards, so you paste it once.</span></div>

<h2>Per-page workflow (repeat for each row below)</h2>
<div class="step"><b class="n">1</b>Click the paper’s <b>“Cited by” page</b> link. ${rows.some((r) => r.linkIsSearch) ? 'Rows marked <i>search</i> open a Scholar search. Click the result’s “Cited by N” link there first.' : ''}</div>
<div class="step"><b class="n">2</b>Click the <b>bookmarklet</b>. Independent citation titles turn <span style="background:#ff0">yellow</span>; a green bar reports how many were highlighted (the bar does not print).</div>
<div class="step"><b class="n">3</b><b>Print to PDF</b> (Cmd/Ctrl+P, then “Save as PDF”). In Chrome enable <b>More settings, Headers and footers</b>. This prints your paper’s title at the top of every page, which the required format asks for.</div>
<div class="step"><b class="n">4</b>If there are more results pages (10 citations per page), go to the next page and repeat steps 2 and 3.</div>
<div class="step"><b class="n">5</b>When all rows are done: screenshot your <a href="${escapeHtml(profileUrl || 'https://scholar.google.com')}">Scholar profile page</a> showing the total citation count (same day), then merge everything into one PDF (macOS Preview: open one PDF, View, Thumbnails, drag the others in) or a single organized .zip.</div>
<div class="warn">Highlight only English-language citations unless you will provide certified translations. If a
non-English citation is highlighted by the tool and you do not plan to translate it, print that page without
clicking the bookmarklet and highlight the remaining titles manually, or simply exclude it and adjust the count
you report.</div>

<h2>Checklist of every cited paper with citations (${rows.length} papers, ${s.totalIndependent || 0} independent citations)</h2>
<table><thead><tr><th class="done noprint">Done</th><th>#</th><th>Your paper</th><th>Year</th><th>Indep.</th><th>Total</th><th>Est. pages</th><th>“Cited by” page</th></tr></thead><tbody>
${rows.map((r, i) => `<tr>
 <td class="noprint"><input type="checkbox" class="done"></td><td>${i + 1}</td>
 <td>${escapeHtml(r.title)}<details><summary>${r.titles.length} independent titles (cross-check)</summary><ol>${r.titles.map((t) => '<li>' + escapeHtml(t) + '</li>').join('')}</ol></details></td>
 <td>${r.year || ''}</td><td><b>${r.independent}</b></td><td>${r.total}</td>
 <td>~${Math.max(1, Math.ceil((r.scholarCitedBy || r.total) / 10))}</td>
 <td><a href="${escapeHtml(r.link)}" target="_blank" rel="noopener">${r.linkIsSearch ? 'search' : 'open'}</a></td>
</tr>`).join('')}
</tbody></table>

<p class="muted" style="margin-top:18px">Generated by the Independent Citation Report tool v${util().AppConfig.version} on ${genDate}.
The classification behind the highlighting is fully audited (OpenAlex and Crossref author lists; see the main PDF and Excel report).
Checkboxes are for your own tracking and are not saved.</p>
<script type="application/json" id="key">${keyJson}</script>
</body></html>`;

    download(new Blob([html], { type: 'text/html;charset=utf-8' }),
      `citation-highlight-kit_${slugName(project)}_${genDate}.html`);
  }

  /* ------------------------------------------------------------------ *
   * 2. Dated pie chart (PNG)
   * ------------------------------------------------------------------ */
  function downloadPieChart(project) {
    if (!requireAnalysis(project)) return;
    const s = (project.analysis && project.analysis.summary) || {};
    const m = project.meta || {};
    const ind = s.totalIndependent || 0, dep = s.totalDependent || 0, unv = s.totalUnverified || 0;
    const slices = [
      { label: 'Independent', value: ind, color: '#0a7a3d' },
      { label: 'Dependent (self/collaborator)', value: dep, color: '#b3402a' },
    ];
    if (unv > 0) slices.push({ label: 'Unverified (not counted)', value: unv, color: '#9aa4ae' });
    const total = slices.reduce((a, x) => a + x.value, 0);
    if (!total) { alert('No classified citations to chart.'); return; }

    const W = 1000, H = 640, cx = 330, cy = 330, R = 240;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = '#16202a'; ctx.font = 'bold 28px Arial';
    ctx.fillText('Independent vs. dependent citations', 40, 52);
    ctx.font = '16px Arial'; ctx.fillStyle = '#5a6773';
    const genDate = ((project.analysis && project.analysis.runAt) || util().nowIso()).slice(0, 10);
    ctx.fillText(`${m.authorConfirmedName || ''} · generated ${genDate} · Independent Citation Report v${util().AppConfig.version}`, 40, 78);

    const nonZero = slices.filter((sl) => sl.value > 0);
    let a0 = -Math.PI / 2;
    nonZero.forEach((sl) => {
      const a1 = a0 + (sl.value / total) * Math.PI * 2;
      ctx.beginPath();
      if (nonZero.length === 1) {
        ctx.arc(cx, cy, R, 0, Math.PI * 2);
      } else {
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, R, a0, a1);
        ctx.closePath();
      }
      ctx.fillStyle = sl.color; ctx.fill();
      if (nonZero.length > 1) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3; ctx.stroke(); }
      // % label inside slice
      const mid = (a0 + a1) / 2;
      const lx = nonZero.length === 1 ? cx : cx + Math.cos(mid) * R * 0.62;
      const ly = nonZero.length === 1 ? cy : cy + Math.sin(mid) * R * 0.62;
      const pct = Math.round((sl.value / total) * 1000) / 10;
      if (pct >= 3) {
        ctx.fillStyle = '#ffffff'; ctx.font = 'bold 22px Arial'; ctx.textAlign = 'center';
        ctx.fillText(pct + '%', lx, ly + 8); ctx.textAlign = 'left';
      }
      a0 = a1;
    });

    // Legend
    let ly = 250;
    slices.forEach((sl) => {
      ctx.fillStyle = sl.color; ctx.fillRect(640, ly - 16, 22, 22);
      ctx.fillStyle = '#16202a'; ctx.font = '18px Arial';
      ctx.fillText(`${sl.label}: ${sl.value}`, 672, ly + 2);
      ly += 40;
    });
    ctx.font = 'bold 20px Arial';
    ctx.fillText(`Verified total: ${(s.totalVerified || 0)}`, 640, ly + 12);
    ctx.fillText(`Independent ratio: ${s.independentRatio != null ? Math.round(s.independentRatio * 1000) / 10 + '%' : 'n/a'}`, 640, ly + 44);

    canvas.toBlob((blob) => {
      if (blob) download(blob, `independent-citation-piechart_${slugName(project)}_${genDate}.png`);
    }, 'image/png');
  }

  /* ------------------------------------------------------------------ *
   * 3. Citation-examples shortlist (HTML, printable)
   * Ranks INDEPENDENT citations by implementation strength and buckets
   * them by the implemented / compared / utilized / verified rubric.
   * ------------------------------------------------------------------ */
  function exampleScore(c) {
    let score = 0;
    const intents = c.intents || [];
    if (c.isInfluential) score += 4;
    if (intents.includes('methodology')) score += 3;
    if (intents.includes('result')) score += 2;
    if (c.notability === 'Built upon') score += 2;
    score += Math.min((c.contexts || []).length, 3);
    if (c.isReview) score += 1;
    if ((c.citingCitedByCount || 0) >= 100) score += 1;
    return score;
  }

  function exampleBucket(c) {
    const intents = c.intents || [];
    if (c.isInfluential || intents.includes('methodology')) return 'Implemented / utilized your method';
    if (intents.includes('result')) return 'Compared with or verified your results';
    if (c.isReview) return 'Review article discussing your work';
    return 'Substantive mention';
  }

  function downloadExamplesShortlist(project, topN = 25) {
    const cites = requireAnalysis(project); if (!cites) return;
    const { escapeHtml, cleanText, nowIso } = util();
    const m = project.meta || {};
    const genDate = ((project.analysis && project.analysis.runAt) || nowIso()).slice(0, 10);

    const independent = cites.filter((c) => c.classification === 'independent');
    const enriched = independent.some((c) => (c.contexts || []).length || (c.intents || []).length || c.isInfluential);
    const ranked = independent
      .map((c) => ({ c, score: exampleScore(c) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topN);

    const entry = (x, i) => {
      const c = x.c;
      const why = [];
      if (c.isInfluential) why.push('flagged “influential citation” by Semantic Scholar');
      if ((c.intents || []).length) why.push('citation intent: ' + c.intents.join(', '));
      if (c.notability && c.notability !== 'Unknown') why.push(c.notability);
      if (c.isReview) why.push('review article');
      if ((c.citingCitedByCount || 0) >= 100) why.push(`citing paper itself highly cited (${c.citingCitedByCount})`);
      const ctxs = (c.contexts || []).slice(0, 3);
      return `<div class="ex">
 <div class="rank">#${i + 1}</div>
 <div class="body">
  <div class="bucket">${escapeHtml(exampleBucket(c))}</div>
  <b>${escapeHtml(cleanText(c.citingTitle))}</b> (${c.year || 'n.d.'}) · ${escapeHtml(cleanText(c.venue || ''))}
  ${c.doi ? ' · <a href="https://doi.org/' + escapeHtml(c.doi) + '">doi:' + escapeHtml(c.doi) + '</a>' : ''}
  <div class="muted">cites: ${escapeHtml(cleanText(c.citedPaperTitle))}</div>
  ${why.length ? '<div class="why">Why selected: ' + escapeHtml(why.join(' · ')) + '</div>' : ''}
  ${ctxs.length ? '<blockquote>' + ctxs.map((t) => '“' + escapeHtml(cleanText(t)) + '”').join('<br>') + '</blockquote>' : ''}
 </div></div>`;
    };

    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<title>Citation examples shortlist, ${escapeHtml(m.authorConfirmedName || '')}</title>
<style>
 body{font:15px/1.55 Arial,Helvetica,sans-serif;color:#16202a;max-width:900px;margin:24px auto;padding:0 18px}
 h1{font-size:22px;margin-bottom:2px}.muted{color:#5a6773;font-size:13px}
 .warn{background:#fff7e0;border:1px solid #e8d48a;border-radius:8px;padding:10px 14px;margin:12px 0}
 .ex{display:flex;gap:12px;border:1px solid #d5dbe2;border-radius:8px;padding:12px 14px;margin:10px 0}
 .rank{font-weight:bold;color:#21426f;min-width:36px}
 .bucket{display:inline-block;background:#0a7a3d;color:#fff;border-radius:4px;padding:1px 8px;font-size:12px;margin-bottom:4px}
 .why{color:#0a5a2d;font-size:13px;margin-top:3px}
 blockquote{margin:6px 0 0;padding:6px 10px;border-left:3px solid #cfe3d4;color:#39434d;font-style:italic;font-size:13.5px}
</style></head><body>
<h1>Citation-examples shortlist (independent citations only)</h1>
<p class="muted">${escapeHtml(m.authorConfirmedName || '')} · generated ${genDate} · ranked by implementation-strength signals
(influential flag, methodology/result intent, citing sentences, review discussion) following the
implemented / compared / utilized / verified rubric. Top ${ranked.length} of ${independent.length} independent citations.</p>
${enriched ? '' : `<div class="warn"><b>Better ranking available:</b> run “Fetch citation sentences &amp; notability” in
step 7 first. The shortlist will then include the actual citing sentences and Semantic Scholar's intent signals.
The current ranking uses only weaker signals (review flag, citing paper's own citation count).</div>`}
<div class="warn">Before submitting any example, open the citing paper and confirm the discussion of your work is
substantive and positive. Skip citations that mention limitations or merely list your paper as background.</div>
${ranked.map(entry).join('')}
<p class="muted">Generated by the Independent Citation Report tool v${util().AppConfig.version}.</p>
</body></html>`;

    download(new Blob([html], { type: 'text/html;charset=utf-8' }),
      `citation-examples-shortlist_${slugName(project)}_${genDate}.html`);
  }

  window.Evidence = { downloadEvidencePack, downloadPieChart, downloadExamplesShortlist, buildKey, bookmarkletHref };
})();
