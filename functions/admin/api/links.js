/* Short links for social posts (the gate is ./_middleware.js).

   GET    /admin/api/links   -> {"links": [{code, park_id, source, medium, campaign, note, clicks, bot_clicks, created_by, created_at}]}
   POST   /admin/api/links   {"park_id" ("" = home page, "weekend" = /weekend/), "source", "medium", "campaign", "note"} -> {"code"}
   DELETE /admin/api/links   {"code"}

   /s/<code> (functions/s/[code].js) redirects to the park with these UTM values. Values follow the
   counter's rules (lower case a-z 0-9 _ -, up to 40), so what is typed here is what the stats show. */
import { init } from "../../api/reports.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8" },
});
const utm = (v) => String(v || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
const PARK_ID = /^[a-z]{2,4}-[a-z][0-9a-f]{1,20}$/;
// No 0/o, 1/l/i: codes get read aloud and retyped.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
function newCode(n = 4) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map((x) => ALPHABET[x % ALPHABET.length]).join("");
}

async function log(db, email, action, detail) {
  await db.prepare("INSERT INTO admin_log (at, email, park_id, action, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(new Date().toISOString(), email, detail.park_id || "", action, JSON.stringify(detail)).run();
}

export async function onRequestGet({ env }) {
  const db = env.REPORTS;
  await init(db);
  const { results } = await db.prepare("SELECT * FROM short_links ORDER BY created_at DESC").all();
  return json({ links: results });
}

export async function onRequestPost({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  const parkId = String(body.park_id || "").trim();
  if (parkId && parkId !== "weekend" && !PARK_ID.test(parkId)) return json({ error: "找不到這座公園" }, 400);
  const source = utm(body.source), medium = utm(body.medium) || "social", campaign = utm(body.campaign);
  if (!source) return json({ error: "請填來源（例如 threads、instagram、facebook）" }, 400);
  const note = String(body.note || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200);
  const db = env.REPORTS;
  await init(db);
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM short_links").first();
  if (n >= 5000) return json({ error: "短連結太多了（最多 5000 筆）" }, 400);
  const now = new Date().toISOString();
  for (let i = 0; i < 8; i++) {
    const code = newCode(i < 4 ? 4 : 5);
    const r = await db.prepare(`INSERT OR IGNORE INTO short_links (code, park_id, source, medium, campaign, note, created_by, created_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(code, parkId, source, medium, campaign, note, data.admin, now).run();
    if (r.meta.changes) {
      await log(db, data.admin, "link_add", { code, park_id: parkId, source, medium, campaign });
      return json({ ok: true, code });
    }
  }
  return json({ error: "產生短碼失敗，請再試一次" }, 500);
}

export async function onRequestDelete({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  const code = String(body.code || "").toLowerCase();
  const db = env.REPORTS;
  await init(db);
  const row = await db.prepare("SELECT * FROM short_links WHERE code = ?").bind(code).first();
  if (!row) return json({ error: "找不到這個短連結" }, 404);
  await db.prepare("DELETE FROM short_links WHERE code = ?").bind(code).run();
  await log(db, data.admin, "link_delete", { code, park_id: row.park_id, source: row.source, campaign: row.campaign });
  return json({ ok: true });
}
