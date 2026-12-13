# Independent Citation Report

**An independent citation calculator for Google Scholar: count the citations of a profile that share no author with the cited paper, with self-citations and coauthor citations left out.**

[![tests](https://github.com/msehabibur/hacking-citation/actions/workflows/tests.yml/badge.svg)](https://github.com/msehabibur/hacking-citation/actions/workflows/tests.yml)
[![license](https://img.shields.io/badge/license-MIT-0891B2)](LICENSE)
[![live app](https://img.shields.io/badge/live%20app-open-DB2777)](https://msehabibur.github.io/hacking-citation/)
[![sample report](https://img.shields.io/badge/sample%20report-open-15803D)](https://msehabibur.github.io/hacking-citation/?sample)

<div align="justify">

The tool reads the publication list of a Google Scholar profile, finds the author list of each paper and of each
citing paper in OpenAlex and Crossref, and labels each citation as independent, dependent or unverified. It also
shows the coauthors, research areas, keyword map and paper graph of the profile. Everything runs in the browser.

Live app: https://msehabibur.github.io/hacking-citation/

<p align="center"><b>Use of the tool, updated live:</b>
<a href="https://msehabibur.github.io/hacking-citation/stats.html"><img alt="visits" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fopensci.goatcounter.com%2Fcounter%2FTOTAL.json&query=%24.count&label=visits&color=0891B2&cacheSeconds=600"></a>
<a href="https://msehabibur.github.io/hacking-citation/stats.html"><img alt="likes" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fopensci.goatcounter.com%2Fcounter%2Flike-submitted.json&query=%24.count&label=likes&color=DB2777&cacheSeconds=600"></a>
<a href="https://msehabibur.github.io/hacking-citation/stats.html"><img alt="reports made" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fopensci.goatcounter.com%2Fcounter%2Fanalysis-completed.json&query=%24.count&label=reports%20made&color=15803D&cacheSeconds=600"></a>
<br><br>
<a href="https://msehabibur.github.io/hacking-citation/stats.html"><img alt="Visits per week" src="https://raw.githubusercontent.com/msehabibur/hacking-citation/stats/usage.svg" width="820"></a>
<br><a href="https://msehabibur.github.io/hacking-citation/stats.html">Open the dashboard</a>: visits, reports, imports and likes per day and per week.
</p>

![Walkthrough using Habibur Rahman’s Google Scholar profile](assets/demo.webp)

This is a real run on the Google Scholar profile of the author of this tool, recorded on 13 December 2026.

## How to use

1. **Import** your publications using one of the four routes below.
2. **Confirm** your name and its other spellings.
3. **Review** the paper matches and click **Use** to accept a tentative match.
4. **Explore** the coauthors, research areas, keyword map and paper graph.
5. **Choose** the OpenAlex journal metric or upload an optional JCR file.
6. **Run** the citation analysis.
7. **Review** the results and download the PDF, Excel, CSV or evidence pack.

<details>
<summary>Four ways to import publications</summary>

- **Scholar button.** Drag **Send to Citation Report** to the bookmarks bar, open your Scholar profile and click the bookmark.
- **Copied profile page.** Click **Show more** until all papers are listed, then copy the entire Scholar profile page and paste it into the box.
- **ORCID iD or OpenAlex link.** Paste your ORCID iD or OpenAlex author link into the link box and click **Import**.
- **Author name.** Type your name and pick the OpenAlex profile with the right affiliation and paper count.

</details>

## Classification

- **Independent**: both papers have an author list and no author is on both.
- **Dependent**: at least one author is on both papers. The shared names are shown on every row.
- **Unverified**: an author list is missing. These rows are left out of the independent share.

<details>
<summary>How two author entries are judged to be one person</summary>

Two entries are one person when they share an OpenAlex author ID or an ORCID, when the normalized names match
(accents, hyphenated and apostrophe surnames, suffixes, initials, a prefix such as "Md."), or when you put them in
one alias group. Two authors of the same paper are always two people. A name that fits two people is joined to the
one it shares an institution or a coauthor with. A citing paper with more than 100 authors is checked against its
full author list.
</details>

<details>
<summary>Why the count can differ from Google Scholar</summary>

| Cause | What the tool does |
| --- | --- |
| Google Scholar indexes more documents than any other source: 88% of all citations in a comparison of six sources [1]. A citing document with no OpenAlex record has no author list to check. | The Scholar total is shown next to the number found. Semantic Scholar (step 6) adds citing papers that OpenAlex lacks. |
| OpenAlex can hold a paper, or a citing paper, as a preprint and as the published version. | All records are read and a citing paper is counted once. |
| A Scholar profile can list one paper in several entries. | Entries with the same OpenAlex record are one paper, marked "Same paper as" in step 3. |
| A conference paper or preprint may have no DOI. | Papers are matched against the author's own OpenAlex works first. Step 3 has **Find** and **Set DOI** for the rest. |

[1] A. Martín-Martín, M. Thelwall, E. Orduna-Malea and E. Delgado López-Cózar, Scientometrics 126, 871 (2021).
https://doi.org/10.1007/s11192-020-03690-4
</details>

<details>
<summary>Long records and the OpenAlex key</summary>

Citing papers are read in pages of 200, so 50,000 citations need about 250 calls to OpenAlex. Without a key OpenAlex
allows 1,000 calls a day for a whole network; a [free key](https://openalex.org/settings/api-key) allows 10,000.
A run that reaches the limit keeps the papers it has finished, and the next run reads only the others. The project
is saved in the browser and opens on its results after a reload.
</details>

<details>
<summary>Research profile in step 4</summary>

- research areas from the OpenAlex topics, ranked by papers, citations or independent citations
- keyword map: circle size is papers, color is citations, a line joins keywords on the same papers
- paper graph: papers cited together, citing each other, or sharing references
- top coauthors with years, affiliations, country, OpenAlex and ORCID links, and the coauthor network

A paper with more than 30 authors, such as a hackathon report, adds no coauthors. Each graph has a **Save image** button, and no circle or name covers another.

![Keyword map and paper graph of a sample report](assets/research-map.webp)
</details>

<details>
<summary>Exports</summary>

- **CSV and Excel**: every citation with its source, link, retrieval time, shared authors and journal metric. Excel
  adds sheets by paper, year, venue, country, institution, coauthor, area, keyword and paper link.
- **PDF report**: summary, breakdown by paper, the independent and dependent tables and a methods note.
- **Evidence pack**: a highlight kit for the Scholar "Cited by" pages, a dated pie chart and a shortlist of
  independent citations.
- **Project file**: **Save project** and **Load project** move the work between computers.
</details>

## Repository

```
hacking-citation/
├── index.html          the page
├── stats.html          dashboard of tool use
├── css/styles.css
├── js/
│   ├── core/           requests, budget, name matching
│   ├── sources/        Google Scholar, OpenAlex, Crossref, Semantic Scholar
│   ├── analysis/       paper matching, classification, research profile, journal metrics
│   ├── report/         CSV, Excel, PDF and evidence pack
│   └── app/            project state, rendering, controller
├── assets/             sample report and pictures
├── scripts/usage.mjs   daily use counts for the dashboard, run every six hours
├── tests/run.mjs       58 tests, Node only, run on every push
├── serve.py            local server with the Scholar proxy
└── 404.html, sitemap.xml
```

<details>
<summary>Run locally and test</summary>

```bash
python3 serve.py          # then open http://localhost:8080/
node tests/run.mjs        # 58 tests
```

On macOS, `./start.command` starts the server and opens the browser, and `./stop.command` stops it. The tests
include a record of 50,000 citations and damaged project files.
</details>

## License

MIT

</div>
