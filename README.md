# Independent Citation Report

**An independent citation calculator for Google Scholar: count the citations of a profile that share no author with the cited paper, with self-citations and coauthor citations left out.**

[![tests](https://github.com/msehabibur/hacking-citation/actions/workflows/tests.yml/badge.svg)](https://github.com/msehabibur/hacking-citation/actions/workflows/tests.yml)
[![license](https://img.shields.io/badge/license-MIT-0891B2)](LICENSE)
[![live app](https://img.shields.io/badge/live%20app-open-DB2777)](https://msehabibur.github.io/hacking-citation/)

A browser tool for auditing independent citations. It reads the publication list of a Google Scholar profile, finds the verified author list of each paper and of each paper that cites it in OpenAlex and Crossref, and labels each citation as independent, dependent or unverified. It also shows the research profile behind the list: the research areas and keywords with their citations, a graph of how the papers connect, the coauthors with their affiliations, and the coauthor network. All processing runs in the browser.

**Live app:** https://msehabibur.github.io/hacking-citation/

**Sample report:** https://msehabibur.github.io/hacking-citation/?sample opens a finished report of the Google Scholar profile of the author of this tool, counted on 13 December 2026. It needs no profile and no key.

![Walkthrough of the app on a sample profile](assets/demo.webp)

*Recording of the app on a made-up profile. The names, papers and journals in it are made up.*

## How to use

Open the live app, or run it on your computer with `python3 serve.py` and open `http://localhost:8080/`. The app has seven steps.

1. **Import.** There are four ways:
   - Paste the link of the Google Scholar profile, or an ORCID iD, and click **Import**.
   - Drag the **Send to Citation Report** button to the bookmarks bar, open the Scholar profile and click the bookmark. It reads every page of the publication list in that tab and opens the tool with it.
   - Open the profile, click **Show more** until all papers are listed, copy the page, and paste it into the box.
   - Type the author's name. Names on OpenAlex that start with the typed text are listed while you type, with the affiliation, the number of works and the ORCID iD. Import the right one.
2. **Confirm author.** Check the name of the profile owner and the other spellings of it. They decide which citations are self-citations.
3. **Review papers.** Each paper is matched to OpenAlex or Crossref to get its author list. A tentative match is left out of the analysis until you click **Use** on the right paper.
4. **Coauthors and areas.** The coauthors, the research areas, the keyword map and the paper graph. This step needs no input.
5. **Impact factors.** Optional. Upload a journal list with impact factors, or leave it and the tool reads a journal metric from OpenAlex.
6. **Run analysis.** The tool reads the citing papers of every paper and classifies each citation.
7. **Results and export.** Read the results and download the reports.

Google does not let a website read a Scholar profile, so on the hosted page a pasted Scholar link usually ends in a robot check. The Scholar bookmark reads the profile in your own Scholar tab, where Google answers. When the tool runs on your computer, `serve.py` asks Google from your own address and the link is read too.

## Long records

A record with tens of thousands of citations is read in pages of 200 citing papers, so 50,000 citations need about 250 calls to OpenAlex.

- Without a key, OpenAlex allows 1,000 calls a day for a whole network. A [free OpenAlex key](https://openalex.org/settings/api-key) allows 10,000 a day. Paste the key in step 1.
- A run that reaches the daily limit keeps the papers it has finished. The next run reads only the others.
- The project is saved in the browser, and a saved analysis opens on its results after a reload.
- The result tables show 100 rows per page. The Excel file keeps all citations on one sheet above 20,000 rows, and the PDF lists the first 1,500 rows of each table.

## Why the count can differ from Google Scholar

| Cause | What the tool does |
| --- | --- |
| Google Scholar indexes more documents than any other source. In a comparison of six sources it found 88% of all citations, many of them in no other source [1]. A citing document with no record in OpenAlex has no author list to check. | The results page shows the Scholar total next to the number found. Ticking Semantic Scholar in step 6 adds citing papers that OpenAlex lacks. |
| OpenAlex can hold a preprint and its conference or journal version as two records, each with its own citing papers. | All records of a paper are read, and a citing paper found under two records is counted once. |
| A Scholar profile can list one paper in several entries: a second entry with a cut title, the preprint, a conference abstract. Scholar splits the citations of the paper over these entries. | Entries that resolve to the same OpenAlex record are one paper. Its citing papers are counted once, and step 3 marks the other entries as "Same paper as". The results page warns when a paper has far more citing papers than Scholar shows. |
| OpenAlex can also hold a citing paper twice, as a preprint and as the published paper. | Two citing records with the same title, close years and shared authors are counted as one citation, and the published version is reported. |
| A conference paper or preprint with no DOI may have no match in Crossref. | Papers are matched against the author's own works in OpenAlex first, which include conference papers and preprints. A paper that still has no match is listed in step 3 with **Find** and **Set DOI**. |

[1] A. Martín-Martín, M. Thelwall, E. Orduna-Malea and E. Delgado López-Cózar, Scientometrics 126, 871 (2021). https://doi.org/10.1007/s11192-020-03690-4

## Classification rules

- **Independent**: the cited paper and the citing paper both have a verified author list, and no author is on both.
- **Dependent**: at least one author is on both papers. Two entries are the same person when they share an OpenAlex author ID or an ORCID, when the normalized names match (accents, hyphenated and apostrophe surnames, suffixes, initials, a prefix such as "Md."), or when both are in an alias group. The matched names are shown on every row.
- **Unverified**: one of the two author lists is missing. These rows are left out of the independent and dependent counts. A citing paper with more than 100 authors is checked against its full author list.

Coauthors are found without any input. Author entries are joined into one person by the OpenAlex author ID, by the ORCID and by the name. This covers a person with two author records or two ORCIDs, a short form such as "E. H. Chowdhury", a prefix such as "Md." that some papers leave out, and a person who moved to a new institution. Two authors of the same paper are always kept as two people. A name that fits two different people is joined to the one it shares an institution or a coauthor with. A name form that still stays apart can be added by hand in step 4.

## Research profile

Step 4 is built from the author lists, topics, keywords and reference lists of the papers:

- research areas: the fields and topics that OpenAlex assigns to the papers, ranked by papers, citations, independent citations or citations per paper
- keyword map: the keywords of the papers, where a larger circle means more papers, a darker circle means more citations, and a line joins two keywords that are on the same papers
- paper graph: the most cited papers, linked in one of three ways: cited together by the same citing papers, one paper citing the other, or shared references. Clicking a paper lists its links.
- top coauthors: shared papers, years, affiliation on the most recent shared paper with the earlier ones below it, country, OpenAlex and ORCID links
- coauthor network: the coauthors with the most shared papers, with a line between two coauthors who wrote a paper of the profile together

Before the analysis the citations are the counts of the imported profile. After it they are the citing papers that the analysis found, with the independent ones. Each graph has a **Save image** button. In every graph no circle or name covers another: names are measured in the font they are drawn in and placed where they fit, and a keyword whose name finds no room is left off the map and stays in the list beside it.

![Keyword map and paper graph of the sample report](assets/research-map.webp)

*The keyword map and the paper graph of the sample report.*

## Exports

- **CSV and Excel**: the full citation table with source, source URL, retrieval time, shared authors, justification and journal metric. The Excel file adds sheets by classification, paper, year, venue, country and institution, and sheets for the coauthors, the research areas, the keywords and the paper links.
- **PDF report**: summary, breakdown by paper, the independent and dependent tables, and a methods note.
- **Evidence pack**: a highlight kit for the Google Scholar "Cited by" pages, a dated pie chart, and a ranked shortlist of independent citations.
- **Project file**: **Save project** and **Load project** carry the work between sessions and computers.

<details>
<summary><b>Repository layout</b></summary>

```
index.html            the page
404.html, sitemap.xml  page for unknown addresses, list of pages for search engines
css/styles.css        styles
js/core/              util.js (requests, budget, helpers), names.js (name matching)
js/sources/           scholar.js, openalex.js, crossref.js, semanticscholar.js
js/analysis/          resolver.js (paper matching), independence.js (classification),
                      profile.js (coauthors, areas, keywords, paper graph), impact.js, contexts.js
js/report/            exports.js (CSV, Excel, PDF), evidence.js (evidence pack)
js/app/               store.js (project state), ui.js (rendering), app.js (controller)
assets/               sample-project.json (the sample report), pictures
tests/run.mjs         unit tests, no dependencies
serve.py              local server with the Scholar proxy
start.command         macOS launcher for serve.py
```

</details>

<details>
<summary><b>Run locally</b></summary>

```bash
python3 serve.py          # then open http://localhost:8080/
```

On macOS, `./start.command` starts the server and opens the browser, and `./stop.command` stops it.

</details>

## Tests

```bash
node tests/run.mjs
```

The suite has 55 tests and needs only Node. It includes a record of 50,000 citations read with a key and without one, and project files that are damaged or come from another tool.

## License

MIT
