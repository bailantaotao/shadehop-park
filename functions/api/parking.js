/* GET /api/parking -> {"lots": [{id, name, lat, lng, address, capacity, fee}]}: the car parks added on
   the admin page (functions/admin/api/parking.js). The map and park pages merge them into the parks
   within 800 m as they load (static/lots.js), so a new lot shows without a data rebuild.
   The admin's note and email stay private. */
import { init } from "./reports.js";

const CACHE_S = 300;

export function parkingKey(request) { return new Request(new URL("/api/parking?list", request.url).toString()); }

export async function onRequestGet({ request, env }) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${CACHE_S}` };
  if (!env.REPORTS) return new Response(JSON.stringify({ lots: [] }), { headers });
  const cache = caches.default, key = parkingKey(request);
  const hit = await cache.match(key);
  if (hit) return hit;
  await init(env.REPORTS);
  const { results } = await env.REPORTS.prepare(
    "SELECT id, name, lat, lng, address, capacity, fee FROM admin_parking ORDER BY id").all();
  const res = new Response(JSON.stringify({ lots: results }), { headers });
  await cache.put(key, res.clone());
  return res;
}
