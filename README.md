# Independent Citation Report

Live app: https://msehabibur.github.io/hacking-citation/

Browser tool for auditing independent citations from a Google Scholar profile. Author lists and citing works come from OpenAlex and Crossref, with optional Semantic Scholar citation sentences. All processing runs locally in the browser.

![Independent Citation Report walkthrough](assets/demo.webp)

## How to use

1. Open the live app above, or start locally with `./start.command` (macOS) or `python3 serve.py` and open `http://localhost:8080/`.
2. Open your Google Scholar profile, click **Show more** until all papers load, press Cmd/Ctrl+A then Cmd/Ctrl+C, and paste into the Step 1 box.
3. Confirm your name variants in Step 2 and check the resolved papers in Step 3. Use **Set DOI** or **Edit authors** on any paper that needs correction.
4. Merge coauthor spelling variants into alias groups in Step 4.
5. Keep the automatic OpenAlex 2-year mean citedness proxy in Step 5, or upload a JCR CSV/XLSX table.
6. Click **Run analysis** in Step 6, then inspect the dashboard and export reports in Step 7.

## Classification rules

- **Independent**: both the cited paper and the citing paper have verified author lists with zero shared authors.
- **Dependent**: one or more authors match by normalized name (accents, hyphenated or apostrophe surnames, suffixes, and Scholar initials), shared ORCID, or a user alias group. Matched names appear on every row.
- **Unverified**: either author list is missing from the metadata source. Unverified rows are excluded from independent and dependent counts.

## Exports

- **CSV and Excel**: full citation table with source database, source URL, retrieval timestamp, shared authors, justification, and journal metric source. Excel adds sheets by classification, paper, impact bucket, year, venue, country, institution, aliases, and manual edits.
- **PDF report**: summary table, paper breakdown, independent and dependent tables, and methodology note.
- **Evidence pack**: a Google Scholar highlight kit (per-paper checklist and bookmarklet that highlights verified independent titles on live Scholar pages for PDF printing), a dated pie chart PNG, and a ranked shortlist of independent citations.
- **Project JSON**: save and reload work across sessions with **Save project** and **Load project**.

## Tests

```bash
node tests/run.mjs
```

## License

MIT
