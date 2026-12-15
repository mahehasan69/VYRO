import type { Env } from "./index";

const encoder = new TextEncoder();
const REGION = "us-east-1";
const SERVICE = "s3";
const HF_PREFIX = "hf:";
const HF_ACCOUNT_PREFIX = "hfa:";

export type HfCredentials = { namespace: string; bucket: string; accessKeyId: string; secretAccessKey: string };
type MediaObject = { body: ReadableStream<Uint8Array>; size: number; httpEtag: string };
type MediaHead = { size: number; httpEtag: string };

function hfConfigured(env: Env): boolean {
  return Boolean(env.HF_NAMESPACE && env.HF_BUCKET && env.HF_ACCESS_KEY_ID && env.HF_SECRET_ACCESS_KEY);
}

export function hasMediaStorage(env: Env): boolean {
  return hfConfigured(env) || Boolean(env.MEDIA);
}

function hex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(view).map((value) => value.toString(16).padStart(2, "0")).join("");
}

function asArrayBuffer(value: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy.buffer;
}

async function sha256(value: string | Uint8Array): Promise<string> {
  const data = typeof value === "string" ? encoder.encode(value) : asArrayBuffer(value);
  return hex(await crypto.subtle.digest("SHA-256", data));
}

async function hmac(key: ArrayBuffer | Uint8Array, value: string): Promise<ArrayBuffer> {
  const rawKey = key instanceof Uint8Array ? asArrayBuffer(key) : key;
  const imported = await crypto.subtle.importKey("raw", rawKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", imported, encoder.encode(value));
}

function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase());
}

function objectUrl(credentials: HfCredentials, key: string): URL {
  const path = [credentials.bucket.trim(), ...key.split("/")].map(awsEncode).join("/");
  return new URL("https://" + credentials.namespace.trim().toLowerCase() + ".s3.hf.co/" + path);
}

async function signedRequest(credentials: HfCredentials, method: string, key: string, body?: Uint8Array, contentType?: string, range?: string): Promise<Response> {
  const url = objectUrl(credentials, key);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = await sha256(body ?? new Uint8Array());
  const headers: Record<string, string> = { "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  if (contentType) headers["content-type"] = contentType;
  if (range) headers.Range = range;
  const canonicalHeaderNames = [...(contentType ? ["content-type"] : []), "host", "x-amz-content-sha256", "x-amz-date"].sort();
  // SigV4 canonical headers are newline-separated, with exactly one
  // newline before SignedHeaders in the canonical request. Do not leave a
  // trailing newline here: canonicalRequest.join("\n") supplies it.
  const canonicalHeaders = canonicalHeaderNames.map((name) => {
    const value = name === "host" ? url.host : headers[name];
    return name + ":" + String(value).trim().replace(/\s+/g, " ");
  }).join("\n");
  const signedHeaders = canonicalHeaderNames.join(";");
  const canonicalRequest = [method, url.pathname, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = date + "/" + REGION + "/" + SERVICE + "/aws4_request";
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256(canonicalRequest)].join("\n");
  const dateKey = await hmac(encoder.encode("AWS4" + credentials.secretAccessKey), date);
  const regionKey = await hmac(dateKey, REGION);
  const serviceKey = await hmac(regionKey, SERVICE);
  const signingKey = await hmac(serviceKey, "aws4_request");
  const signature = hex(await hmac(signingKey, stringToSign));
  headers.Authorization = "AWS4-HMAC-SHA256 Credential=" + credentials.accessKeyId + "/" + scope +
    ", SignedHeaders=" + signedHeaders + ", Signature=" + signature;
  return fetch(url.toString(), { method, headers, ...(body ? { body: body as unknown as BodyInit } : {}), redirect: "follow" });
}

function legacyCredentials(env: Env): HfCredentials {
  if (!hfConfigured(env)) throw new Error("Hugging Face Storage Buckets are not configured.");
  return { namespace: env.HF_NAMESPACE!, bucket: env.HF_BUCKET!, accessKeyId: env.HF_ACCESS_KEY_ID!, secretAccessKey: env.HF_SECRET_ACCESS_KEY! };
}

async function accountCredentials(env: Env, accountId: string): Promise<HfCredentials> {
  const row = await env.DB.prepare("SELECT namespace,bucket,access_key_ciphertext,secret_key_ciphertext FROM storage_accounts WHERE id=?")
    .bind(accountId).first<{ namespace: string; bucket: string; access_key_ciphertext: string; secret_key_ciphertext: string }>();
  if (!row || !env.STORAGE_CREDENTIALS_KEY) throw new Error("The linked storage account is unavailable.");
  const rawKey = Uint8Array.from(atob(env.STORAGE_CREDENTIALS_KEY), (c) => c.charCodeAt(0));
  if (rawKey.byteLength !== 32) throw new Error("Storage credential encryption is not configured correctly.");
  const key = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["decrypt"]);
  const open = async (value: string) => {
    const [ivText, dataText] = value.split(".");
    const iv = Uint8Array.from(atob(ivText), (c) => c.charCodeAt(0));
    const data = Uint8Array.from(atob(dataText), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data));
  };
  const [accessKeyId, secretAccessKey] = await Promise.all([open(row.access_key_ciphertext), open(row.secret_key_ciphertext)]);
  return { namespace: row.namespace, bucket: row.bucket, accessKeyId, secretAccessKey };
}

function parseAccountKey(key: string): { accountId: string; objectKey: string } | null {
  if (!key.startsWith(HF_ACCOUNT_PREFIX)) return null;
  const rest = key.slice(HF_ACCOUNT_PREFIX.length);
  const split = rest.indexOf(":");
  if (split < 1) return null;
  return { accountId: rest.slice(0, split), objectKey: rest.slice(split + 1) };
}

function isLegacyHfKey(key: string): boolean { return key.startsWith(HF_PREFIX); }

export async function putMedia(env: Env, key: string, bytes: Uint8Array, contentType: string, ownerId?: string): Promise<string> {
  if (ownerId) {
    const account = await env.DB.prepare("SELECT id FROM storage_accounts WHERE user_id=? AND is_default=1 LIMIT 1")
      .bind(ownerId).first<{ id: string }>();
    if (account) {
      const credentials = await accountCredentials(env, account.id);
      const response = await signedRequest(credentials, "PUT", key, bytes, contentType);
      if (!response.ok) throw new Error("Hugging Face media upload failed (" + response.status + ").");
      return HF_ACCOUNT_PREFIX + account.id + ":" + key;
    }
  }
  if (hfConfigured(env)) {
    const response = await signedRequest(legacyCredentials(env), "PUT", key, bytes, contentType);
    if (!response.ok) throw new Error("Hugging Face media upload failed (" + response.status + ").");
    return HF_PREFIX + key;
  }
  if (!env.MEDIA) throw new Error("Media storage is not configured.");
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType, cacheControl: "private, max-age=300" } });
  return key;
}

export async function getMedia(env: Env, key: string, range?: { offset: number; length: number }): Promise<MediaObject | null> {
  const linked = parseAccountKey(key);
  if (linked) {
    const rangeHeader = range ? "bytes=" + range.offset + "-" + (range.offset + range.length - 1) : undefined;
    const response = await signedRequest(await accountCredentials(env, linked.accountId), "GET", linked.objectKey, undefined, undefined, rangeHeader);
    if (response.status === 404) return null;
    if (!response.ok || !response.body) throw new Error("Hugging Face media download failed (" + response.status + ").");
    return { body: response.body, size: Number(response.headers.get("content-length") || 0), httpEtag: (response.headers.get("etag") || "").replace(/^W\//, "").replace(/^"|"$/g, "") };
  }
  if (isLegacyHfKey(key)) {
    const rangeHeader = range ? "bytes=" + range.offset + "-" + (range.offset + range.length - 1) : undefined;
    const response = await signedRequest(legacyCredentials(env), "GET", key.slice(HF_PREFIX.length), undefined, undefined, rangeHeader);
    if (response.status === 404) return null;
    if (!response.ok || !response.body) throw new Error("Hugging Face media download failed (" + response.status + ").");
    return { body: response.body, size: Number(response.headers.get("content-length") || 0), httpEtag: (response.headers.get("etag") || "").replace(/^W\//, "").replace(/^"|"$/g, "") };
  }
  if (!env.MEDIA) throw new Error("Media storage is not configured.");
  return await env.MEDIA.get(key, range ? { range: { offset: range.offset, length: range.length } } : undefined);
}

export async function headMedia(env: Env, key: string): Promise<MediaHead | null> {
  const linked = parseAccountKey(key);
  const response = linked
    ? await signedRequest(await accountCredentials(env, linked.accountId), "HEAD", linked.objectKey)
    : isLegacyHfKey(key) ? await signedRequest(legacyCredentials(env), "HEAD", key.slice(HF_PREFIX.length)) : null;
  if (response) {
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Hugging Face media check failed (" + response.status + ").");
    return { size: Number(response.headers.get("content-length") || 0), httpEtag: (response.headers.get("etag") || "").replace(/^W\//, "").replace(/^"|"$/g, "") };
  }
  if (!env.MEDIA) throw new Error("Media storage is not configured.");
  return await env.MEDIA.head(key);
}

export async function deleteMedia(env: Env, key: string): Promise<void> {
  const linked = parseAccountKey(key);
  if (linked || isLegacyHfKey(key)) {
    const credentials = linked ? await accountCredentials(env, linked.accountId) : legacyCredentials(env);
    const objectKey = linked ? linked.objectKey : key.slice(HF_PREFIX.length);
    const response = await signedRequest(credentials, "DELETE", objectKey);
    if (!response.ok && response.status !== 404) throw new Error("Hugging Face media deletion failed (" + response.status + ").");
    return;
  }
  if (!env.MEDIA) throw new Error("Media storage is not configured.");
  await env.MEDIA.delete(key);
}


async function storageResponseError(response: Response, operation: string): Promise<Error> {
  let body = "";
  try { body = await response.text(); } catch { /* response body unavailable */ }
  const readTag = (name: string) => {
    const match = new RegExp("<" + name + ">([\\s\\S]*?)</" + name + ">", "i").exec(body);
    return match?.[1]?.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/\\s+/g, " ").trim().slice(0, 240) || "";
  };
  const code = readTag("Code");
  const message = readTag("Message");
  const requestId = readTag("RequestId") || readTag("RequestID");
  const detail = [operation + " failed (HTTP " + response.status + (code ? ", " + code : "") + ").",
    message, requestId ? "Request ID: " + requestId : ""].filter(Boolean).join(" ");
  return new Error(detail);
}

/** Verify bucket write/read access with an isolated temporary object. */
export async function verifyHfStorage(credentials: HfCredentials): Promise<{ write: true; read: true; cleanup: true }> {
  const key = ".tiazentalk/connection-check/" + crypto.randomUUID() + ".txt";
  const marker = "tiazentalk-storage-check:" + crypto.randomUUID();
  const bytes = encoder.encode(marker);
  let uploaded = false;
  let failure: unknown = null;
  try {
    const put = await signedRequest(credentials, "PUT", key, bytes, "text/plain; charset=utf-8");
    if (!put.ok) throw await storageResponseError(put, "Bucket write check");
    uploaded = true;
    const get = await signedRequest(credentials, "GET", key);
    if (!get.ok) throw await storageResponseError(get, "Bucket read check");
    if (await get.text() !== marker) throw new Error("Bucket read check returned unexpected test data.");
  } catch (error) { failure = error; }
  if (uploaded) {
    try {
      const remove = await signedRequest(credentials, "DELETE", key);
      if (!remove.ok && remove.status !== 404) throw await storageResponseError(remove, "Bucket cleanup");
    } catch {
      throw new Error("Connection test could not clean up its temporary test file. Check bucket delete permission before using this storage account.");
    }
  }
  if (failure) throw failure instanceof Error ? failure : new Error("Hugging Face storage verification failed.");
  return { write: true, read: true, cleanup: true };
}

export async function verifyAccountStorage(env: Env, accountId: string): Promise<{ write: true; read: true; cleanup: true }> {
  return verifyHfStorage(await accountCredentials(env, accountId));
}
