import axios from "axios";
import { readFile, writeFile, access } from "fs/promises";
import { createWriteStream } from "fs";
import path from "path";
import { fileURLToPath } from "url";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const TMDB_KEY = process.env.TMDB_API_KEY;
const GEMINI_API_KEY = process.env.GCP_API_KEY;
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const INPUT = path.join(__dirname, "movies.json");
const PREVIOUS = path.join(PROJECT_ROOT, "movies.enriched.json");
const OUTPUT = path.join(__dirname, "movies.enriched.json");

// TMDb accepts either the short v3 "API key" or the long v4 "read access token" (a JWT)
const tmdb = axios.create({
  baseURL: "https://api.themoviedb.org/3",
  timeout: 10000,
  ...(TMDB_KEY?.startsWith("eyJ")
    ? { headers: { Authorization: `Bearer ${TMDB_KEY}` } }
    : { params: { api_key: TMDB_KEY } }),
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// "Hélène  D'Arc" -> "helene d arc": accent/case/punctuation-insensitive compare
const norm = (s) =>
  (s || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// True if any TMDb director's surname appears in the director scraped from the cinema site
function directorMatches(scraped, tmdbDirectors) {
  const s = ` ${norm(scraped)} `;
  return tmdbDirectors.some((d) => {
    const surname = norm(d).split(" ").pop();
    return surname && s.includes(` ${surname} `);
  });
}

// Search queries to try, most specific first. The cinema writes È/Ì as E’/I’, so drop those apostrophes.
function searchQueries(title) {
  const clean = title.replace(/[’']/g, " ").replace(/\s+/g, " ").trim();
  const main = clean.split(/\s+[-–—:]\s+/)[0];
  return [...new Set([clean, main])];
}

// ---------------------------------------------------------------------------
// Gemini: translation (only when TMDb has no Italian plot) and one-line plot for Telegram
// ---------------------------------------------------------------------------
const translateToItalian = (text) =>
  text && askGemini(`Traduci in italiano naturale (adatto a un pubblico italiano che legge la programmazione di un cinema). Restituisci SOLO la traduzione, senza prefissi o spiegazioni:\n\n${text}`);

const shortPlot = (text) =>
  text && askGemini(`Riassumi questa trama in UNA sola frase di massimo 15 parole, senza spoiler e senza nomi di attori. Restituisci SOLO la frase:\n\n${text}`);

async function askGemini(prompt) {
  if (!GEMINI_API_KEY) return null;
  try {
    const { data } = await axios.post(
      `${GEMINI_BASE}?key=${GEMINI_API_KEY}`,
      {
        contents: [{
          role: "user",
          parts: [{
            text: prompt,
          }],
        }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 2000 },
      },
      { timeout: 15000 },
    );
    return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
  } catch (err) {
    console.warn(`  ⚠ Gemini request failed: ${err.message}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Italian Wikipedia link via Wikidata (exact link for the matched film, no guessing)
// ---------------------------------------------------------------------------
async function wikipediaFromWikidata(wikidataId) {
  if (!wikidataId) return null;
  try {
    const { data } = await axios.get("https://www.wikidata.org/w/api.php", {
      params: { action: "wbgetentities", ids: wikidataId, props: "sitelinks/urls", sitefilter: "itwiki", format: "json" },
      headers: { "User-Agent": "CinemabristolEnricher/2.0" },
      timeout: 10000,
    });
    const link = data?.entities?.[wikidataId]?.sitelinks?.itwiki;
    return link ? { title: link.title, url: link.url } : null;
  } catch (err) {
    console.warn(`  ⚠ Wikidata lookup failed: ${err.message}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// TMDb: search by title, accept the first candidate whose director matches
// ---------------------------------------------------------------------------
async function findOnTmdb(movie) {
  const seen = new Set();
  for (const query of searchQueries(movie.title)) {
    const { data } = await tmdb.get("/search/movie", { params: { query, language: "it-IT", region: "IT" } });

    for (const candidate of data.results.slice(0, 5)) {
      if (seen.has(candidate.id)) continue;
      seen.add(candidate.id);

      const { data: full } = await tmdb.get(`/movie/${candidate.id}`, {
        params: { language: "it-IT", append_to_response: "credits,external_ids" },
      });
      const directors = full.credits.crew.filter((c) => c.job === "Director").map((c) => c.name);

      if (directorMatches(movie.director, directors)) return full;
      console.log(`    └ skip "${full.title}" (${full.release_date?.slice(0, 4)}), directors: ${directors.join(", ") || "?"}`);
    }
  }
  return null;
}

async function enrichFromTmdb(movie) {
  const full = await findOnTmdb(movie);
  if (!full) {
    console.log(`    └ ⚠ no TMDb match with director "${movie.director}"`);
    return { titleIt: null, description: null, originalTitle: null, year: null, runtime: null, genres: [], tmdb: null, wikipedia: null };
  }
  console.log(`    └ ✓ TMDb ${full.id}: "${full.title}" (${full.release_date?.slice(0, 4)})`);

  let description = full.overview || null;
  if (!description) {
    const { data: en } = await tmdb.get(`/movie/${full.id}`, { params: { language: "en-US" } });
    description = (await translateToItalian(en.overview)) || en.overview || null;
  }

  return {
    titleIt: full.title || null,
    description,
    originalTitle: full.original_title || null,
    year: full.release_date ? Number(full.release_date.slice(0, 4)) : null,
    runtime: full.runtime || null, // minutes
    genres: full.genres.map((g) => g.name),
    tmdb: {
      id: full.id,
      imdbID: full.external_ids?.imdb_id || null,
      // Few votes = meaningless rating (common for films just released)
      rating: full.vote_count >= 20 ? Math.round(full.vote_average * 10) / 10 : null,
    },
    wikipedia: await wikipediaFromWikidata(full.external_ids?.wikidata_id),
  };
}

// ---------------------------------------------------------------------------
// Poster: download once, keep the cinema's original filename
// ---------------------------------------------------------------------------
async function downloadPoster(posterUrl) {
  if (!posterUrl) return posterUrl;
  const name = path.basename(new URL(posterUrl).pathname);
  const localPath = path.join(PROJECT_ROOT, name);

  if (await access(localPath).then(() => true, () => false)) return name;

  try {
    console.log(`  📥 Downloading poster: ${name}`);
    const response = await axios({ method: "GET", url: posterUrl, responseType: "stream", timeout: 15000 });
    await new Promise((resolve, reject) => {
      const writer = createWriteStream(localPath);
      response.data.pipe(writer);
      writer.on("finish", resolve);
      writer.on("error", reject);
    });
    return name;
  } catch (err) {
    console.warn(`  ⚠ Failed to download poster ${name}: ${err.message}`);
    return posterUrl;
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  if (!TMDB_KEY) throw new Error("TMDB_API_KEY is not set");

  const movies = JSON.parse(await readFile(INPUT, "utf-8"));

  // Info from last week's run, so films still showing don't get looked up again
  const previous = await readFile(PREVIOUS, "utf-8").then(JSON.parse, () => []);
  const previousById = new Map((Array.isArray(previous) ? previous : []).map((m) => [m.id, m]));

  console.log(`🎬 Enriching ${movies.length} movies...\n`);

  const enriched = [];
  for (const movie of movies) {
    console.log(`  ${movie.title}`);
    const old = previousById.get(movie.id);

    let info;
    // titleIt check: entries saved before runtime/genres existed get looked up once more
    if (old?.tmdb && old.title === movie.title && old.titleIt) {
      console.log("    └ reusing last week's info");
      const { titleIt, description, shortPlot, originalTitle, year, runtime, genres, tmdb, wikipedia } = old;
      info = { titleIt, description, shortPlot, originalTitle, year, runtime, genres, tmdb, wikipedia };
    } else {
      info = await enrichFromTmdb(movie).catch((err) => {
        console.warn(`    └ ⚠ TMDb lookup failed: ${err.message}`);
        return { titleIt: null, description: null, originalTitle: null, year: null, runtime: null, genres: [], tmdb: null, wikipedia: null };
      });
    }

    // One-line plot for the Telegram post; made once per film, then reused
    if (info.description && !info.shortPlot) {
      info.shortPlot = await shortPlot(info.description);
      if (info.shortPlot) console.log(`    └ short plot: ${info.shortPlot}`);
    }

    enriched.push({
      id: movie.id,
      url: movie.url,
      title: movie.title,
      director: movie.director,
      schedule: movie.schedule, // always fresh: times change every week
      dates: movie.dates,
      poster: await downloadPoster(movie.poster),
      ...info,
    });
  }

  await writeFile(OUTPUT, JSON.stringify(enriched, null, 2), "utf-8");
  console.log(`\n✅ Wrote ${enriched.length} movies to movies.enriched.json`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
