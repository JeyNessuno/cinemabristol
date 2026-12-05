# Cinema Bristol: project overview

A cleaner remake of the Cinema Bristol website (Savignano sul Panaro, MO). The real site is
http://www.cinemabristol.it. This one is a static site on GitHub Pages:
https://jeynessuno.github.io/cinemabristol/

Every week a GitHub Action scrapes the real site, adds film info from TMDb, and commits the
result. The site is plain HTML/CSS/JS with no build step: the browser loads `movies.enriched.json`
and renders it.

## How the data flows

```
cinemabristol.it ──scraper3.js──▶ scraper/movies.json ──enrich.js──▶ movies.enriched.json ──▶ index.html
                                   (title, director,        (+ TMDb info, local          (rendered in
                                    times, dates, poster)    local poster)                 the browser)
```

1. **`scraper/scraper3.js`** reads `inproiezione.htm` (the list of films showing) and then each
   film's page. It prints JSON to stdout.
2. **`scraper/enrich.js`** reads `scraper/movies.json` and last week's `movies.enriched.json`.
   It looks up new films on TMDb, downloads posters, and writes `scraper/movies.enriched.json`.
3. The workflow / local script moves that file to the repo root, where the site reads it.

## Files

| Path | What it is |
|---|---|
| `index.html` | Weekly schedule page. All rendering JS is inline at the bottom. |
| `prezzi.html`, `contatti.html` | Static pages (prices, contacts). Same header/footer as index, copied by hand. |
| `styles.css` | The only stylesheet, shared by all pages. |
| `movies.enriched.json` | The data the site shows. Written by the pipeline: edit by hand only to fix a bad match (see below). |
| `scraper/scraper3.js` | Scraper for cinemabristol.it. |
| `scraper/enrich.js` | TMDb lookup, Wikipedia link, poster download. |
| `scraper/movies.json` | Raw scraper output (committed, handy for debugging). |
| `image*.png` | Posters downloaded from the cinema site, under the cinema's own file name. |
| `logo.jpg`, favicons, `site.webmanifest` | Branding. `logo.jpg` is also the link-preview image (`og:image`). |
| `.github/workflows/update-movies.yml` | The weekly job. |
| `run_local_update.sh` | Runs the same pipeline locally (loads `.env`). |

## The weekly job

`.github/workflows/update-movies.yml` runs **every Thursday at 04:00 UTC** (Italian films come out
on Thursday) and can also be started by hand:

```bash
gh workflow run update-movies.yml
```

The steps are: npm install → scrape → enrich → move the output to the root → delete old posters →
commit "update movies data" and push (only if something changed).

**Poster cleanup:** deletes `image*.png` / `image*.jpg` that are not used in `movies.enriched.json`
and were last committed more than 60 days ago. It needs `fetch-depth: 0` (full git history) to
know those dates.

### Secrets / environment variables

| Name | Used for | Where |
|---|---|---|
| `TMDB_API_KEY` | TMDb lookups. **Required**: enrich.js stops if it is missing. Either the v3 "API key" or the v4 "read access token" works. | GitHub secret + `.env` |
| `GCP_API_KEY` | Gemini translation, used only when TMDb has no Italian plot. Optional. | GitHub secret + `.env` |

`.env` is gitignored. Set a GitHub secret with `gh secret set NAME` (it prompts for the value).

### Running locally

```bash
./run_local_update.sh
```

To look at the site, serve the folder (opening `index.html` directly can't load the JSON):

```bash
python3 -m http.server 8123
```

Then open http://localhost:8123.

## Scraper details and quirks (`scraper3.js`)

- **Encoding:** the cinema site is **windows-1252**, not UTF-8. Pages are decoded with
  `TextDecoder("windows-1252")`. Without that, è/à/’ turn into `�`.
- **The cinema writes accented capitals with an apostrophe:** `E’ ANDATA COSI’` means "È andata
  così". The site shows TMDb's Italian title instead, when there is a match.
- **Finding films:** every `<a>` with an `<img>` on `inproiezione.htm`, except links to
  contatti/prezzi/rassegna/prossimamente/webtic.
- **Title + director:** the first `<p>` matching `TITLE IN CAPS di Director`.
- **Schedule:** the film pages are old FrontPage/VML exports. The schedule table is built from
  absolutely positioned `<span>`s grouped by their `top:` pixel value. Each row has a day cell
  (`Gio.` … `Mer.`), a date cell (`03`, the day of the month) and a times cell (`16,15 e 21,15`).
  If that fails, it falls back to reading `<p>` tags in order.
- **Times** keep the cinema's format (`21,15`) on purpose.
- **"Riposo settimanale"** becomes `["closed"]` in the data. The site shows it as an empty day,
  like "Non disponibile".
- **Dates** are stored as the day of the month only (`"dates": {"Gio.": 3, …}`). The browser
  turns each into the real date closest to today.
- If a single film page fails, that film is skipped. If the index page fails, the output is `[]`
  and the site shows "Il sito non funziona, chiedi a Jey di mettere a posto".

## Enrichment details (`enrich.js`)

- **Reuse:** films already in last week's `movies.enriched.json` (same `id` and same title, with
  a TMDb match) reuse their saved info, so there is no lookup. Schedule and dates are **always** taken fresh
  from the scrape. Films without a match are retried every week.
- **Matching:** TMDb search in Italian (`language=it-IT`, `region=IT`), first with the full
  title, then with the part before ` - `. The top 5 results are checked, and **the first whose
  director's surname appears in the cinema's director string wins**. With no director match the
  film is left without info, which beats showing the wrong film.
- **Saved fields:** `titleIt`, `description` (Italian plot; if missing, the English plot is
  translated with Gemini), `originalTitle`, `year`, `runtime` (minutes), `genres`,
  `tmdb: { id, imdbID, rating }`. The rating is `null` with fewer than 20 votes.
- **Wikipedia:** taken from TMDb's Wikidata ID → Italian Wikipedia sitelink. It's exact, not a
  search.
- **Posters:** downloaded once from the cinema and saved as-is in the repo root (`imageNNNN.png`).
  Skipped if the file already exists. They stay PNG on purpose: the schedule table inside them
  has a transparent background, and converting to JPG would need a solid colour behind it. That
  table is a handy way to check the scraped times by eye (dark on dark: long-press the image).

### Fixing a wrong or missing match by hand

Edit that film's entry in `movies.enriched.json` (e.g. set `titleIt`, `description`,
`tmdb.id`) and commit. Because of the reuse rule, the fix stays until the film leaves the
schedule. A `tmdb` object and a `titleIt` must be present, or the film is looked up again.

## Front end (`index.html`)

- Loads `movies.enriched.json` and renders one `<article class="card">` per film. Also accepts
  `{ movies, rassegnaImage }` instead of a bare array; `rassegnaImage` shows an extra "Rassegna"
  poster at the bottom (nothing produces it yet).
- All data is escaped with `esc()` before it goes into HTML.
- Schedule: always 7 boxes (Gio. → Mer.) so the week layout is recognisable. Past days are
  greyed out (`.day.past`) and today is highlighted (`.day.today`).
- TMDb badge colour: green ≥ 7, orange ≥ 5.5, red below.
- The plot is cut to 3 lines; "Mostra di più" appears only when the text is actually cut.
- The footer has the TMDb credit, **required by TMDb's API terms**. Keep it.
- The header is sticky and hides when you scroll down.

## Known limits / ideas not done

- If the cinema changes its page layout, films may scrape with empty schedules and nothing
  flags it. The site only shows the error message when no films are found at all.
- Header/footer markup is duplicated in the three HTML files: change all three.
- Posters deleted by the cleanup still live in git history (the repo grows by ~470 KB per poster,
  roughly 50–100 MB a year).
