/* First-party anonymous usage counting (see docs/TRACKING.md).

   POST /api/track  {"event": "...", "source": "...", "campaign": "...", "park_id": "...", "detail": "..."}
   Events: landing (home page), park_open, filter_use (detail = filter key), navigate_click
   (the main KPI: the parent decided to go), fav_add, share_click, detail_click (map card),
   review_click (Google reviews). Sent with
   navigator.sendBeacon; source/campaign are the UTM values the visit arrived with, kept in
   sessionStorage for the visit only (see sitegen/static/track.js).

   GET /api/track/summary?days=14 - JSON for the daily operations report. Requires the
   STATS_TOKEN secret (set it in the Cloudflare Pages dashboard, not in git): send it as an
   "x-stats-token" header. Without the secret configured this answers 503.

   Privacy rules are the ones the terms page promises and functions/api/reports.js already
   follows: no cookies, no IP stored. A visitor is SHA-256(REPORT_SALT + day + IP); the day in
   the hash means people can only be counted per day, never followed across days. Raw rows are
   deleted after KEEP_DAYS; daily_counts keeps the totals (without park/filter breakdowns -
   those live in the raw rows for as long as they are kept).

   Counting must never break the site: without a database binding or the salt POST answers 204
   and the page simply is not counted. */

const EVENTS = ["landing", "park_open", "filter_use", "navigate_click", "fav_add", "share_click", "detail_click", "review_click"];
const CODE = /^[a-z0-9_-]{1,40}$/;
const PARK_ID = /^[a-z]{2,4}-[a-z][0-9a-f]{1,20}$/;
const KEEP_DAYS = 180;
// daily_counts is never pruned and anyone can send any source/campaign, so a day holds at most this many
// different pairs; later new ones are counted together as "other".
const DAILY_PAIRS_MAX = 200;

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
    db.prepare(`CREATE TABLE IF NOT EXISTS crawler_counts (
      day TEXT NOT NULL, event TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
      campaign TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, event, source, campaign))`),
  ]);
  // Tables created by Phase 1 have no detail column yet.
  try { await db.prepare("ALTER TABLE events ADD COLUMN detail TEXT NOT NULL DEFAULT ''").run(); } catch (e) { /* already there */ }
  ready = true;
}

// Counters write only on the site's own domain (and local dev): the Cloudflare rate limit lives on that zone,
// so *.pages.dev and preview addresses must not be a way around it.
export const SITE_HOST = "shadehop.nookly.cloud";
export const OLD_HOST = "shadehop-park.pages.dev";
// Programs that say they are programs: link-preview fetchers (Threads and Facebook, Slack, LINE, iMessage...),
// search crawlers, headless browsers and scripts. They are redirected and served as usual, and counted apart
// (crawler_counts, short_links.bot_clicks) so every other number stays real traffic.
// In-app browsers of those apps are people and do not match. ("cubot" is a phone brand.)
const CRAWLER = /(?<!cu)bot\b|bot[\/-]|crawl|spider|slurp|externalhit|externalagent|imgproxy|externalfetcher|facebookcatalog|preview|^whatsapp\/|headless|lighthouse|inspectiontool|mediapartners|^curl\/|^wget\/|python-|go-http|okhttp|node-fetch|axios\//i;
export const isCrawler = (ua) => !ua || CRAWLER.test(ua);
export const onSite = (request) => [SITE_HOST, "localhost", "127.0.0.1"].includes(new URL(request.url).hostname);
export const fromCrawler = (request) => isCrawler(request.headers.get("user-agent"));

// A crawler's hit: one daily total, no row, no visitor. Capped like capUtm, on its own table.
export async function recordCrawler(db, event, source, campaign) {
  await init(db);
  const day = taipeiDay();
  const r = await db.prepare(`SELECT COUNT(DISTINCT source || '|' || campaign) AS n,
      MAX(source = ? AND campaign = ?) AS known FROM crawler_counts WHERE day = ?`).bind(source, campaign, day).first();
  if (!r.known && r.n >= DAILY_PAIRS_MAX) [source, campaign] = ["other", ""];
  await db.prepare(`INSERT INTO crawler_counts (day, event, source, campaign, total) VALUES (?, ?, ?, ?, 1)
                    ON CONFLICT (day, event, source, campaign) DO UPDATE SET total = total + 1`)
    .bind(day, event, source, campaign).run();
}

// A /go/ or /s/ link shared with the old address: send it to the same path here, where it is counted.
export function moved(request) {
  const url = new URL(request.url);
  return url.hostname === OLD_HOST ? Response.redirect(`https://${SITE_HOST}${url.pathname}${url.search}`, 302) : null;
}

export async function capUtm(db, day, source, campaign) {
  const r = await db.prepare(`SELECT COUNT(DISTINCT source || '|' || campaign) AS n,
      MAX(source = ? AND campaign = ?) AS known FROM daily_counts WHERE day = ?`).bind(source, campaign, day).first();
  return r.known || r.n < DAILY_PAIRS_MAX ? [source, campaign] : ["other", ""];
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

export async function onRequestPost({ request, env }) {
  const db = env.ANALYTICS || env.REPORTS;
  if (!db || !env.REPORT_SALT || !onSite(request)) return new Response(null, { status: 204 });
  let body;
  try { body = await request.json(); } catch (e) { return new Response(null, { status: 400 }); }
  const event = clean(body.event);
  if (!EVENTS.includes(event)) return new Response(null, { status: 400 });
  const rawSource = clean(body.source) || "direct";
  const rawCampaign = clean(body.campaign);
  const parkId = PARK_ID.test(String(body.park_id || "")) ? String(body.park_id) : "";
  const detail = clean(body.detail);
  if (fromCrawler(request)) {
    await recordCrawler(db, event, rawSource, rawCampaign);
    return new Response(null, { status: 204 });
  }

  await init(db);
  const now = new Date();
  const day = taipeiDay(now);
  const [source, campaign] = await capUtm(db, day, rawSource, rawCampaign);
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const visitor = await sha256(`${env.REPORT_SALT}|${day}|${ip}`);
  const seen = await db.prepare(
    "SELECT 1 AS x FROM events WHERE day = ? AND event = ? AND visitor = ? LIMIT 1"
  ).bind(day, event, visitor).first();
  const cutoff = taipeiDay(new Date(now - KEEP_DAYS * 86400000));
  await db.batch([
    db.prepare("INSERT INTO events (day, event, source, campaign, park_id, detail, visitor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(day, event, source, campaign, parkId, detail, visitor, now.toISOString()),
    db.prepare(`INSERT INTO daily_counts (day, event, source, campaign, total, visitors) VALUES (?, ?, ?, ?, 1, ?)
                ON CONFLICT (day, event, source, campaign) DO UPDATE SET total = total + 1, visitors = visitors + excluded.visitors`)
      .bind(day, event, source, campaign, seen ? 0 : 1),
    db.prepare("DELETE FROM events WHERE day < ?").bind(cutoff),
  ]);
  return new Response(null, { status: 204 });
}

export async function onRequestGet({ request, env }) {
  const db = env.ANALYTICS || env.REPORTS;
  if (!env.STATS_TOKEN) return json({ error: "summary not configured" }, 503);
  const token = request.headers.get("x-stats-token") || "";
  if (token !== env.STATS_TOKEN) return json({ error: "unauthorized" }, 401);
  if (!db) return json({ error: "no database" }, 503);
  return json(await summary(db, new URL(request.url).searchParams.get("days")));
}

/* The numbers behind /api/track/summary, also shown on the admin page (functions/admin/api/stats.js). */
export async function summary(db, daysParam) {
  await init(db);
  const days = Math.min(Math.max(parseInt(daysParam || "14", 10) || 14, 1), 60);
  const since = taipeiDay(new Date(Date.now() - (days - 1) * 86400000));
  const daily = await db.prepare(
    "SELECT day, event, source, campaign, total, visitors FROM daily_counts WHERE day >= ? ORDER BY day DESC, total DESC"
  ).bind(since).all();
  const topParks = await db.prepare(
    `SELECT park_id, COUNT(*) AS clicks FROM events
     WHERE event = 'navigate_click' AND park_id != '' AND day >= ?
     GROUP BY park_id ORDER BY clicks DESC LIMIT 20`
  ).bind(taipeiDay(new Date(Date.now() - 6 * 86400000))).all();
  const crawlers = await db.prepare(
    "SELECT day, event, source, campaign, total FROM crawler_counts WHERE day >= ? ORDER BY day DESC, total DESC"
  ).bind(since).all();
  return { generated_at: new Date().toISOString(), since, daily_counts: daily.results, crawler_counts: crawlers.results,
    top_navigate_parks_7d: topParks.results };
}
