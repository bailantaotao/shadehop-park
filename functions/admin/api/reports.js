/* Parents' reports, for the admin to hide wrong ones (the gate is ./_middleware.js).

   GET  /admin/api/reports              -> latest 200 reports, all parks
   GET  /admin/api/reports?park=<id>    -> every report for one park
   POST /admin/api/reports              {"park_id", "voter", "hidden": true|false}

   voter is the salted hash the public endpoint stores (no IP), shown shortened on the page. */
import { init, summaryKey } from "../../api/reports.js";

const ID = /^[a-z]{2,4}-[nwroam][0-9a-f]{1,20}$/;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8" },
});
const shape = (r) => ({ ...r, equipment: JSON.parse(r.equipment || "[]"), hidden: !!r.hidden });

export async function onRequestGet({ request, env }) {
  const db = env.REPORTS;
  await init(db);
  const park = new URL(request.url).searchParams.get("park");
  if (park !== null && !ID.test(park)) return json({ error: "公園代碼不對" }, 400);
  const q = park
    ? db.prepare("SELECT * FROM reports WHERE park_id = ? ORDER BY created_at DESC").bind(park)
    : db.prepare("SELECT * FROM reports ORDER BY created_at DESC LIMIT 200");
  return json({ reports: (await q.all()).results.map(shape) });
}

export async function onRequestPost({ request, env, data }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "格式錯誤" }, 400); }
  const parkId = String(body.park_id || ""), voter = String(body.voter || "");
  if (!ID.test(parkId) || !/^[0-9a-f]{64}$/.test(voter)) return json({ error: "格式錯誤" }, 400);
  const db = env.REPORTS;
  await init(db);
  const hidden = body.hidden ? 1 : 0;
  const r = await db.prepare("UPDATE reports SET hidden = ? WHERE park_id = ? AND voter = ?").bind(hidden, parkId, voter).run();
  if (!r.meta.changes) return json({ error: "找不到這筆回報" }, 404);
  await db.prepare("INSERT INTO admin_log (at, email, park_id, action, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(new Date().toISOString(), data.admin, parkId, hidden ? "hide_report" : "show_report", JSON.stringify({ voter: voter.slice(0, 8) })).run();
  await caches.default.delete(summaryKey(request));
  return json({ ok: true, hidden: !!hidden });
}
