/* Car parks that OpenStreetMap does not have yet (the gate is ./_middleware.js).

   GET    /admin/api/parking   -> {"lots": [{id, name, lat, lng, address, capacity, fee, note, created_by, created_at}]}
   POST   /admin/api/parking   {"name", "lat", "lng", "address", "capacity", "fee": "yes"|"no"|null, "note"}
   DELETE /admin/api/parking   {"id"}

   They show on the site within minutes: GET /api/parking (functions/api/parking.js) lists them and
   the map and park pages merge them into the parks within 800 m (static/lots.js). A full data build
   also bakes them in (`python -m sitegen.pull_admin` copies them to data/raw/admin_parking.json).
   A lot within 30 m of one a park already lists is not shown twice. */
import { init } from "../../api/reports.js";
import { parkingKey } from "../../api/parking.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8" },
});
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

async function log(db, email, action, detail) {
  await db.prepare("INSERT INTO admin_log (at, email, park_id, action, detail) VALUES (?, ?, '', ?, ?)")
    .bind(new Date().toISOString(), email, action, JSON.stringify(detail)).run();
}

export async function onRequestGet({ env }) {
  const db = env.REPORTS;
  await init(db);
  const { results } = await db.prepare("SELECT * FROM admin_parking ORDER BY created_at DESC").all();
  return json({ lots: results });
}

export async function onRequestPost({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  const name = clean(body.name, 60), address = clean(body.address, 120), note = clean(body.note, 500);
  const lat = Number(body.lat), lng = Number(body.lng);
  if (!name) return json({ error: "請填停車場名稱" }, 400);
  // Taiwan and its islands; catches swapped or mistyped coordinates.
  if (!(lat >= 21.5 && lat <= 26.5 && lng >= 118 && lng <= 123)) return json({ error: "座標不在台灣範圍內（緯度 21.5–26.5、經度 118–123）" }, 400);
  const cap = body.capacity === null || body.capacity === "" || body.capacity === undefined ? null : Number(body.capacity);
  if (cap !== null && !(Number.isInteger(cap) && cap >= 0 && cap <= 100000)) return json({ error: "車位數要是整數" }, 400);
  const fee = body.fee === "yes" || body.fee === "no" ? body.fee : null;
  const db = env.REPORTS;
  await init(db);
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM admin_parking").first();
  if (n >= 500) return json({ error: "停車場太多了（最多 500 筆）" }, 400);
  const now = new Date().toISOString();
  const r = await db.prepare(`INSERT INTO admin_parking (name, lat, lng, address, capacity, fee, note, created_by, created_at)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(name, lat, lng, address, cap, fee, note, data.admin, now).run();
  await log(db, data.admin, "parking_add", { name, lat, lng, address, capacity: cap, fee });
  await caches.default.delete(parkingKey(request));
  return json({ ok: true, id: r.meta.last_row_id });
}

export async function onRequestDelete({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  const id = Number(body.id);
  if (!Number.isInteger(id)) return json({ error: "格式錯誤" }, 400);
  const db = env.REPORTS;
  await init(db);
  const row = await db.prepare("SELECT name FROM admin_parking WHERE id = ?").bind(id).first();
  if (!row) return json({ error: "找不到這筆停車場" }, 404);
  await db.prepare("DELETE FROM admin_parking WHERE id = ?").bind(id).run();
  await log(db, data.admin, "parking_delete", { id, name: row.name });
  await caches.default.delete(parkingKey(request));
  return json({ ok: true });
}
