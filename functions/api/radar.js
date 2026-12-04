/* GET /api/radar -> {"base": "2026-12-03T16:10:00+08:00", "lng0", "lat0", "step", "nx", "ny", "cells": {"<index>": mm}}
   中央氣象署「未來1小時雷達定量降雨預報」F-B0046-001, cut to the area this site covers.

   The page picks the cell of its own park (static/rain.js), so no position leaves the browser, and every
   visitor shares one cached answer. Only cells with at least MIN_MM are listed; index = row * nx + column,
   rows from the south, columns from the west. lng0/lat0 are the first cell in WGS84 (the file is TWD67).
   政府資料開放授權條款第1版; credit 「中央氣象署」. */

const FILE = "https://opendata.cwa.gov.tw/fileapi/v1/opendataapi/F-B0046-001";
const CACHE_S = 180;
const MIN_MM = 0.5;  // the map's lightest rain; the notices still need 1 mm (static/rain.js)
const AREA = { west: 120.8, east: 122.1, south: 24.5, north: 25.4 };  // every park, with a margin
// TWD67 -> WGS84 in northern Taiwan, as degrees (about 830 m east, 205 m south).
const SHIFT = { lng: 0.00822, lat: -0.00185 };

const json = (body, status, maxAge) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${maxAge}` },
});

export function cut(file) {
  const ds = file.cwaopendata.dataset, p = ds.datasetInfo.parameterSet;
  const step = Number(p.GridResolution), nx = Number(p.GridDimensionX), ny = Number(p.GridDimensionY);
  const lng = Number(p.StartPointLongitude) + SHIFT.lng, lat = Number(p.StartPointLatitude) + SHIFT.lat;
  const v = ds.contents.content.split(",");
  if (!(step > 0) || !Number.isFinite(lng + lat) || v.length !== nx * ny) throw new Error("unexpected grid");
  if (!Number.isFinite(Date.parse(p.DateTime))) throw new Error("unexpected time");
  const x0 = Math.max(0, Math.floor((AREA.west - lng) / step)), x1 = Math.min(nx - 1, Math.ceil((AREA.east - lng) / step));
  const y0 = Math.max(0, Math.floor((AREA.south - lat) / step)), y1 = Math.min(ny - 1, Math.ceil((AREA.north - lat) / step));
  const w = x1 - x0 + 1, cells = {};
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const mm = Number(v[y * nx + x]);
    if (mm >= MIN_MM) cells[(y - y0) * w + x - x0] = Math.round(mm * 10) / 10;
  }
  return { base: p.DateTime, lng0: lng + x0 * step, lat0: lat + y0 * step, step, nx: w, ny: y1 - y0 + 1, cells };
}

export async function onRequestGet({ request, env, waitUntil }) {
  if (!env.CWA_API_KEY) return json({ error: "radar not configured" }, 503, 300);
  const cache = caches.default, key = new Request(new URL("/api/radar", request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  try {
    const res = await fetch(`${FILE}?Authorization=${encodeURIComponent(env.CWA_API_KEY)}&format=JSON`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const out = json(cut(await res.json()), 200, CACHE_S);
    waitUntil(cache.put(key, out.clone()));
    return out;
  } catch (e) {
    return json({ error: "radar unavailable" }, 502, 60);  // never the message: the address holds the key
  }
}
