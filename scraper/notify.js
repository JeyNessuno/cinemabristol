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
const DAY_MS = 24 * 60 * 60 * 1000;
const daysApart = (a, b) => Math.round((b - a) / DAY_MS);

// A film's screening days in date order, e.g. [{ name: "venerdì", date }, ...].
// Weeks don't always run Thursday→Wednesday (Christmas week ran Friday→Thursday), so sort by date.
function screeningDays(m) {
  // Schedule keys are weekday + date ("Mar. 29") so an 8-day programme's repeated
  // weekday stays two days; old weekday-only keys still parse via the split.
  return Object.entries(m.schedule || {})
    .filter(([, times]) => times.some((t) => t !== "closed"))
    .map(([key]) => ({
      name: DAY_NAMES[DAYS.indexOf(key.split(" ")[0])],
      date: m.dates?.[key] ? resolveDate(m.dates[key]) : null,
    }))
    .sort((a, b) => (a.date && b.date ? a.date - b.date : 0));
}

// Runs of 3+ consecutive dates become "da X a Y": "da venerdì a lunedì e mercoledì"
function describeDays(days) {
  // Every day of a 7- or 8-day programme (8-day holiday weeks repeat one weekday)
  if (days.length >= 7 && days.every((d, i) => i === 0 || (d.date && days[i - 1].date && daysApart(days[i - 1].date, d.date) === 1))) return "tutti i giorni";
  const next = (i) => days[i + 1]?.date && days[i].date && daysApart(days[i].date, days[i + 1].date) === 1;
  const parts = [];
  for (let i = 0; i < days.length; ) {
    let j = i;
    while (next(j)) j++;
    if (j - i >= 2) parts.push(`da ${days[i].name} a ${days[j].name}`);
    else for (let k = i; k <= j; k++) parts.push(days[k].name);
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
    const days = screeningDays(m);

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

  const all = movies.flatMap((m) => Object.values(m.dates || {}).map((n) => resolveDate(n))).sort((a, b) => a - b);
  if (!all.length) return console.log("No dates found, can't tell which week this is.");
  const first = all[0];
  const last = all.at(-1);

  const lastPosted = (await readFile(STATE, "utf-8").catch(() => "")).trim();
  const message = buildMessage(movies, first, last);

  if (DRY_RUN) return console.log(`Last posted: ${lastPosted || "never"} · this week: ${isoDate(first)} → ${isoDate(last)}\n\n${message}`);
  // More than 8 days of dates = some film pages still show last week: the cinema is mid-update
  // (a legitimate holiday programme can span 8 days, e.g. Tue 29 Dec → Tue 5 Jan)
  if (daysApart(first, last) > 7) return console.log(`Dates span ${isoDate(first)} → ${isoDate(last)}: cinema still updating, waiting.`);
  if (lastPosted && isoDate(first) <= lastPosted) return console.log(`Week of ${isoDate(first)} already posted (last: ${lastPosted}).`);

  // The cinema finishes updating by Thursday 04:00 Italian time. Before that a new week can be
  // half-published (some films missing), so Wednesday runs only update the website.
  const rome = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "numeric", hourCycle: "h23", timeZone: "Europe/Rome" })
      .formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  const hour = Number(rome.hour);
  if (rome.weekday === "Wed" || (rome.weekday === "Thu" && hour < 4)) {
    return console.log("Too early: posting starts Thursday 04:00 Italian time, when the cinema has finished updating.");
  }
  if (!TOKEN || !CHAT_ID) return console.log("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set, skipping.");

  // Outside 8:00–22:00 Italian time, post without a notification sound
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
