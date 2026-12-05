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

function buildMessage(movies, first, last) {
  const range = first.getMonth() === last.getMonth() ? `dal ${fmt(first)} al ${fmt(last, true)}` : `dal ${fmt(first, true)} al ${fmt(last, true)}`;

  const films = movies.map((m) => {
    const runtime = m.runtime ? `${Math.floor(m.runtime / 60)}h ${String(m.runtime % 60).padStart(2, "0")}` : null;
    const genre = m.genres?.[0];
    const rating = m.tmdb?.rating ? `★ ${m.tmdb.rating}` : null;
    const details = [runtime, genre, rating].filter(Boolean).join(" · ");
    const plot = m.shortPlot || (m.description || "").split(/(?<=\.)\s/)[0]; // fallback: first sentence
    const times = DAYS.map((day) => {
      const t = (m.schedule?.[day] || []).filter((x) => x !== "closed");
      return t.length ? `${day.replace(".", "")} ${t.join(" ")}` : null;
    }).filter(Boolean).join(" · ");

    return [
      `<b>${esc(m.titleIt || m.title)}</b>${details ? ` · ${esc(details)}` : ""}`,
      plot ? `<i>${esc(plot)}</i>` : null,
      times ? esc(times) : "Orari non disponibili",
    ].filter(Boolean).join("\n");
  });

  return `🎬 <b>Programmazione ${range}</b>\n\n${films.join("\n\n")}\n\n🔗 ${SITE_URL}`;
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
