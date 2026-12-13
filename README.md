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

![Walkthrough of the app on a made-up profile](assets/demo.webp)

The recording uses a made-up profile. The sample report linked above is the Scholar profile of the author of this tool.

## How to use

There are four ways to bring a profile in. Each one ends on step 3, where the papers are reviewed. The clips use a
made-up profile.

**1. Scholar button.** Drag **Send to Citation Report** from step 1 to the bookmarks bar, open the Scholar profile
and click the bookmark. It reads every page of the publication list in your own Scholar tab and opens the tool with
it. Google does not let a website read a Scholar profile, so a pasted Scholar link usually fails on the hosted page.

![The Scholar button: drag it to the bookmarks bar, then click it on the profile](assets/way-button.webp)

**2. Copied profile page.** Open the profile, click **Show more** until all papers are listed, copy the whole page and
paste it into the box.

![The copied profile page pasted into the box](assets/way-paste.webp)

**3. ORCID iD or OpenAlex link.** Paste it into the link box and click **Import**. The works are read from OpenAlex.

![An ORCID iD in the link box](assets/way-orcid.webp)

**4. Author name.** Names on OpenAlex that start with the typed text are listed while you type, with institution,
works and ORCID iD.

![An author name in the name finder](assets/way-name.webp)

On your own computer, `python3 serve.py` also reads a pasted Scholar link.

<details>
<summary>The steps after the import</summary>

2. **Confirm** the name of the owner and its other spellings.
3. **Review** the paper matches. A tentative match stays out until you click **Use**.
4. **Coauthors and areas** are built with no input.
5. **Impact factors** are optional: upload a journal list or use the OpenAlex metric.
6. **Run** the analysis.
7. **Download** the PDF, Excel, CSV and evidence pack.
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
