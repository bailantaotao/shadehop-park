/* The equipment list on the parents' report form (the gate is ./_middleware.js).

   GET /admin/api/equipment  -> {"options": [{"name", "hidden"}, ...]}  (in order, hidden included)
   PUT /admin/api/equipment  {"options": [{"name", "hidden"}, ...]}     (the whole list, in order)

   Renaming or deleting an option leaves past reports as they were (they keep the old name).
   Hidden options stay out of the form but keep counting in the tallies. */
import { equipmentKey, equipmentOptions, init } from "../../api/reports.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8" },
});
const clean = (s) => String(s || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 20);

export async function onRequestGet({ env }) {
  return json({ options: await equipmentOptions(env.REPORTS, true) });
}

export async function onRequestPut({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  if (!Array.isArray(body.options)) return json({ error: "格式錯誤" }, 400);
  const seen = new Set(), options = [];
  for (const o of body.options) {
    const name = clean(o && o.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    options.push({ name, hidden: !!o.hidden });
  }
  if (!options.some((o) => !o.hidden)) return json({ error: "至少要留一個顯示中的選項" }, 400);
  if (options.length > 60) return json({ error: "選項太多了（最多 60 個）" }, 400);
  const db = env.REPORTS;
  await init(db);
  const before = (await equipmentOptions(db, true)).map((o) => o.name + (o.hidden ? "（隱藏）" : ""));
  await db.batch([
    db.prepare("DELETE FROM equipment_options"),
    ...options.map((o, i) => db.prepare("INSERT INTO equipment_options (name, sort, hidden) VALUES (?, ?, ?)").bind(o.name, i, o.hidden ? 1 : 0)),
    db.prepare("INSERT INTO admin_log (at, email, park_id, action, detail) VALUES (?, ?, '', 'equipment_options', ?)")
      .bind(new Date().toISOString(), data.admin, JSON.stringify({ before, after: options.map((o) => o.name + (o.hidden ? "（隱藏）" : "")) })),
  ]);
  await caches.default.delete(equipmentKey(request));
  return json({ ok: true, options });
}
