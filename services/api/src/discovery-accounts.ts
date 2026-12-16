import type { Env } from "./index";

type Provider = "instagram" | "facebook" | "tiktok" | "x" | "youtube";
type Config = { authorize: string; token: string; clientId?: string; clientSecret?: string; scope: string; pkce: boolean };
const enc = new TextEncoder();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const fail = (code: string, message: string, status = 400) => json({ error: { code, message } }, status);
const b64 = (v: Uint8Array) => btoa(String.fromCharCode(...v)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const random = (n = 32) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64(a); };
const hash = async (v: string) => b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(v))));

function providerConfig(p: Provider, env: Env): Config | null {
  const configs: Record<Provider, Config> = {
    x: { authorize: "https://x.com/i/oauth2/authorize", token: "https://api.x.com/2/oauth2/token", clientId: env.X_OAUTH_CLIENT_ID, clientSecret: env.X_OAUTH_CLIENT_SECRET, scope: "tweet.read users.read offline.access", pkce: true },
    youtube: { authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", clientId: env.YOUTUBE_OAUTH_CLIENT_ID, clientSecret: env.YOUTUBE_OAUTH_CLIENT_SECRET, scope: "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/userinfo.profile", pkce: true },
    instagram: { authorize: "https://www.facebook.com/v22.0/dialog/oauth", token: "https://graph.facebook.com/v22.0/oauth/access_token", clientId: env.META_APP_ID, clientSecret: env.META_APP_SECRET, scope: "instagram_basic,instagram_manage_insights,pages_show_list,pages_read_engagement", pkce: false },
    facebook: { authorize: "https://www.facebook.com/v22.0/dialog/oauth", token: "https://graph.facebook.com/v22.0/oauth/access_token", clientId: env.META_APP_ID, clientSecret: env.META_APP_SECRET, scope: "pages_show_list,pages_read_engagement,pages_read_user_content", pkce: false },
    tiktok: { authorize: "https://www.tiktok.com/v2/auth/authorize/", token: "https://open.tiktokapis.com/v2/oauth/token/", clientId: env.TIKTOK_CLIENT_KEY, clientSecret: env.TIKTOK_CLIENT_SECRET, scope: "user.info.basic,video.list", pkce: false }
  };
  const config = configs[p];
  return config.clientId && config.clientSecret ? config : null;
}

async function encryptionKey(env: Env, usages: KeyUsage[]) {
  if (!env.DISCOVERY_TOKEN_ENCRYPTION_KEY) throw new Error("DISCOVERY_TOKEN_ENCRYPTION_KEY is not configured");
  let raw: Uint8Array;
  try { raw = Uint8Array.from(atob(env.DISCOVERY_TOKEN_ENCRYPTION_KEY), c => c.charCodeAt(0)); }
  catch { throw new Error("Token encryption key must be valid base64"); }
  if (raw.length !== 32) throw new Error("Token encryption key must be base64-encoded 32-byte key");
  return crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, false, usages);
}
async function seal(env: Env, value: string) {
  const key = await encryptionKey(env, ["encrypt"]), iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(value));
  return "v1." + b64(iv) + "." + b64(new Uint8Array(cipher));
}
async function sessionUser(req: Request, env: Env) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(req.headers.get("Authorization") ?? "");
  const cookie = (req.headers.get("Cookie") ?? "").split(";").map(x => x.trim()).find(x => x.startsWith("__Host-vyro_session="))?.slice(20) ?? "";
  const token = bearer?.[1] ?? cookie;
  if (!token) return null;
  const u = await env.DB.prepare("SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active'")
    .bind(await hash(token)).first<{ id: string; email: string }>();
  return u && env.ADMIN_EMAIL && u.email.toLowerCase() === env.ADMIN_EMAIL.trim().toLowerCase() ? u : null;
}
function callbackUrl(request: Request) { return new URL("/v1/admin/discovery/accounts/callback", request.url).toString(); }
function adminReturn(env: Env, request: Request, result: string, returnOrigin?: string) {
  const base = returnOrigin && /^https:\/\//i.test(returnOrigin) ? returnOrigin : (env.PUBLIC_APP_URL || request.url);
  return Response.redirect(new URL("/admin/discovery?connection=" + encodeURIComponent(result), base).toString(), 302);
}
function decodeTokenPayload(raw: Record<string, unknown>) {
  return raw.data && typeof raw.data === "object" ? raw.data as Record<string, unknown> : raw;
}

export async function handleDiscoveryAccounts(req: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/v1/admin/discovery/accounts/")) return null;
  const user = await sessionUser(req, env);
  if (!user) return fail("FORBIDDEN", "Administrator access is required.", 403);

  if (path === "/v1/admin/discovery/accounts/list" && req.method === "GET") {
    const rows = await env.DB.prepare("SELECT id,provider,provider_user_id,account_label,token_expires_at,scopes,status,connected_at,updated_at FROM discovery_provider_accounts WHERE owner_user_id=? ORDER BY provider")
      .bind(user.id).all();
    return json({ ok: true, accounts: rows.results });
  }

  if (path === "/v1/admin/discovery/accounts/connect" && req.method === "POST") {
    const origin = req.headers.get("Origin") ?? "";
    const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map(v => v.trim()).filter(Boolean);
    const isStagingPagesOrigin = /^https:\/\/[a-z0-9-]+\.vyro-staging\.pages\.dev$/i.test(origin);
    if (!origin || (!allowed.includes(origin) && !isStagingPagesOrigin)) return fail("ORIGIN_NOT_ALLOWED", "This app origin is not allowed.", 403);
    const input = await req.json().catch(() => null) as { provider?: string } | null;
    const provider = input?.provider as Provider;
    if (!["instagram", "facebook", "tiktok", "x", "youtube"].includes(provider)) return fail("INVALID_PROVIDER", "Unknown provider.");
    const config = providerConfig(provider, env);
    if (!config) return fail("PROVIDER_NOT_CONFIGURED", "Add this provider's OAuth client ID and secret as encrypted Worker secrets.", 503);

    const state = random(32), verifier = config.pkce ? random(48) : "";
    const challenge = config.pkce ? b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier)))) : "";
    const redirect = callbackUrl(req);
    await env.DB.prepare("INSERT INTO discovery_oauth_states(state_hash,owner_user_id,provider,code_verifier,redirect_uri,expires_at,return_origin) VALUES(?,?,?,?,?,datetime('now','+10 minutes'),?)")
      .bind(await hash(state), user.id, provider, verifier, redirect, origin).run();

    const target = new URL(config.authorize);
    target.searchParams.set("response_type", "code");
    target.searchParams.set("redirect_uri", redirect);
    target.searchParams.set("scope", config.scope);
    target.searchParams.set("state", state);
    if (provider === "tiktok") target.searchParams.set("client_key", config.clientId!);
    else target.searchParams.set("client_id", config.clientId!);
    if (provider === "youtube") target.searchParams.set("access_type", "offline");
    if (config.pkce) { target.searchParams.set("code_challenge", challenge); target.searchParams.set("code_challenge_method", "S256"); }
    return json({ ok: true, authorization_url: target.toString() });
  }

  if (path === "/v1/admin/discovery/accounts/callback" && req.method === "GET") {
    const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code") ?? "";
    if (!state || !code) return adminReturn(env, req, "cancelled");
    const record = await env.DB.prepare("SELECT state_hash,owner_user_id,provider,code_verifier,redirect_uri,return_origin FROM discovery_oauth_states WHERE state_hash=? AND expires_at>datetime('now')")
      .bind(await hash(state)).first<{ state_hash: string; owner_user_id: string; provider: Provider; code_verifier: string | null; redirect_uri: string; return_origin: string }>();
    if (!record) return adminReturn(env, req, "invalid_state");
    await env.DB.prepare("DELETE FROM discovery_oauth_states WHERE state_hash=?").bind(record.state_hash).run();
    const config = providerConfig(record.provider, env);
    if (!config) return adminReturn(env, req, "provider_not_configured");

    let response: Response;
    if (record.provider === "instagram" || record.provider === "facebook") {
      const tokenUrl = new URL(config.token);
      tokenUrl.searchParams.set("client_id", config.clientId!);
      tokenUrl.searchParams.set("client_secret", config.clientSecret!);
      tokenUrl.searchParams.set("redirect_uri", record.redirect_uri);
      tokenUrl.searchParams.set("code", code);
      response = await fetch(tokenUrl, { signal: AbortSignal.timeout(15000) });
    } else {
      const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: record.redirect_uri });
      const headers = new Headers({ "content-type": "application/x-www-form-urlencoded", accept: "application/json" });
      if (record.provider === "x") headers.set("authorization", "Basic " + btoa(config.clientId + ":" + config.clientSecret));
      if (record.provider === "x") body.set("code_verifier", record.code_verifier ?? "");
      if (record.provider === "youtube") { body.set("client_id", config.clientId!); body.set("client_secret", config.clientSecret!); body.set("code_verifier", record.code_verifier ?? ""); }
      if (record.provider === "tiktok") { body.set("client_key", config.clientId!); body.set("client_secret", config.clientSecret!); }
      response = await fetch(config.token, { method: "POST", headers, body, signal: AbortSignal.timeout(15000) });
    }
    if (!response.ok) return adminReturn(env, req, "token_exchange_failed", record.return_origin);
    const rawPayload = await response.json() as Record<string, unknown>;
    const payload = decodeTokenPayload(rawPayload);
    const access = String(payload.access_token ?? "");
    if (!access) return adminReturn(env, req, "missing_token", record.return_origin);

    const encryptedAccess = await seal(env, access);
    const encryptedRefresh = typeof payload.refresh_token === "string" ? await seal(env, payload.refresh_token) : null;
    let providerId = String(payload.user_id ?? payload.open_id ?? "");
    let label = String(payload.display_name ?? payload.name ?? (record.provider + " account")).slice(0, 100);
    if (record.provider === "youtube") {
      const identity = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { Authorization: "Bearer " + access }, signal: AbortSignal.timeout(12000) });
      if (!identity.ok) return adminReturn(env, req, "identity_lookup_failed", record.return_origin);
      const identityData = await identity.json() as { items?: Array<{ id?: string; snippet?: { title?: string } }> };
      const channel = identityData.items?.[0];
      if (!channel?.id) return adminReturn(env, req, "youtube_channel_not_found", record.return_origin);
      providerId = channel.id; label = String(channel.snippet?.title ?? "YouTube channel").slice(0, 100);
    }
    const expires = Number(payload.expires_in ?? 0);
    await env.DB.prepare("INSERT INTO discovery_provider_accounts(id,owner_user_id,provider,provider_user_id,account_label,access_token_ciphertext,refresh_token_ciphertext,token_expires_at,scopes,status) VALUES(?,?,?,?,?,?,?,?,?,'connected') ON CONFLICT(owner_user_id,provider,provider_user_id) DO UPDATE SET account_label=excluded.account_label,access_token_ciphertext=excluded.access_token_ciphertext,refresh_token_ciphertext=excluded.refresh_token_ciphertext,token_expires_at=excluded.token_expires_at,scopes=excluded.scopes,status='connected',updated_at=datetime('now')")
      .bind(crypto.randomUUID(), record.owner_user_id, record.provider, providerId || null, label, encryptedAccess, encryptedRefresh, expires ? new Date(Date.now() + expires * 1000).toISOString() : null, String(payload.scope ?? config.scope)).run();
    return adminReturn(env, req, "connected", record.return_origin);
  }

  if (path === "/v1/admin/discovery/accounts/disconnect" && req.method === "POST") {
    const body = await req.json().catch(() => null) as { id?: string } | null;
    if (!body?.id) return fail("INVALID_ACCOUNT", "Account ID is required.");
    await env.DB.prepare("DELETE FROM discovery_provider_accounts WHERE id=? AND owner_user_id=?").bind(body.id, user.id).run();
    return json({ ok: true, disconnected: true });
  }
  return fail("NOT_FOUND", "Account connection route not found.", 404);
}
