/* GET /api/air -> {"stations": [{"name", "lat", "lng", "aqi", "time"}], "forecast": [{"area", "date", "aqi"}]}
   環境部 air quality for northern Taiwan: the hourly AQI of each general station (aqx_p_432) and the
   per-region daily forecast (aqf_p_01). The page picks the station nearest its own park (static/rain.js),
   so no position leaves the browser. The key (env MOENV_API_KEY, a Pages secret) stays here.
   政府資料開放授權條款第1版; credit 「環境部」. */

const API = "https://data.moenv.gov.tw/api/v2/";
const CACHE_S = 600;
const COUNTIES = new Set(["基隆市", "臺北市", "新北市", "桃園市", "新竹縣", "新竹市"]);
// Kerbside stations read the road, and two others a mountain and a cape: not what a park there is like.
const SKIP = new Set(["大同", "三重", "中壢", "永和", "陽明", "富貴角"]);
const AREAS = new Set(["北部", "竹苗"]);

const json = (body, status, maxAge) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${maxAge}` },
});
const num = (v) => (v === null || v === undefined || String(v).trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));
// "2026/12/03 19:00:00" or "2026-12-03 19:00", Taipei time.
export function when(t) {
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})[ T](\d{1,2}):(\d{2})/.exec(String(t || ""));
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}T${m[4].padStart(2, "0")}:${m[5]}:00+08:00` : null;
}
const rows = (j) => (Array.isArray(j) ? j : (j && j.records) || []);

export function stations(j) {
  return rows(j).filter((r) => COUNTIES.has(r.county) && !SKIP.has(r.sitename))
    .map((r) => ({ name: r.sitename, lat: num(r.latitude), lng: num(r.longitude), aqi: num(r.aqi), time: when(r.publishtime) }))
    .filter((s) => s.lat !== null && s.lng !== null && s.aqi !== null && s.aqi >= 0 && s.time);
}
// The newest forecast issued for each region and date.
export function forecast(j) {
  const best = {};
  for (const r of rows(j)) {
    const aqi = num(r.aqi), date = String(r.forecastdate || "").slice(0, 10).replace(/\//g, "-"), issued = when(r.publishtime) || "";
    if (!AREAS.has(r.area) || aqi === null || !/^\d{4}-\d\d-\d\d$/.test(date)) continue;
    const k = r.area + date;
    if (!best[k] || issued > best[k].issued) best[k] = { area: r.area, date, aqi, issued };
  }
  return Object.values(best).map(({ area, date, aqi }) => ({ area, date, aqi }));
}

async function get(dataset, key, limit) {
  const res = await fetch(`${API}${dataset}?format=json&limit=${limit}&api_key=${encodeURIComponent(key)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();  // a bad key answers 200 with plain text: this throws
}

export async function onRequestGet({ request, env, waitUntil }) {
  if (!env.MOENV_API_KEY) return json({ error: "air quality not configured" }, 503, 300);
  const cache = caches.default, key = new Request(new URL("/api/air", request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const [now, days] = await Promise.allSettled([get("aqx_p_432", env.MOENV_API_KEY, 1000), get("aqf_p_01", env.MOENV_API_KEY, 200)]);
  if (now.status !== "fulfilled") return json({ error: "air quality unavailable" }, 502, 60);  // never the reason: the address holds the key
  const out = json({ stations: stations(now.value), forecast: days.status === "fulfilled" ? forecast(days.value) : [] }, 200, CACHE_S);
  waitUntil(cache.put(key, out.clone()));
  return out;
}
