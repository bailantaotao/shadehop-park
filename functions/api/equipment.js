/* GET /api/equipment -> {"options": ["溜滑梯", ...]}: the equipment parents can tick on the report
   form, in order. The admin edits the list on /admin/ (functions/admin/api/equipment.js); park pages
   ship the starting list and swap in this one when it loads. */
import { EQUIPMENT, equipmentKey, equipmentOptions } from "./reports.js";

const CACHE_S = 300;

export async function onRequestGet({ request, env }) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${CACHE_S}` };
  if (!env.REPORTS) return new Response(JSON.stringify({ options: EQUIPMENT }), { headers });
  const cache = caches.default, key = equipmentKey(request);
  const hit = await cache.match(key);
  if (hit) return hit;
  const options = (await equipmentOptions(env.REPORTS)).map((o) => o.name);
  const res = new Response(JSON.stringify({ options }), { headers });
  await cache.put(key, res.clone());
  return res;
}
