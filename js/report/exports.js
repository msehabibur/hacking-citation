/*
 * exports.js — CSV, Excel (SheetJS), and PDF (jsPDF) report generation.
 * All exports carry the full audit trail: source DB, source URL, retrieval
 * date, and the classification justification.
 */
(function () {
  const { escapeHtml, cleanText } = window.Util;
  const ct = (s) => cleanText(s == null ? '' : s);

  // The canonical citation-table column order (matches the spec).
  const COLUMNS = [
    'My Cited Paper', 'My Cited Paper Authors', 'Citing Paper Title', 'Citing Paper Authors',
    'Year', 'Venue / Journal', 'DOI', 'Source Database', 'Source URL',
    'Independent / Dependent / Unverified', 'Shared Author(s)', 'Citation Type Justification',
    'Journal Impact Factor', 'Impact Factor Source', 'Citation Category', 'Citing Paper Cited-by',
    'Article Type', 'Manually Verified', 'Retrieved At',
    'Notability', 'Notability Basis', 'Citation Intent', 'Influential (S2)', 'Citing Sentence(s)',
  ];

  function classLabel(c) {
    return c.classification === 'independent' ? 'Independent'
      : c.classification === 'dependent' ? 'Dependent' : 'Unverified (do not use)';
  }

  // A spreadsheet cell holds at most 32,767 characters.
  const CELL_MAX = 32000;
  const cell = (v) => (typeof v === 'string' && v.length > CELL_MAX ? v.slice(0, CELL_MAX) + ' ...' : v);

  // The cited paper's author list is the same for all of its citations: join it once.
  const joined = new WeakMap();
  function joinNames(list) {
    if (!list || !list.length) return '';
    let v = joined.get(list);
    if (v == null) { v = cell(list.map(ct).join('; ')); joined.set(list, v); }
    return v;
  }

  function citingAuthorsText(c) {
    const names = c.citingAuthors || [];
    const more = (c.citingAuthorCount || names.length) - names.length;
    return cell(names.map(ct).join('; ') + (more > 0 ? `; and ${more} more (full list read from OpenAlex)` : ''));
  }

  function citationRow(c) {
    return [
      ct(c.citedPaperTitle),
      joinNames(c.citedPaperAuthors),
      ct(c.citingTitle),
      citingAuthorsText(c),
      c.year || '',
      ct(c.venue),
      c.doi || '',
      c.sourceDb || '',
      c.sourceUrl || '',
      classLabel(c),
      cell((c.sharedAuthors || []).map((s) => `${s.citing} = ${s.cited}`).join('; ')),
      cell(c.justification || ''),
      c.impactFactor != null ? c.impactFactor : 'Unknown',
      c.impactFactorSource || 'Unknown',
      c.citationCategory || '',
      c.citingCitedByCount != null ? c.citingCitedByCount : '',
      c.isReview ? 'Review' : (c.type || 'Research article'),
      c.manualVerified ? 'Yes' : 'No',
      c.retrievedAt || '',
      c.notability || 'Unknown',
      ct(c.notabilityReason || ''),
      (c.intents || []).join('; '),
      c.isInfluential ? 'Yes' : '',
      cell((c.contexts || []).map(ct).join('  ||  ')),
    ];
  }

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
  }

  function csvEscape(v) {
    let s = String(v == null ? '' : v);
    // Neutralize Excel/Sheets formula injection on text cells (keep negative numbers intact).
    if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-\d+(\.\d+)?$/.test(s))) {
      s = "'" + s;
    }
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCsv(rows) {
    return rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
  }

  function exportCsv(project) {
    const cites = (project.analysis && project.analysis.citations) || [];
    if (!project.analysis) { alert('Run the analysis first (step 6).'); return; }
    // One text part per row, so a long record never has to fit in a single string.
    const parts = ['\uFEFF' + COLUMNS.map(csvEscape).join(',')];
    for (const c of cites) parts.push('\r\n' + citationRow(c).map(csvEscape).join(','));
    download(new Blob(parts, { type: 'text/csv;charset=utf-8;' }), filename(project, 'csv'));
  }

  function filename(project, ext) {
    const who = (project.meta && project.meta.authorConfirmedName || 'author')
      .replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    const date = (project.analysis && project.analysis.runAt || window.Util.nowIso()).slice(0, 10);
    return `independent-citation-report_${who}_${date}.${ext}`;
  }

  // The profile URL is blank when the profile was imported via copy-paste;
  // fall back to the canonical URL built from the captured Scholar user id.
  function profileUrl(m) {
    return m.scholarProfileUrl ||
      (m.scholarUserId ? `https://scholar.google.com/citations?user=${m.scholarUserId}&hl=en` : '');
  }

  function summaryRows(project) {
    const s = (project.analysis && project.analysis.summary) || {};
    const m = project.meta || {};
    const pct = (x) => (x == null ? '' : (Math.round(x * 1000) / 10) + '%');
    const rows = [
      ['Independent Citation Report: summary'],
      ['Author', m.authorConfirmedName || ''],
      ['Google Scholar profile', profileUrl(m)],
      ['Report generated', project.analysis && project.analysis.runAt || ''],
      ['App version', window.Util.AppConfig.version],
      [],
      ['Metric', 'Value'],
      ['Papers analyzed', project.analysis && project.analysis.analyzedPaperCount || 0],
      ['Total citations found', s.totalCitations || 0],
      ['Total verified citations', s.totalVerified || 0],
      ['Total verified independent citations', s.totalIndependent || 0],
      ['Total verified dependent citations', s.totalDependent || 0],
      ['Total unverified citations', s.totalUnverified || 0],
      ['Independent citation ratio (independent / verified)', pct(s.independentRatio)],
      [],
      ['Impact Factor buckets (all citations)', ''],
      ['IF > 20', s.citationsIF_gt20 || 0],
      ['IF 10–20', s.citationsIF_10_20 || 0],
      ['IF 5–10', s.citationsIF_5_10 || 0],
      ['IF < 5', s.citationsIF_lt5 || 0],
      ['IF unknown', s.citationsIF_unknown || 0],
      [],
      ['Independent citations, IF > 20', s.independentIF_gt20 || 0],
      ['Independent citations, IF > 10', s.independentIF_gt10 || 0],
      ['Independent citations from top journals (IF ≥ 10)', s.independentTopJournals || 0],
      ['Independent citations from review articles', s.independentReview || 0],
      ['Independent citations from research articles', s.independentResearch || 0],
      [`Citations from highly-cited papers (≥ ${s.highlyCitedThreshold || 100} cites)`, s.highlyCited || 0],
      [`Independent citations from highly-cited papers`, s.independentHighlyCited || 0],
    ];
    return rows;
  }

  function mapToRows(obj, headerA, headerB) {
    const rows = [[headerA, headerB]];
    Object.entries(obj || {}).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => rows.push([k, v]));
    return rows;
  }

  const EXCEL_SPLIT_MAX = 20000;  // above this, the per-class copies of the citation sheet are left out
  const PDF_ROWS_MAX = 1500;      // rows per detail table in the PDF

  function exportExcel(project) {
    if (!project.analysis) { alert('Run the analysis first (step 6).'); return; }
    if (typeof XLSX === 'undefined') { alert('SheetJS is not loaded. Check your connection.'); return; }
    const s = (project.analysis && project.analysis.summary) || {};
    const cites = (project.analysis && project.analysis.citations) || [];
    const wb = XLSX.utils.book_new();
    const addSheet = (name, aoa) =>
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name.slice(0, 31));

    // Each citation row is built once and reused by the sheets that list it.
    const rowOf = new Map();
    const row = (c) => { let r = rowOf.get(c); if (!r) { r = citationRow(c); rowOf.set(c, r); } return r; };
    // A very long record goes into one citation sheet: the classification
    // column can be filtered in Excel, and three more copies of the rows
    // would not fit in the browser's memory.
    const oneSheet = cites.length > EXCEL_SPLIT_MAX;
    const summary = summaryRows(project);
    if (oneSheet) {
      summary.push([], [`This record has ${cites.length} citations, so they are all on the sheet "All citations". ` +
        'Filter its classification column to list one class.']);
    }
    addSheet('Summary', summary);

    addSheet('All citations', [COLUMNS, ...cites.map(row)]);
    if (!oneSheet) {
      addSheet('Independent only', [COLUMNS, ...cites.filter((c) => c.classification === 'independent').map(row)]);
      addSheet('Dependent only', [COLUMNS, ...cites.filter((c) => c.classification === 'dependent').map(row)]);
      addSheet('Unverified', [COLUMNS, ...cites.filter((c) => c.classification === 'unverified').map(row)]);
    }
    const builtUpon = cites.filter((c) => c.notability === 'Built upon');
    if (builtUpon.length) addSheet('Built upon (notable)', [COLUMNS, ...builtUpon.map(row)]);

    const pp = [['Cited Paper', 'Year', 'Total', 'Independent', 'Dependent', 'Unverified', 'Scholar Cited-by'],
      ...((s.perPaper || []).map((p) => [p.title, p.year || '', p.total, p.independent, p.dependent, p.unverified, p.scholarCitedBy == null ? '' : p.scholarCitedBy]))];
    addSheet('Paper breakdown', pp);

    const ifRows = [['Impact Factor bucket', 'All citations', 'Independent citations'],
      ['IF > 20', s.ifBuckets?.['>20'] || 0, s.independentIfBuckets?.['>20'] || 0],
      ['IF 10–20', s.ifBuckets?.['10-20'] || 0, s.independentIfBuckets?.['10-20'] || 0],
      ['IF 5–10', s.ifBuckets?.['5-10'] || 0, s.independentIfBuckets?.['5-10'] || 0],
      ['IF < 5', s.ifBuckets?.['<5'] || 0, s.independentIfBuckets?.['<5'] || 0],
      ['IF unknown', s.ifBuckets?.unknown || 0, s.independentIfBuckets?.unknown || 0]];
    addSheet('Impact Factor breakdown', ifRows);

    const aliasRows = [['Alias group', 'Names treated as the same person']];
    (project.aliases || []).forEach((g) => aliasRows.push([g.label || g.id, (g.names || []).join(' | ')]));
    addSheet('Author aliases', aliasRows);

    // The research profile: coauthors with affiliations, and research areas.
    const profile = window.Profile.build(project);
    addSheet('Coauthors', [['Coauthor', 'Other spellings', 'Affiliation', 'Other affiliations', 'Country', 'Shared papers', 'First year', 'Last year', 'OpenAlex author', 'ORCID']]
      .concat(profile.coauthors.map((c) => [c.name, c.variants.filter((v) => v !== c.name).join(' | '), c.affiliation || '', c.institutions.slice(1).join(' | '), c.country || '',
        c.papers, c.firstYear || '', c.lastYear || '', c.openalexId ? `https://openalex.org/${c.openalexId}` : '', c.orcid || ''])));
    const areaRow = (level) => (r) => [level, r.name, r.count, r.citations, r.independent, r.perPaper];
    addSheet('Research areas', [['Level', 'Area', 'Papers', 'Citations found', 'Independent citations', 'Citations per paper']]
      .concat(profile.areas.fields.map(areaRow('Field')))
      .concat(profile.areas.subfields.map(areaRow('Subfield')))
      .concat(profile.areas.topics.map(areaRow('Topic'))));
    addSheet('Keywords', [['Keyword', 'Papers', 'Citations found', 'Independent citations', 'Citations per paper']]
      .concat(profile.keywords.rows.map((r) => [r.name, r.count, r.citations, r.independent, r.perPaper])));
    // How the most cited papers connect: one row per pair and kind of link.
    const linkRows = [['Paper', 'Year', 'Linked paper', 'Year', 'Kind of link', 'Count']];
    for (const [mode, label] of [['cocited', 'Cited together by this many papers'], ['direct', 'The first paper cites the second'], ['coupled', 'Shared references']]) {
      const g = window.Profile.paperGraph(project, mode);
      if (g.mode !== mode) continue;
      for (const l of g.links) linkRows.push([g.nodes[l.source].title, g.nodes[l.source].year || '', g.nodes[l.target].title, g.nodes[l.target].year || '', label, l.weight]);
    }
    addSheet('Paper links', linkRows);

    const logRows = [['Timestamp', 'Action', 'Detail']];
    (project.manualLog || []).forEach((l) => logRows.push([l.at, l.action, l.detail]));
    addSheet('Manual corrections log', logRows);

    const srcRows = [['Source', 'Detail', 'Retrieved / used at'],
      ['OpenAlex', 'Primary source: citing works + verified author lists', project.analysis?.runAt || ''],
      ['Crossref', 'Secondary source: author-list verification by DOI/title', project.analysis?.runAt || ''],
      ['Semantic Scholar', project.analysis?.usedS2 ? 'Secondary source: additional citing works' : 'Not used in this run', project.analysis?.runAt || ''],
      ['Google Scholar', 'Initial publication list only (author lists NOT taken from Scholar)', project.meta?.scholarImportedAt || ''],
      ['Journal metrics', project.impact?.source || 'None uploaded', project.impact?.uploadedAt || '']];
    addSheet('Data sources', srcRows);

    const byYear = [['Year', 'Independent citations'], ...Object.entries(s.independentByYear || {}).sort((a, b) => a[0] - b[0])];
    addSheet('Independent by year', byYear);
    addSheet('Citations by venue', mapToRows(s.byVenue, 'Venue / Journal', 'Citations'));
    if (Object.keys(s.byCountry || {}).length) addSheet('Citations by country', mapToRows(s.byCountry, 'Country', 'Citations'));
    if (Object.keys(s.byInstitution || {}).length) addSheet('Citations by institution', mapToRows(s.byInstitution, 'Institution', 'Citations'));

    XLSX.writeFile(wb, filename(project, 'xlsx'), { compression: true });
  }

  function exportPdf(project) {
    if (!project.analysis) { alert('Run the analysis first (step 6).'); return; }
    if (typeof window.jspdf === 'undefined') { alert('jsPDF is not loaded. Check your connection.'); return; }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'letter' });
    const s = (project.analysis && project.analysis.summary) || {};
    const m = project.meta || {};
    const cites = (project.analysis && project.analysis.citations) || [];
    const W = doc.internal.pageSize.getWidth();
    const pct = (x) => (x == null ? 'n/a' : (Math.round(x * 1000) / 10) + '%');
    // jsPDF's built-in fonts are Latin-1 only — transliterate everything.
    const pd = (v) => window.Util.pdfSafe(ct(v));
    let y = 54;

    doc.setFont('helvetica', 'bold'); doc.setFontSize(17);
    doc.text('Independent Citation Report', 40, y); y += 8;
    doc.setDrawColor(30); doc.line(40, y, W - 40, y); y += 20;

    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    const meta = [
      `Author: ${pd(m.authorConfirmedName) || '-'}`,
      `Google Scholar profile: ${pd(profileUrl(m)) || '-'}`,
      `Report generated: ${(project.analysis && project.analysis.runAt || '').replace('T', ' ').slice(0, 19)} UTC`,
      `Papers analyzed: ${project.analysis && project.analysis.analyzedPaperCount || 0}`,
    ];
    meta.forEach((t) => {
      const lines = doc.splitTextToSize(t, W - 80);
      doc.text(lines, 40, y);
      y += lines.length * 13 + 3;
    });
    y += 6;

    doc.autoTable({
      startY: y,
      head: [['Summary metric', 'Value']],
      body: [
        ['Total citations found', String(s.totalCitations || 0)],
        ['Total verified citations', String(s.totalVerified || 0)],
        ['Verified independent citations', String(s.totalIndependent || 0)],
        ['Verified dependent citations', String(s.totalDependent || 0)],
        ['Unverified citations (do not use)', String(s.totalUnverified || 0)],
        ['Independent citation ratio', pct(s.independentRatio)],
        ['Independent (IF > 20)', String(s.independentIF_gt20 || 0)],
        ['Independent (IF > 10)', String(s.independentIF_gt10 || 0)],
        ['Independent (top journals, IF >= 10)', String(s.independentTopJournals || 0)],
        ['Independent (highly-cited citing papers)', String(s.independentHighlyCited || 0)],
      ],
      styles: { fontSize: 9, cellPadding: 4 },
      headStyles: { fillColor: [33, 66, 120] },
      theme: 'grid', margin: { left: 40, right: 40 },
    });
    y = doc.lastAutoTable.finalY + 22;

    doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    doc.text('Paper-by-paper breakdown', 40, y); y += 6;
    doc.autoTable({
      startY: y + 4,
      head: [['Cited paper', 'Year', 'Total', 'Indep.', 'Dep.', 'Unver.']],
      body: (s.perPaper || []).map((p) => [pd(p.title), p.year || '', p.total, p.independent, p.dependent, p.unverified]),
      styles: { fontSize: 8, cellPadding: 3, overflow: 'linebreak' },
      columnStyles: { 0: { cellWidth: 250 } },
      headStyles: { fillColor: [33, 66, 120] }, theme: 'grid', margin: { left: 40, right: 40 },
    });

    // Independent citations detail
    doc.addPage();
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    const indep = cites.filter((c) => c.classification === 'independent');
    const dep = cites.filter((c) => c.classification === 'dependent');
    // A table of tens of thousands of rows would run to thousands of pages:
    // the PDF lists the first rows and points to the CSV/Excel files for the rest.
    const capNote = (shown, total) => (total > shown
      ? `First ${shown} of ${total} listed. The CSV and Excel files hold all of them.` : '');
    doc.text('Verified independent citations', 40, 48);
    if (indep.length > PDF_ROWS_MAX) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
      doc.text(capNote(PDF_ROWS_MAX, indep.length), 40, 62);
    }
    doc.autoTable({
      startY: indep.length > PDF_ROWS_MAX ? 72 : 60,
      head: [['#', 'Citing paper', 'Year', 'Venue', 'DOI', 'Cited paper']],
      body: indep.slice(0, PDF_ROWS_MAX).map((c, i) => [
        i + 1, pd(c.citingTitle), c.year || '', pd(c.venue), c.doi || '', pd(c.citedPaperTitle)]),
      styles: { fontSize: 7.5, cellPadding: 3, overflow: 'linebreak' },
      columnStyles: { 1: { cellWidth: 150 }, 3: { cellWidth: 90 }, 4: { cellWidth: 90 }, 5: { cellWidth: 120 } },
      headStyles: { fillColor: [22, 120, 66] }, theme: 'grid', margin: { left: 40, right: 40 },
    });

    // Dependent citations with shared authors
    doc.addPage();
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    doc.text('Dependent citations (shared authors shown)', 40, 48);
    if (dep.length > PDF_ROWS_MAX) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
      doc.text(capNote(PDF_ROWS_MAX, dep.length), 40, 62);
    }
    doc.autoTable({
      startY: dep.length > PDF_ROWS_MAX ? 72 : 60,
      head: [['#', 'Citing paper', 'Year', 'Shared author(s)', 'Cited paper']],
      body: dep.slice(0, PDF_ROWS_MAX).map((c, i) => [
        i + 1, pd(c.citingTitle), c.year || '', (c.sharedAuthors || []).slice(0, 12).map((x) => pd(x.citing) + ' = ' + pd(x.cited)).join('; '), pd(c.citedPaperTitle)]),
      styles: { fontSize: 7.5, cellPadding: 3, overflow: 'linebreak' },
      columnStyles: { 1: { cellWidth: 150 }, 3: { cellWidth: 150 }, 4: { cellWidth: 120 } },
      headStyles: { fillColor: [150, 60, 40] }, theme: 'grid', margin: { left: 40, right: 40 },
    });

    // Methodology / audit statement
    doc.addPage();
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    doc.text('Methodology & audit statement', 40, 48);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
    const method = [
      'Definition of independence: a citing paper is counted as an independent citation of a given paper only if it shares no author with that specific cited paper. If one or more authors are shared, the citation is dependent.',
      '',
      'Author verification: author lists for both the cited papers and every citing paper were obtained from OpenAlex (primary) and Crossref (secondary) via their public APIs. Author names shown by Google Scholar were NOT used for classification. Google Scholar was used only to assemble the initial list of the author\'s publications.',
      '',
      'Name matching: names were normalized (accent-folding, punctuation removal, surname + initials parsing). Two names are treated as the same person when surnames match and all shared-position initials agree, plus any author aliases the applicant explicitly confirmed. The matcher is deliberately conservative: when identity is uncertain it favors "dependent", so independent counts are never inflated.',
      '',
      'Unverified citations: when the full author list of a citing paper could not be retrieved, the citation is marked "Unverified (do not use)" and is excluded from independent and dependent counts.',
      '',
      'Long author lists: OpenAlex lists return the first 100 authors of a work. A citing paper with more authors is counted as independent only after its complete author list was read and compared.',
      '',
      `Journal impact metrics: ${pd((project.impact && project.impact.source) || (project.analysis && project.analysis.impactSource) || 'None loaded (all reported as Unknown)')}. Where no match was found, the metric is reported as "Unknown".`,
      '',
      `Audit trail: every citation record in the accompanying CSV/Excel files includes its source database, source URL, retrieval timestamp, classification, shared authors (if any), and a plain-language justification. Report generated by the Independent Citation Report tool v${window.Util.AppConfig.version} on ${(project.analysis && project.analysis.runAt || '').slice(0, 10)}.`,
    ];
    let my = 64;
    method.forEach((p) => {
      const lines = doc.splitTextToSize(p, W - 80);
      doc.text(lines, 40, my); my += lines.length * 12 + 4;
      if (my > doc.internal.pageSize.getHeight() - 50) { doc.addPage(); my = 50; }
    });

    // Footer page numbers
    const pages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120);
      doc.text(`Page ${i} of ${pages}  -  Independent Citation Report  -  ${pd(m.authorConfirmedName) || ''}`,
        40, doc.internal.pageSize.getHeight() - 24);
    }
    doc.save(filename(project, 'pdf'));
  }

  window.Exports = { exportCsv, exportExcel, exportPdf, COLUMNS, citationRow, classLabel, csvEscape, toCsv };
})();
