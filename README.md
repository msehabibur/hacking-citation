# Independent Citation Report

**▶ 30-second demo:** https://open-sci-tools.github.io/hacking-citation/assets/demo.mp4

A **100% client-side** web app that builds an audited *independent-citation* report
from a Google Scholar profile. Useful for CVs, tenure/promotion dossiers, grant
applications, awards, or any case where you need to distinguish **independent**
citations from self/collaborator citations. It runs entirely in the visitor's
browser and can be hosted for free on **GitHub Pages**. No server, no database,
no data leaves the machine.

> **Independent citation** = a citing paper that shares **zero** authors with the
> specific paper it cites. One shared author ⇒ *dependent*. If the citing paper's
> full author list cannot be verified ⇒ *unverified* (never counted as independent).

---

## The visitor only pastes a Google Scholar link

Step 1 is a single field: paste the profile URL (e.g.
`https://scholar.google.com/citations?user=vkAPzB0AAAAJ&hl=en`) and click
**Fetch publications**. The app paginates the whole profile, then verifies every
author list from OpenAlex/Crossref. No uploads.

### ⚠️ Reliable Scholar fetching (read this before deploying)

Google Scholar has **no API**, blocks cross-origin browser requests (no CORS), and
CAPTCHAs automated traffic. A purely static page can only reach it through a proxy:

- **Out of the box** the app tries public CORS proxies (allorigins, corsproxy.io, …).
  These work *sometimes* — fine for a quick look, **not dependable for a formal report**.
- **For reliability, deploy your own free proxy** (a Cloudflare Worker) and paste its
  URL into *Step 1 → “Scholar didn't load? → Personal proxy URL”*. It's stored only in
  the visitor's browser. One-time setup:

  1. Create a free Cloudflare account → **Workers & Pages → Create Worker**.
  2. Replace the code with:

     ```js
     export default {
       async fetch(request) {
         const target = new URL(request.url).searchParams.get('url');
         const cors = { 'Access-Control-Allow-Origin': '*' };
         if (!target) return new Response('missing url', { status: 400, headers: cors });
         const r = await fetch(target, { headers: { 'User-Agent': 'Mozilla/5.0' } });
         const body = await r.text();
         return new Response(body, { headers: { ...cors, 'Content-Type': 'text/html' } });
       }
     };
     ```

  3. **Deploy**, copy the `https://<name>.<you>.workers.dev` URL, and paste it into the
     app's Personal proxy field.

  > Even a proxy can be CAPTCHA'd if it hammers Scholar; keep usage light. If a fetch
  > fails, the app offers an offline fallback (upload a saved copy of the profile page).

Scholar is used **only** for the initial publication list. Every author list used for
classification is re-derived from **OpenAlex / Crossref**, never from Scholar snippets.

---

## How it works (pipeline)

1. **Import** your publications by pasting your Scholar profile URL (offline HTML
   upload is available as a fallback).
2. **Confirm** your identity and name variants (e.g. *A Jain* = *Anubhav Jain*).
3. **Review papers** — each is resolved against **OpenAlex** (primary) / **Crossref**
   (fallback) to obtain a *verified full author list*, DOI, venue and ISSN.
   Untick papers that aren't yours, fix ambiguous matches, add missing papers by
   DOI/title, or edit author lists.
4. **Coauthors & aliases** — merge different spellings of the same person. Aliases
   make the independence test stricter/more accurate.
5. **Impact factors (optional)** — upload an official **JCR** export or any table
   with journal name / ISSN / metric. Unmatched journals are reported as *Unknown*;
   **nothing is ever guessed.**
6. **Run analysis** — for every confirmed paper the app pulls **all** citing works
   from OpenAlex (optionally augmented by Semantic Scholar), fetches each citing
   paper's full author list, and classifies each citation.
7. **Results & export** — dashboard, filterable tables, and downloads:
   **CSV**, multi-sheet **Excel**, and a presentation-ready **PDF** report.

### Classification rules (accuracy-first)
- **Unverified** — citing author list could not be retrieved. Marked
  *“UNVERIFIED — do not use.”* Excluded from independent/dependent counts.
- **Dependent** — ≥ 1 shared author after normalization + your confirmed aliases.
  Shared names are shown.
- **Independent** — verified author list **and** zero overlap.

The name matcher is deliberately **conservative**: surnames must match and every
shared-position initial must agree; when identity is uncertain it favors
*dependent*, so independent counts are never inflated.

---

## Report outputs

- **Dashboard**: totals, independent ratio, IF-bucket breakdowns, by-year, by-venue,
  by-country, highly-cited, review-vs-research.
- **Full citation table** with all required columns (cited paper, both author lists,
  venue, DOI, source DB, source URL, classification, shared authors, justification,
  impact factor + source, category, retrieval date).
- **CSV** — the full table.
- **Excel** — sheets: Summary · All citations · Independent · Dependent · Unverified ·
  Paper breakdown · Impact-factor breakdown · Author aliases · Manual corrections log ·
  Data sources · Independent-by-year · By venue · By country · By institution.
- **PDF** — summary, paper-by-paper table, independent list, dependent list with
  shared authors, and a methodology & audit statement.

Every citation row carries its **source database, source URL, retrieval timestamp,
classification, shared authors, and a plain-language justification** — a transparent
audit trail.

---

## Run locally (recommended)

No build step. Use the included launcher — it frees the port, opens your browser,
and runs `serve.py`, which adds a **built-in Scholar proxy** so pasting a profile
URL works reliably (it fetches from *your own* IP, which Google trusts):

```bash
cd hacking-citation
./start.command          # or double-click start.command in Finder
# browser opens at http://localhost:8080/  ·  press Ctrl+C to stop
```

To force-stop a leftover server: `./stop.command` (or double-click it).

Plain `python3 -m http.server` also serves the app, but then Scholar fetching falls
back to unreliable public proxies. Prefer `serve.py` locally.

> **Why the local server is best:** a static page can't fetch Google Scholar
> (no CORS, bot-blocking). `serve.py` fetches it server-side from your residential
> IP, so there are no CAPTCHAs, rate limits, or third-party services involved.

**Set a contact email** (top-right field). OpenAlex/Crossref use it for their polite
API pool — no key required.

---

## Deploy to GitHub Pages

1. Push these files to the repository **root** (the included `.nojekyll` file
   disables Jekyll processing).
2. In **Settings → Pages**, set **Source = Deploy from a branch**, branch `main`,
   folder `/ (root)`.
3. The app will be live at
   **`https://open-sci-tools.github.io/hacking-citation/`**.

```bash
cd hacking-citation
git init && git add -A && git commit -m "Independent citation report tool"
git branch -M main
git remote add origin https://github.com/open-sci-tools/hacking-citation.git
git push -u origin main
```

The Excel/PDF libraries (SheetJS, jsPDF) load from a CDN, so visitors need internet
(also required for the OpenAlex/Crossref API calls).

---

## Saving & resuming work

- **Save project** downloads a `.json` snapshot (papers, aliases, analysis, log).
- **Load project** restores it. Re-upload journal metrics after loading (the metrics
  table is not embedded in the project file).
- The app also autosaves to `localStorage` best-effort.

---

## Data sources

| Source | Role |
| --- | --- |
| Google Scholar (your uploaded HTML) | Initial publication list only |
| **OpenAlex** | Primary: verified author lists + citing works |
| Crossref | Secondary: author-list verification by DOI/title |
| Semantic Scholar | Optional: extra citing works |
| Your JCR / metrics upload | Journal Impact Factors (never guessed) |

## Project structure

```
index.html            wizard UI shell
css/styles.css         styling
js/util.js             HTTP, concurrency, similarity, DOI/ISSN helpers
js/names.js            name normalization + conservative matcher + aliases
js/openalex.js         OpenAlex client (primary)
js/crossref.js         Crossref client (fallback)
js/semanticscholar.js  Semantic Scholar client (optional secondary)
js/scholar.js          saved-profile HTML parser + experimental proxy fetch
js/resolver.js         paper → canonical work + verified author list
js/independence.js     core classification + all report aggregates
js/impact.js           JCR/metrics upload parsing + ISSN/name matching
js/exports.js          CSV / Excel / PDF generation
js/store.js            in-memory state + localStorage + project save/load
js/ui.js               rendering helpers (tables, dashboard, wizard)
js/app.js              controller / event wiring
```

## Disclaimer

This tool assists in preparing a citation-analysis exhibit. It is **not legal
advice**. Always have counsel review the methodology and results, and spot-check a
sample of classifications against the primary sources (the audit trail gives you the
source URL for each one).
