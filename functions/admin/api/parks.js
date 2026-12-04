/* Parks that neither OpenStreetMap nor the city registries have yet (the gate is ./_middleware.js).

   GET    /admin/api/parks   -> {"parks": [{id, name, lat, lng, address, equipment, source, note, created_by, created_at}]}
   POST   /admin/api/parks   {"name", "lat", "lng", "address", "equipment": [...], "source": url, "note"}
   DELETE /admin/api/parks   {"id"}

   Unlike a car park, a park needs its shade computed and its own page, so it goes live with the next
   data step: `python -m sitegen.pull_admin`, `python -m pipeline.manual_parks`, then a deploy.
   It becomes <region prefix>-m<id>. */
import { init } from "../../api/reports.js";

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
  const { results } = await db.prepare("SELECT * FROM admin_parks ORDER BY created_at DESC").all();
  return json({ parks: results.map((r) => ({ ...r, equipment: JSON.parse(r.equipment) })) });
}

export async function onRequestPost({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  const name = clean(body.name, 60), address = clean(body.address, 120), note = clean(body.note, 500), source = clean(body.source, 300);
  const lat = Number(body.lat), lng = Number(body.lng);
  if (!name) return json({ error: "請填公園名稱" }, 400);
  if (!(lat >= 21.5 && lat <= 26.5 && lng >= 118 && lng <= 123)) return json({ error: "座標不在台灣範圍內（緯度 21.5–26.5、經度 118–123）" }, 400);
  if (source && !/^https?:\/\//.test(source)) return json({ error: "來源要是 http(s) 網址" }, 400);
  const equipment = Array.isArray(body.equipment)
    ? [...new Set(body.equipment.map((e) => clean(e, 20)).filter(Boolean))].slice(0, 40) : [];
  const db = env.REPORTS;
  await init(db);
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM admin_parks").first();
  if (n >= 500) return json({ error: "公園太多了（最多 500 筆）" }, 400);
  const r = await db.prepare(`INSERT INTO admin_parks (name, lat, lng, address, equipment, source, note, created_by, created_at)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(name, lat, lng, address, JSON.stringify(equipment), source, note, data.admin, new Date().toISOString()).run();
  await log(db, data.admin, "park_add", { name, lat, lng, address, equipment, source });
  return json({ ok: true, id: r.meta.last_row_id });
}

export async function onRequestDelete({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  const id = Number(body.id);
  if (!Number.isInteger(id)) return json({ error: "格式錯誤" }, 400);
  const db = env.REPORTS;
  await init(db);
  const row = await db.prepare("SELECT name FROM admin_parks WHERE id = ?").bind(id).first();
  if (!row) return json({ error: "找不到這座公園" }, 404);
  await db.prepare("DELETE FROM admin_parks WHERE id = ?").bind(id).run();
  await log(db, data.admin, "park_delete", { id, name: row.name });
  return json({ ok: true });
}
