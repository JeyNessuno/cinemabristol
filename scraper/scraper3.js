import axios from "axios";
import * as cheerio from "cheerio";

const BASE_URL = "http://www.cinemabristol.it/inproiezione.htm";

/**
 * STEP 1: scrape index page (poster + movie links)
 */
async function scrapeIndex() {
  try {
    const { data } = await axios.get(BASE_URL, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
      timeout: 10000,
    });

    const $ = cheerio.load(data);

    const movies = [];

    const blocked = [
      "contatti",
      "prezzi",
      "rassegna",
      "prossimamente",
      "webtic",
      "inproiezione",
      "home",
    ];

    $("a").each((_, el) => {
      const href = $(el).attr("href");
      const img = $(el).find("img").attr("src");

      if (!href || !img) return;

      const fullUrl = new URL(href, BASE_URL).href;

      if (blocked.some((b) => fullUrl.toLowerCase().includes(b))) return;
      if (!fullUrl.includes("cinemabristol.it")) return;
      if (!fullUrl.match(/\.htm(l)?$/)) return;

      movies.push({
        url: fullUrl, // ✅ keep page URL explicitly
        poster: new URL(img, BASE_URL).href,
      });
    });

    // Fallback for weeks when the cinema forgets to link the posters: each image's o:title is
    // the film page's name (o:title="dune" -> dune.htm). Pages that aren't films get dropped
    // later by parseMoviePage. The widest image per title is the poster-with-schedule one.
    if (movies.length === 0) {
      const best = new Map();
      for (const [, title, img] of data.matchAll(/o:title="([^"]+)"[\s\S]*?<img([^>]*)>/g)) {
        const src = img.match(/src="([^"]+)"/)?.[1];
        const width = Number(img.match(/width=(\d+)/)?.[1] || 0);
        if (!src || !/^[\w-]+$/.test(title) || blocked.includes(title.toLowerCase())) continue;
        if ((best.get(title)?.width ?? -1) < width) best.set(title, { src, width });
      }
      for (const [title, { src }] of best) {
        movies.push({ url: new URL(`${title}.htm`, BASE_URL).href, poster: new URL(src, BASE_URL).href });
      }
      if (movies.length) console.error(`No linked posters on the index page, guessed ${movies.length} pages from image titles`);
    }

    return movies;
  } catch (error) {
    console.error("Error scraping index:", error.message);
    return [];
  }
}

/**
 * Helper: Extract movie id from URL
 */
function extractId(url) {
  return url
    .split("/")
    .pop()
    .replace(".htm", "")
    .replace(".html", "")
    .trim();
}

/**
 * Helper: Check if text is an address
 */
const isAddress = (t) =>
  /\b(via|viale|corso|piazza|strada|fraz\.|loc\.)\b/i.test(t) ||
  (/\d{1,5}/.test(t) && /,\s*[A-Z]{2}\b/.test(t));

/**
 * Helper: Parse movie line
 */
const parseMovieLine = (t) => {
  if (!t || isAddress(t)) return null;
  if (!t.includes(" di ")) return null;

  const [title, director] = t.split(" di ");

  if (!title || !director) return null;
  if (title !== title.toUpperCase()) return null;
  if (title.length > 60 || director.length > 60) return null;

  return {
    title: title.trim(),
    director: director.trim(),
  };
};

/**
 * Schedule parsing (unchanged logic)
 */
// The cinema usually writes times as "21,00" but sometimes "18.40".
// Match both and normalise to the comma form the site displays.
// (Replacing " e " with "," first turned "18.40 e 21,00" into "40,21".)
const extractTimes = (text) =>
  (text.match(/\d{1,2}[.,]\d{2}/g) || [])
    .map((t) => t.replace(".", ","))
    .filter((t) => {
      const [h, m] = t.split(",").map(Number);
      return h <= 23 && m <= 59;
    });

// Also fills `dates` with the day-of-month printed next to each day (e.g. { "Gio. 3": 3 }).
// Schedule/dates are keyed by weekday AND date ("Mar. 29"), not weekday alone: holiday
// programmes can run 8 days with the same weekday twice (Tue 29 Dec and Tue 5 Jan), and
// weekday-only keys merged the two Tuesdays' times into one wrong day.
function parseScheduleFromVML($, dates = {}) {
  const schedule = {};
  const rowsByTop = new Map();

  $("span[style*=\"position:absolute\"]").each((_, el) => {
    const $span = $(el);
    const style = $span.attr("style") || "";

    const topMatch = style.match(/top:\s*(\d+)px/);
    if (!topMatch) return;

    const top = parseInt(topMatch[1]);

    const $cell = $span.find('td[style*="border:.9997pt solid black"]');
    if ($cell.length === 0) return;

    const text = $cell.text().trim();
    if (!text) return;

    const widthMatch = $cell.attr("width")?.match(/(\d+)/);
    const width = widthMatch ? parseInt(widthMatch[1]) : 0;

    if (!rowsByTop.has(top)) rowsByTop.set(top, []);

    rowsByTop.get(top).push({ text, width });
  });

  const sortedTops = [...rowsByTop.keys()].sort((a, b) => a - b);

  for (const top of sortedTops) {
    const cells = rowsByTop.get(top);

    const dayCell = cells.find((c) =>
      /^(Gio\.|Ven\.|Sab\.|Dom|Lun\.|Mar\.|Mer\.)$/.test(c.text)
    );

    if (!dayCell) continue;

    const day = dayCell.text.trim();
    const dateCell = cells.find((c) => /^\d{1,2}$/.test(c.text));
    const date = dateCell ? parseInt(dateCell.text, 10) : null;
    const key = date ? `${day} ${date}` : day;
    if (!schedule[key]) schedule[key] = [];
    if (date) dates[key] = date;

    const timesCell = cells.find(
      (c) => c.width === 645 || /\d{1,2}[.,]\d{2}/.test(c.text)
    );

    if (timesCell) {
      const text = timesCell.text.trim();

      if (text.toLowerCase().includes("riposo")) {
        schedule[key] = ["closed"];
        continue;
      }

      const times = extractTimes(text);

      schedule[key].push(...times);
    }
  }

  for (const day of Object.keys(schedule)) {
    if (schedule[day].includes("closed")) {
      schedule[day] = ["closed"];
    } else {
      schedule[day] = [...new Set(schedule[day])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }
  }

  return schedule;
}

// Fallback when there is no VML table: paragraphs carry no dates, so keys stay
// weekday-only here and an 8-day programme would still merge its repeated weekday.
function parseScheduleFromParagraphs($) {
  const days = ["Mer.", "Gio.", "Ven.", "Sab.", "Dom", "Lun.", "Mar."];
  const schedule = {};
  let currentDay = null;

  const pTags = $("p")
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);

  for (const text of pTags) {
    const matchedDay = days.find((d) => text.includes(d));
    if (matchedDay) {
      currentDay = matchedDay;
      if (!schedule[currentDay]) schedule[currentDay] = [];
      continue;
    }

    if (!currentDay) continue;

    schedule[currentDay].push(...extractTimes(text));

    if (text.toLowerCase().includes("riposo")) {
      schedule[currentDay] = ["closed"];
      currentDay = null;
    }
  }

  for (const day of Object.keys(schedule)) {
    if (schedule[day].includes("closed")) {
      schedule[day] = ["closed"];
    } else {
      schedule[day] = [...new Set(schedule[day])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }
  }

  return schedule;
}

/**
 * STEP 2: scrape movie page
 */
async function parseMoviePage(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  // The cinema site is windows-1252; res.text() would decode as UTF-8 and mangle è, à, ’
  const html = new TextDecoder("windows-1252").decode(await res.arrayBuffer());
  const $ = cheerio.load(html);

  const dates = {};
  let schedule = parseScheduleFromVML($, dates);
  if (Object.keys(schedule).length === 0) {
    schedule = parseScheduleFromParagraphs($);
  }

  const pTags = $("p")
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);

  const parsed = pTags.map(parseMovieLine).find(Boolean);

  if (!parsed) return null;

  return {
    id: extractId(url),
    url, // ✅ preserved
    title: parsed.title,
    director: parsed.director,
    schedule,
    dates,
  };
}

/**
 * STEP 3: merge everything
 */
async function run() {
  const indexItems = await scrapeIndex();

  const movies = [];

  for (const item of indexItems) {
    const movieData = await parseMoviePage(item.url).catch((err) => {
      console.error(`Error scraping ${item.url}:`, err.message);
      return null;
    });

    if (!movieData) continue;

    movies.push({
      ...movieData,
      poster: item.poster,
    });
  }

  console.log(JSON.stringify(movies, null, 2));
}

run();