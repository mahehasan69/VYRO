import type { Env } from "./index";

const enc = new TextEncoder();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const digest = async (value: string) => {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value)));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

export async function handleAdmin(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname !== "/v1/admin/access") return null;
  if (request.method !== "GET") return json({ error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed." } }, 405);

  const adminEmail = (env.ADMIN_EMAIL ?? "").trim().toLowerCase();
  if (!adminEmail) return json({ error: { code: "ADMIN_NOT_CONFIGURED", message: "Admin access has not been configured." } }, 503);

  const bearer = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(request.headers.get("Authorization") ?? "");
  const cookieName = "__Host-vyro_session=";
  const cookie = (request.headers.get("Cookie") ?? "").split(";").map(part => part.trim())
    .find(part => part.startsWith(cookieName))?.slice(cookieName.length) ?? "";
  const token = bearer?.[1] ?? (/^[A-Za-z0-9_-]{30,100}$/.test(cookie) ? cookie : "");
  if (!token) return json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } }, 401);

  const user = await env.DB.prepare(
    "SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active' LIMIT 1"
  ).bind(await digest(token)).first<{ id: string; email: string }>();
  if (!user) return json({ error: { code: "UNAUTHENTICATED", message: "Your session is invalid or expired." } }, 401);
  if (user.email.trim().toLowerCase() !== adminEmail) {
    return json({ error: { code: "FORBIDDEN", message: "You do not have permission to access this private page." } }, 403);
  }
  return json({ ok: true, is_admin: true });
}
