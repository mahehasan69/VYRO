import type { Env } from "./index";
import { verifyAccountStorage } from "./media-storage";

const enc = new TextEncoder();
function validEndpoint(value: string): boolean {
  try { const url = new URL(value); return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash; }
  catch { return false; }
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const fail = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
const digest = async (value: string) => {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value)));
  return b64(bytes).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
};

async function currentUser(request: Request, env: Env) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(request.headers.get("Authorization") ?? "");
  const cookie = (request.headers.get("Cookie") ?? "").split(";").map((part) => part.trim())
    .find((part) => part.startsWith("__Host-vyro_session="))?.slice("__Host-vyro_session=".length) ?? "";
  const token = bearer?.[1] ?? (/^[A-Za-z0-9_-]{30,100}$/.test(cookie) ? cookie : null);
  if (!token) return null;
  return env.DB.prepare("SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active'")
    .bind(await digest(token)).first<{ id: string }>();
}

async function encryptionKey(env: Env): Promise<CryptoKey> {
  if (!env.STORAGE_CREDENTIALS_KEY) throw new Error("Storage credential encryption is not configured.");
  const raw = unb64(env.STORAGE_CREDENTIALS_KEY);
  if (raw.byteLength !== 32) throw new Error("Storage credential encryption key must be 32 bytes, base64 encoded.");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function seal(value: string, key: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(value));
  return b64(iv) + "." + b64(new Uint8Array(encrypted));
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const raw = await request.text();
  if (raw.length > 12000) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

export async function handleStorageAccounts(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/storage/")) return null;
  const user = await currentUser(request, env);
  if (!user) return fail("UNAUTHENTICATED", "Sign in to manage storage accounts.", 401);

  if (url.pathname === "/v1/storage/accounts" && request.method === "GET") {
    const rows = await env.DB.prepare("SELECT id,provider,label,namespace,endpoint_url,bucket,is_default,created_at,connection_verified_at FROM storage_accounts WHERE user_id=? ORDER BY is_default DESC,created_at ASC")
      .bind(user.id).all();
    return json({ ok: true, accounts: rows.results });
  }

  if (url.pathname === "/v1/storage/accounts" && request.method === "POST") {
    const body = await readBody(request);
    if (!body) return fail("INVALID_BODY", "Send valid storage account details.", 400);
    const namespace = typeof body.namespace === "string" ? body.namespace.trim().toLowerCase() : "";
    const endpointUrl = typeof body.endpointUrl === "string" ? body.endpointUrl.trim() : "";
    const bucket = typeof body.bucket === "string" ? body.bucket.trim() : "";
    const accessKey = typeof body.accessKeyId === "string" ? body.accessKeyId.trim() : "";
    const secretKey = typeof body.secretAccessKey === "string" ? body.secretAccessKey.trim() : "";
    const label = typeof body.label === "string" ? body.label.trim().slice(0, 48) : "Hugging Face";
    if (!/^[a-z0-9][a-z0-9-]{1,38}$/.test(namespace)) return fail("INVALID_NAMESPACE", "Enter a valid Hugging Face username or organization.", 400);
    if (!validEndpoint(endpointUrl)) return fail("INVALID_ENDPOINT", "Enter a valid HTTPS S3 endpoint URL without a path, query, or credentials.", 400);
    if (!validEndpoint(endpointUrl)) return fail("INVALID_ENDPOINT", "Enter a valid HTTPS S3 endpoint URL without a path, query, or credentials.", 400);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,95}$/.test(bucket)) return fail("INVALID_BUCKET", "Enter a valid storage bucket name.", 400);
    if (accessKey.length < 8 || accessKey.length > 256 || secretKey.length < 16 || secretKey.length > 512) return fail("INVALID_CREDENTIALS", "The S3 access key or secret is invalid.", 400);
    if (!label) return fail("INVALID_LABEL", "Give this storage connection a name.", 400);
    const exists = await env.DB.prepare("SELECT id FROM storage_accounts WHERE user_id=? AND provider='huggingface' AND endpoint_url=? AND bucket=?")
      .bind(user.id, endpointUrl, bucket).first<{ id: string }>();
    if (exists) return fail("ACCOUNT_EXISTS", "This bucket is already connected to your account.", 409);
    let key: CryptoKey;
    try { key = await encryptionKey(env); } catch { return fail("STORAGE_SETUP_REQUIRED", "Storage credential encryption has not been configured by the platform administrator.", 503); }
    const [accessCipher, secretCipher] = await Promise.all([seal(accessKey, key), seal(secretKey, key)]);
    const id = crypto.randomUUID();
    const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM storage_accounts WHERE user_id=?").bind(user.id).first<{ count: number }>();
    const isDefault = count?.count ? 0 : 1;
    await env.DB.prepare("INSERT INTO storage_accounts(id,user_id,provider,label,namespace,endpoint_url,bucket,access_key_ciphertext,secret_key_ciphertext,is_default) VALUES(?,?,'huggingface',?,?,?,?,?,?,?)")
      .bind(id, user.id, label, namespace, endpointUrl, bucket, accessCipher, secretCipher, isDefault).run();
    return json({ ok: true, account: { id, provider: "huggingface", label, namespace, endpoint_url: endpointUrl, bucket, is_default: isDefault, connection_status: "saved_unverified" } }, 201);
  }

  const editMatch = /^\/v1\/storage\/accounts\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (editMatch && request.method === "PATCH") {
    const accountId = editMatch[1];
    const body = await readBody(request);
    if (!body) return fail("INVALID_BODY", "Send valid storage account details.", 400);
    const current = await env.DB.prepare("SELECT label,namespace,endpoint_url,bucket FROM storage_accounts WHERE id=? AND user_id=?").bind(accountId, user.id).first<{ label: string; namespace: string; endpoint_url: string; bucket: string }>();
    if (!current) return fail("NOT_FOUND", "Storage account not found.", 404);
    const label = typeof body.label === "string" ? body.label.trim().slice(0, 48) : current.label;
    const namespace = typeof body.namespace === "string" ? body.namespace.trim().toLowerCase() : current.namespace;
    const endpointUrl = typeof body.endpointUrl === "string" ? body.endpointUrl.trim() : current.endpoint_url;
    const bucket = typeof body.bucket === "string" ? body.bucket.trim() : current.bucket;
    const accessKey = typeof body.accessKeyId === "string" ? body.accessKeyId.trim() : "";
    const secretKey = typeof body.secretAccessKey === "string" ? body.secretAccessKey.trim() : "";
    if (!label) return fail("INVALID_LABEL", "Give this storage connection a name.", 400);
    if (!/^[a-z0-9][a-z0-9-]{1,38}$/.test(namespace)) return fail("INVALID_NAMESPACE", "Enter a valid Hugging Face username or organization.", 400);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,95}$/.test(bucket)) return fail("INVALID_BUCKET", "Enter a valid storage bucket name.", 400);
    if ((accessKey && (accessKey.length < 8 || accessKey.length > 256)) || (secretKey && (secretKey.length < 16 || secretKey.length > 512))) return fail("INVALID_CREDENTIALS", "The S3 access key or secret is invalid.", 400);
    const duplicate = await env.DB.prepare("SELECT id FROM storage_accounts WHERE user_id=? AND provider=? AND endpoint_url=? AND bucket=? AND id<>?").bind(user.id, "huggingface", endpointUrl, bucket, accountId).first<{ id: string }>();
    if (duplicate) return fail("ACCOUNT_EXISTS", "Another connection already uses this bucket.", 409);
    const fields = ["label=?", "namespace=?", "endpoint_url=?", "bucket=?", "connection_verified_at=NULL", "updated_at=datetime(?)"];
    const values: unknown[] = [label, namespace, endpointUrl, bucket, "now"];
    if (accessKey || secretKey) {
      if (!accessKey || !secretKey) return fail("INVALID_CREDENTIALS", "Enter both keys, or leave both blank to keep the saved credentials.", 400);
      let key: CryptoKey;
      try { key = await encryptionKey(env); } catch { return fail("STORAGE_SETUP_REQUIRED", "Storage credential encryption is not configured.", 503); }
      const [accessCipher, secretCipher] = await Promise.all([seal(accessKey, key), seal(secretKey, key)]);
      fields.push("access_key_ciphertext=?", "secret_key_ciphertext=?"); values.push(accessCipher, secretCipher);
    }
    values.push(accountId, user.id);
    await env.DB.prepare("UPDATE storage_accounts SET " + fields.join(",") + " WHERE id=? AND user_id=?").bind(...values).run();
    return json({ ok: true, updated: true, account: { id: accountId, label, namespace, endpoint_url: endpointUrl, bucket, connection_status: "saved_unverified" } });
  }
  const testMatch = /^\/v1\/storage\/accounts\/([0-9a-f-]{36})\/test$/.exec(url.pathname);
  if (testMatch && request.method === "POST") {
    const accountId = testMatch[1];
    const account = await env.DB.prepare("SELECT id FROM storage_accounts WHERE id=? AND user_id=?")
      .bind(accountId, user.id).first<{ id: string }>();
    if (!account) return fail("NOT_FOUND", "Storage account not found.", 404);
    try {
      const checks = await verifyAccountStorage(env, accountId);
      const checkedAt = new Date().toISOString();
      await env.DB.prepare("UPDATE storage_accounts SET connection_verified_at=?,updated_at=datetime('now') WHERE id=? AND user_id=?")
        .bind(checkedAt, accountId, user.id).run();
      return json({ ok: true, verified: true, checks, checked_at: checkedAt });
    } catch (error) {
      return fail("STORAGE_TEST_FAILED", error instanceof Error ? error.message : "Hugging Face storage verification failed.", 502);
    }
  }

  const defaultMatch = /^\/v1\/storage\/accounts\/([0-9a-f-]{36})\/default$/.exec(url.pathname);
  if (defaultMatch && request.method === "POST") {
    const accountId = defaultMatch[1];
    const account = await env.DB.prepare("SELECT id FROM storage_accounts WHERE id=? AND user_id=?").bind(accountId, user.id).first<{ id: string }>();
    if (!account) return fail("NOT_FOUND", "Storage account not found.", 404);
    await env.DB.batch([
      env.DB.prepare("UPDATE storage_accounts SET is_default=0,updated_at=datetime('now') WHERE user_id=?").bind(user.id),
      env.DB.prepare("UPDATE storage_accounts SET is_default=1,updated_at=datetime('now') WHERE id=? AND user_id=?").bind(accountId, user.id),
    ]);
    return json({ ok: true, default_account_id: accountId });
  }

  const accountMatch = /^\/v1\/storage\/accounts\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (accountMatch && request.method === "DELETE") {
    const accountId = accountMatch[1];
    const account = await env.DB.prepare("SELECT id,is_default FROM storage_accounts WHERE id=? AND user_id=?").bind(accountId, user.id).first<{ id: string; is_default: number }>();
    if (!account) return fail("NOT_FOUND", "Storage account not found.", 404);
    const used = await env.DB.prepare("SELECT id FROM media_assets WHERE object_key LIKE ? OR thumbnail_object_key LIKE ? LIMIT 1")
      .bind("hfa:" + accountId + ":%", "hfa:" + accountId + ":%").first<{ id: string }>();
    if (used) return fail("ACCOUNT_IN_USE", "This account still stores media. Move its files before disconnecting it.", 409);
    await env.DB.prepare("DELETE FROM storage_accounts WHERE id=? AND user_id=?").bind(accountId, user.id).run();
    if (account.is_default) {
      const next = await env.DB.prepare("SELECT id FROM storage_accounts WHERE user_id=? ORDER BY created_at ASC LIMIT 1").bind(user.id).first<{ id: string }>();
      if (next) await env.DB.prepare("UPDATE storage_accounts SET is_default=1,updated_at=datetime('now') WHERE id=? AND user_id=?").bind(next.id, user.id).run();
    }
    return json({ ok: true, disconnected: true });
  }

  return fail("NOT_FOUND", "Storage route not found.", 404);
}
