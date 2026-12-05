// Posts the week's schedule to a Telegram channel, once per new week.
// Usage: node scraper/notify.js            (send if this week wasn't posted yet)
//        node scraper/notify.js --dry-run  (print the message, send nothing)
import axios from "axios";
import { readFile, writeFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const DRY_RUN = process.argv.includes("--dry-run");
const SITE_URL = "https://jeynessuno.github.io/cinemabristol/";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(__dirname, "..", "movies.enriched.json");
const STATE = path.join(__dirname, "telegram-last-week.txt"); // first date of the last week posted

const DAYS = ["Gio.", "Ven.", "Sab.", "Dom", "Lun.", "Mar.", "Mer."];
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

// The cinema prints only the day of the month: pick the real date closest to now
function resolveDate(dayOfMonth, now = new Date()) {
  return [-1, 0, 1]
    .map((m) => new Date(now.getFullYear(), now.getMonth() + m, dayOfMonth))
    .filter((d) => d.getDate() === dayOfMonth)
    .sort((a, b) => Math.abs(a - now) - Math.abs(b - now))[0];
}

const fmt = (d, month) => d.toLocaleDateString("it-IT", month ? { day: "numeric", month: "long" } : { day: "numeric" });
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const DAY_NAMES = ["giovedì", "venerdì", "sabato", "domenica", "lunedì", "martedì", "mercoledì"];

// [1,2,3,4,6] -> "da venerdì a lunedì e martedì"; runs of 3+ consecutive days become "da X a Y"
function describeDays(indexes) {
  if (indexes.length === 7) return "tutti i giorni";
  const parts = [];
  for (let i = 0; i < indexes.length; ) {
    let j = i;
    while (indexes[j + 1] === indexes[j] + 1) j++;
    if (j - i >= 2) parts.push(`da ${DAY_NAMES[indexes[i]]} a ${DAY_NAMES[indexes[j]]}`);
    else for (let k = i; k <= j; k++) parts.push(DAY_NAMES[indexes[k]]);
    i = j + 1;
  }
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} e ${parts.at(-1)}` : parts[0];
}

// Cut at the last whole word within `max` characters and add "..."
function truncate(text, max) {
  if (!text || text.length <= max) return text || "";
  return text.slice(0, max).replace(/[\s,;:.]+\S*$/, "") + "...";
}

function buildMessage(movies, first, last) {
  const range = first.getMonth() === last.getMonth() ? `dal ${fmt(first)} al ${fmt(last, true)}` : `dal ${fmt(first, true)} al ${fmt(last, true)}`;

  const films = movies.map((m) => {
    const runtime = m.runtime ? `${Math.floor(m.runtime / 60)}h ${String(m.runtime % 60).padStart(2, "0")}` : null;
    const rating = m.tmdb?.rating ? `★ ${m.tmdb.rating}` : null;
    const details = [m.director ? `di ${m.director}` : null, runtime, m.genres?.[0], rating].filter(Boolean).join(" · ");
    const plot = m.shortPlot || truncate(m.description, 140); // no Gemini summary: start of the long plot
    const days = DAYS.map((day, i) => ((m.schedule?.[day] || []).some((t) => t !== "closed") ? i : -1)).filter((i) => i >= 0);

    return [
      // Title links to the film's card on the site (index.html gives each card id = film id)
      `<b><a href="${SITE_URL}#${encodeURIComponent(m.id)}">${esc(m.titleIt || m.title)}</a></b>`,
      details ? esc(details) : null,
      plot ? esc(plot) : null,
      days.length ? `Al cinema ${describeDays(days)}` : null,
    ].filter(Boolean).join("\n");
  });

  return [
    `<b>Programmazione ${range}</b>`,
    ...films,
    `Orari, trame complete, locandine e recensioni:\n${SITE_URL}`,
  ].join("\n\n\n");
}

async function main() {
  const data = JSON.parse(await readFile(DATA, "utf-8"));
  const movies = Array.isArray(data) ? data : data.movies || [];
  if (!movies.length) return console.log("No films, nothing to post.");

  const dates = Object.fromEntries(movies.flatMap((m) => Object.entries(m.dates || {})));
  const known = DAYS.filter((d) => dates[d]);
  if (!known.length) return console.log("No dates found, can't tell which week this is.");
  const first = resolveDate(dates[known[0]]);
  const last = resolveDate(dates[known.at(-1)]);

  const lastPosted = (await readFile(STATE, "utf-8").catch(() => "")).trim();
  const message = buildMessage(movies, first, last);

  if (DRY_RUN) return console.log(`Last posted: ${lastPosted || "never"} · this week: ${isoDate(first)}\n\n${message}`);
  if (lastPosted === isoDate(first)) return console.log(`Week of ${isoDate(first)} already posted.`);
  if (!TOKEN || !CHAT_ID) return console.log("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set, skipping.");

  // Outside 8:00–22:00 Italian time, post without a notification sound
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Rome" }).format(new Date()));
  const silent = hour < 8 || hour >= 22;

  await axios.post(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
    chat_id: CHAT_ID,
    text: message,
    parse_mode: "HTML",
    disable_notification: silent,
    link_preview_options: { is_disabled: true },
  }, { timeout: 15000 });

  await writeFile(STATE, isoDate(first) + "\n");
  console.log(`✅ Posted week of ${isoDate(first)}${silent ? " (silently, night time)" : ""}.`);
}

main().catch((err) => {
  // Don't print err itself: axios errors include the request URL, which contains the bot token
  console.error("Telegram post failed:", err.response?.data?.description || err.message);
  process.exit(1);
});
