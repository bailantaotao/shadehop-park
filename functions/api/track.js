/* First-party anonymous usage counting (see docs/TRACKING.md).

   POST /api/track  {"event": "landing", "source": "...", "campaign": "..."}
   Sent by the home page (navigator.sendBeacon) when a visit carries UTM parameters or a
   referrer, so a /go/<channel> click can be followed through to an actual visit.

   Privacy rules are the ones the terms page promises and functions/api/reports.js already
   follows: no cookies, no IP stored. A visitor is SHA-256(REPORT_SALT + day + IP); the day in
   the hash means people can only be counted per day, never followed across days. Raw rows are
   deleted after KEEP_DAYS; daily_counts keeps the totals.

   Counting must never break the site: without a database binding or the salt this answers 204
   and the page simply is not counted. Phase 1 only accepts "landing"; park_open, filter_use,
   navigate_click, fav_add and share_click arrive in Phase 2. */

const EVENTS = ["landing"];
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

export async function onRequestPost({ request, env }) {
  const db = env.ANALYTICS || env.REPORTS;
  if (!db || !env.REPORT_SALT) return new Response(null, { status: 204 });
  let body;
  try { body = await request.json(); } catch (e) { return new Response(null, { status: 400 }); }
  const event = clean(body.event);
  if (!EVENTS.includes(event)) return new Response(null, { status: 400 });
  const source = clean(body.source) || "direct";
  const campaign = clean(body.campaign);

  await init(db);
  const now = new Date();
  const day = taipeiDay(now);
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const visitor = await sha256(`${env.REPORT_SALT}|${day}|${ip}`);
  const seen = await db.prepare(
    "SELECT 1 AS x FROM events WHERE day = ? AND event = ? AND visitor = ? LIMIT 1"
  ).bind(day, event, visitor).first();
  const cutoff = taipeiDay(new Date(now - KEEP_DAYS * 86400000));
  await db.batch([
    db.prepare("INSERT INTO events (day, event, source, campaign, park_id, visitor, created_at) VALUES (?, ?, ?, ?, '', ?, ?)")
      .bind(day, event, source, campaign, visitor, now.toISOString()),
    db.prepare(`INSERT INTO daily_counts (day, event, source, campaign, total, visitors) VALUES (?, ?, ?, ?, 1, ?)
                ON CONFLICT (day, event, source, campaign) DO UPDATE SET total = total + 1, visitors = visitors + excluded.visitors`)
      .bind(day, event, source, campaign, seen ? 0 : 1),
    db.prepare("DELETE FROM events WHERE day < ?").bind(cutoff),
  ]);
  return new Response(null, { status: 204 });
}
