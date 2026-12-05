/* Short links made on the admin page (functions/admin/api/links.js): /s/<code> counts one click
   (crawlers apart from people; the link's own counter, plus a go_click under its UTM source and campaign, as /go/ links do) and
   redirects to the park, the weekend page (park_id "weekend") or the home page with the UTM attached. A park link with utm_source
   opens the map on that park's card (sitegen/templates/park.html). Unknown codes go home. */
import { init } from "../api/reports.js";
import { fromCrawler, moved, onSite } from "../api/track.js";
import { record } from "../go/[channel].js";

const CODE = /^[a-z0-9]{3,12}$/;

export async function onRequest(context) {
  const { request, env, params } = context;
  const away = moved(request);
  if (away) return away;
  const url = new URL(request.url);
  const home = new URL("/", url.origin);
  const code = String(params.code || "").toLowerCase();
  const db = env.REPORTS;
  if (!db || !CODE.test(code)) return Response.redirect(home.toString(), 302);
  await init(db);
  const link = await db.prepare("SELECT * FROM short_links WHERE code = ?").bind(code).first();
  if (!link) return Response.redirect(home.toString(), 302);
  const path = link.park_id === "weekend" ? "/weekend/" : link.park_id ? `/parks/${link.park_id}/` : "/";
  const to = new URL(path, url.origin);
  to.searchParams.set("utm_source", link.source);
  to.searchParams.set("utm_medium", link.medium || "social");
  if (link.campaign) to.searchParams.set("utm_campaign", link.campaign);
  const column = fromCrawler(request) ? "bot_clicks" : "clicks";
  if (onSite(request)) context.waitUntil(Promise.all([
    db.prepare(`UPDATE short_links SET ${column} = ${column} + 1 WHERE code = ?`).bind(code).run(),
    record(env, request, link.source, link.campaign || ""),
  ]).catch(() => {}));
  return Response.redirect(to.toString(), 302);
}
