/* GET /admin/api/stats?days=14 - the usage numbers (same as /api/track/summary) for the signed-in
   admin, so the admin page needs no STATS_TOKEN. The gate is ./_middleware.js. */
import { summary } from "../../api/track.js";

export async function onRequestGet({ request, env }) {
  const db = env.ANALYTICS || env.REPORTS;
  const body = await summary(db, new URL(request.url).searchParams.get("days"));
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json; charset=utf-8" } });
}
