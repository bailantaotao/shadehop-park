/* Channel links for promotion: /go/<channel> records one anonymous click, then redirects to the
   home page with UTM parameters attached.

   Why a redirector instead of linking home directly: in-app browsers (Instagram, Threads, LINE)
   often drop the referrer, and Cloudflare Web Analytics does not record query strings, so a plain
   UTM link cannot be attributed reliably. Counting the click here, server-side, can.

   Channels: threads, ig, fb, line, share, and fbg-<code> for individual Facebook groups.
   Optional ?campaign=<code> overrides the default campaign (launch).

   Storage follows the same rules as functions/api/reports.js: the existing D1 database
   (ANALYTICS binding if set, otherwise the REPORTS binding) and a visitor hash of
   SHA-256(REPORT_SALT + day + IP) - no IP is stored, and because the day is part of the hash a
   visitor can only be recognised within one day. Raw rows older than KEEP_DAYS are deleted;
   daily_counts keeps the totals (see functions/api/track.js for the shared schema). */

import { capUtm, fromCrawler, moved, onSite, recordCrawler } from "../api/track.js";

const CHANNELS = {
  threads: "threads",
  ig: "instagram",
  fb: "facebook",
  line: "line",
  share: "share",
};
const CODE = /^[a-z0-9_-]{1,40}$/;
const KEEP_DAYS = 180;

const clean = (v) => {
  const s = String(v || "").toLowerCase();
  return CODE.test(s) ? s : "";
};

function taipeiDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(now);
}

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day TEXT NOT NULL, event TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
      campaign TEXT NOT NULL DEFAULT '', park_id TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      visitor TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`),
    db.prepare("CREATE INDEX IF NOT EXISTS events_day ON events (day, event, source)"),
    db.prepare(`CREATE TABLE IF NOT EXISTS daily_counts (
      day TEXT NOT NULL, event TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
      campaign TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL DEFAULT 0,
      visitors INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, event, source, campaign))`),
  ]);
  ready = true;
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function record(env, request, rawSource, rawCampaign) {
  const db = env.ANALYTICS || env.REPORTS;
  if (!db || !env.REPORT_SALT || !onSite(request)) return;
  if (fromCrawler(request)) return recordCrawler(db, "go_click", rawSource, rawCampaign);
  await init(db);
  const now = new Date();
  const day = taipeiDay(now);
  const [source, campaign] = await capUtm(db, day, rawSource, rawCampaign);
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const visitor = await sha256(`${env.REPORT_SALT}|${day}|${ip}`);
  const seen = await db.prepare(
    "SELECT 1 AS x FROM events WHERE day = ? AND event = 'go_click' AND visitor = ? LIMIT 1"
  ).bind(day, visitor).first();
  const cutoff = taipeiDay(new Date(now - KEEP_DAYS * 86400000));
  await db.batch([
    db.prepare("INSERT INTO events (day, event, source, campaign, park_id, visitor, created_at) VALUES (?, 'go_click', ?, ?, '', ?, ?)")
      .bind(day, source, campaign, visitor, now.toISOString()),
    db.prepare(`INSERT INTO daily_counts (day, event, source, campaign, total, visitors) VALUES (?, 'go_click', ?, ?, 1, ?)
                ON CONFLICT (day, event, source, campaign) DO UPDATE SET total = total + 1, visitors = visitors + excluded.visitors`)
      .bind(day, source, campaign, seen ? 0 : 1),
    db.prepare("DELETE FROM events WHERE day < ?").bind(cutoff),
  ]);
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const away = moved(request);
  if (away) return away;
  const url = new URL(request.url);
  const raw = String(params.channel || "").toLowerCase();
  const group = /^fbg-([a-z0-9]{2,20})$/.exec(raw);
  const source = CHANNELS[raw] || (group ? `fbgroup_${group[1]}` : "");
  const home = new URL("/", url.origin);
  if (!source) return Response.redirect(home.toString(), 302);
  const campaign = clean(url.searchParams.get("campaign")) || "launch";
  home.searchParams.set("utm_source", source);
  home.searchParams.set("utm_medium", "social");
  home.searchParams.set("utm_campaign", campaign);
  context.waitUntil(record(env, request, source, campaign).catch(() => {}));
  return Response.redirect(home.toString(), 302);
}
