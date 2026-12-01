/* Gate for every /api/admin/* route: only a signed-in admin gets through.

   Sign-in is Cloudflare Access (Zero Trust) with Google as the login method, set up in the
   Cloudflare dashboard for /admin* and /api/admin* (see docs/ADMIN.md). Access puts a signed JWT
   in the Cf-Access-Jwt-Assertion header; it is checked here too, so the routes stay closed on
   hosts Access does not cover (shadehop-park.pages.dev, preview deployments).

   Settings (Pages secrets, not in git):
     ACCESS_TEAM_DOMAIN  e.g. "shadehop.cloudflareaccess.com"
     ACCESS_AUD          the Access application's "Application Audience (AUD) Tag"
     ADMIN_EMAILS        comma-separated Google accounts allowed to edit
   Local `wrangler pages dev` only: ADMIN_DEV_EMAIL in .dev.vars skips the check on localhost.

   Writes must be JSON from this site (Origin check), so another site cannot post with the
   admin's Access cookie. */

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

let certs = { at: 0, keys: {} };
async function key(team, kid) {
  if (!certs.keys[kid] || Date.now() - certs.at > 3600e3) {
    const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
    if (!r.ok) throw new Error("certs " + r.status);
    const keys = {};
    for (const k of (await r.json()).keys || []) {
      keys[k.kid] = await crypto.subtle.importKey("jwk", k, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    }
    certs = { at: Date.now(), keys };
  }
  return certs.keys[kid];
}

const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function accessEmail(request, env) {
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion") || "";
  const [h, p, sig] = jwt.split(".");
  if (!sig) return null;
  const head = JSON.parse(new TextDecoder().decode(b64(h)));
  const k = await key(env.ACCESS_TEAM_DOMAIN, head.kid);
  if (!k || head.alg !== "RS256") return null;
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", k, b64(sig), new TextEncoder().encode(h + "." + p));
  if (!ok) return null;
  const claims = JSON.parse(new TextDecoder().decode(b64(p)));
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  if (!claims.exp || claims.exp * 1000 < Date.now()) return null;
  return String(claims.email || "").toLowerCase() || null;
}

export async function onRequest({ request, env, next, data }) {
  const url = new URL(request.url);
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  let email = null;
  if (local && env.ADMIN_DEV_EMAIL) {
    email = env.ADMIN_DEV_EMAIL.toLowerCase();
  } else {
    if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.ADMIN_EMAILS) return json({ error: "管理功能尚未設定" }, 503);
    try { email = await accessEmail(request, env); } catch (e) { email = null; }
    if (!email) return json({ error: "請先登入" }, 401);
    const allowed = env.ADMIN_EMAILS.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!allowed.includes(email)) return json({ error: "這個帳號沒有管理權限" }, 403);
  }
  if (request.method !== "GET") {
    if (request.headers.get("Origin") !== url.origin) return json({ error: "來源不符" }, 403);
    if (!(request.headers.get("content-type") || "").includes("application/json")) return json({ error: "格式錯誤" }, 415);
  }
  if (!env.REPORTS) return json({ error: "沒有資料庫" }, 503);
  data.admin = email;
  const res = await next();
  const out = new Response(res.body, res);
  out.headers.set("cache-control", "no-store");
  out.headers.delete("access-control-allow-origin");
  return out;
}
