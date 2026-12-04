/* Admin edits of a park's playground facts (the gate is ./_middleware.js).

   GET    /admin/api/overrides           -> {"me": email, "overrides": [...], "log": [latest 100 edits]}
   PUT    /admin/api/overrides           {"park_id", "verdict": "yes"|"no"|null, "equipment": [...]|null, "note"}
   DELETE /admin/api/overrides           {"park_id"}  (back to the map data + parents' reports)

   verdict: is there a playground here (null = let the data and parents' reports decide).
   equipment: the full list to show instead of the OSM / registry one (null = keep theirs).
   Saved edits show on the site at once: they ride along in GET /api/reports. */
import { init, summaryKey } from "../../api/reports.js";

const ID = /^[a-z]{2,4}-[nwroam][0-9a-f]{1,20}$/;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8" },
});
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

async function log(db, email, parkId, action, detail) {
  await db.prepare("INSERT INTO admin_log (at, email, park_id, action, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(new Date().toISOString(), email, parkId, action, JSON.stringify(detail)).run();
}

export async function onRequestGet({ env, data }) {
  const db = env.REPORTS;
  await init(db);
  const rows = (await db.prepare("SELECT * FROM admin_overrides ORDER BY updated_at DESC").all()).results;
  const logRows = (await db.prepare("SELECT * FROM admin_log ORDER BY at DESC LIMIT 100").all()).results;
  return json({
    me: data.admin,
    overrides: rows.map((r) => ({ ...r, equipment: r.equipment === null ? null : JSON.parse(r.equipment) })),
    log: logRows,
  });
}

export async function onRequestPut({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  const parkId = String(body.park_id || "");
  if (!ID.test(parkId)) return json({ error: "公園代碼不對" }, 400);
  const verdict = body.verdict === "yes" || body.verdict === "no" ? body.verdict : null;
  const equipment = Array.isArray(body.equipment)
    ? [...new Set(body.equipment.map((e) => clean(e, 20)).filter(Boolean))].slice(0, 40) : null;
  const note = clean(body.note, 500);
  if (verdict === null && equipment === null && !note) return json({ error: "沒有要存的內容；要清除請用「還原」" }, 400);

  const park = await env.ASSETS.fetch(new URL(`/api/parks/${parkId}.json`, request.url));
  const record = park.ok && (park.headers.get("content-type") || "").includes("json") ? await park.json().catch(() => null) : null;
  if (!record || record.id !== parkId) return json({ error: "找不到這座公園" }, 404);

  const db = env.REPORTS;
  await init(db);
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO admin_overrides (park_id, verdict, equipment, note, updated_by, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT (park_id) DO UPDATE SET verdict = excluded.verdict, equipment = excluded.equipment,
                    note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(parkId, verdict, equipment === null ? null : JSON.stringify(equipment), note, data.admin, now).run();
  await log(db, data.admin, parkId, "set", { verdict, equipment, note });
  await caches.default.delete(summaryKey(request));
  return json({ ok: true, park_id: parkId, verdict, equipment, note, updated_by: data.admin, updated_at: now });
}

export async function onRequestDelete({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  const parkId = String(body.park_id || "");
  if (!ID.test(parkId)) return json({ error: "公園代碼不對" }, 400);
  const db = env.REPORTS;
  await init(db);
  await db.prepare("DELETE FROM admin_overrides WHERE park_id = ?").bind(parkId).run();
  await log(db, data.admin, parkId, "clear", {});
  await caches.default.delete(summaryKey(request));
  return json({ ok: true });
}
