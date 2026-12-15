import type { Env } from "./index";

const encoder = new TextEncoder();
const REGION = "us-east-1";
const SERVICE = "s3";
const HF_PREFIX = "hf:";
const HF_ACCOUNT_PREFIX = "hfa:";
type HfCredentials = { namespace: string; bucket: string; accessKeyId: string; secretAccessKey: string };

type MediaObject = {
  body: ReadableStream<Uint8Array>;
  size: number;
  httpEtag: string;
};

type MediaHead = {
  size: number;
  httpEtag: string;
};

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

function objectUrl(env: Env, key: string): URL {
  const namespace = env.HF_NAMESPACE!.trim().toLowerCase();
  const bucket = env.HF_BUCKET!.trim();
  const path = [bucket, ...key.split("/")].map(awsEncode).join("/");
  return new URL("https://" + namespace + ".s3.hf.co/" + path);
}

async function signedRequest(env: Env, method: string, key: string, body?: Uint8Array, contentType?: string, range?: string): Promise<Response> {
  if (!hfConfigured(env)) throw new Error("Hugging Face Storage Buckets are not configured.");
  const url = objectUrl(env, key);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = await sha256(body ?? new Uint8Array());
  const headers: Record<string, string> = {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (contentType) headers["content-type"] = contentType;
  if (range) headers.Range = range;

  const canonicalHeaderNames = ["host", ...(contentType ? ["content-type"] : []), "x-amz-content-sha256", "x-amz-date"];
  const canonicalHeaders = canonicalHeaderNames.map((name) => {
    const value = name === "host" ? url.host : headers[name];
    return name + ":" + String(value).trim().replace(/\s+/g, " ") + "\n";
  }).join("");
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

  return fetch(url.toString(), {
    method,
    headers,
    ...(body ? { body: body as unknown as BodyInit } : {}),
    redirect: "follow",
  });
}

function isHfKey(key: string): boolean {
  return key.startsWith(HF_PREFIX);
}

function hfKey(key: string): string {
  return key.slice(HF_PREFIX.length);
}

export async function putMedia(env: Env, key: string, bytes: Uint8Array, contentType: string): Promise<string> {
  if (hfConfigured(env)) {
    const response = await signedRequest(env, "PUT", key, bytes, contentType);
    if (!response.ok) throw new Error("Hugging Face media upload failed (" + response.status + ").");
    return HF_PREFIX + key;
  }
  if (!env.MEDIA) throw new Error("Media storage is not configured.");
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType, cacheControl: "private, max-age=300" } });
  return key;
}

export async function getMedia(env: Env, key: string, range?: { offset: number; length: number }): Promise<MediaObject | null> {
  if (isHfKey(key)) {
    const rangeHeader = range ? "bytes=" + range.offset + "-" + (range.offset + range.length - 1) : undefined;
    const response = await signedRequest(env, "GET", hfKey(key), undefined, undefined, rangeHeader);
    if (response.status === 404) return null;
    if (!response.ok || !response.body) throw new Error("Hugging Face media download failed (" + response.status + ").");
    return {
      body: response.body,
      size: Number(response.headers.get("content-length") || 0),
      httpEtag: (response.headers.get("etag") || "").replace(/^W\//, "").replace(/^"|"$/g, ""),
    };
  }
  if (!env.MEDIA) throw new Error("Media storage is not configured.");
  return await env.MEDIA.get(key, range ? { range: { offset: range.offset, length: range.length } } : undefined);
}

export async function headMedia(env: Env, key: string): Promise<MediaHead | null> {
  if (isHfKey(key)) {
    const response = await signedRequest(env, "HEAD", hfKey(key));
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Hugging Face media check failed (" + response.status + ").");
    return {
      size: Number(response.headers.get("content-length") || 0),
      httpEtag: (response.headers.get("etag") || "").replace(/^W\//, "").replace(/^"|"$/g, ""),
    };
  }
  if (!env.MEDIA) throw new Error("Media storage is not configured.");
  return await env.MEDIA.head(key);
}

export async function deleteMedia(env: Env, key: string): Promise<void> {
  if (isHfKey(key)) {
    const response = await signedRequest(env, "DELETE", hfKey(key));
    if (!response.ok && response.status !== 404) throw new Error("Hugging Face media deletion failed (" + response.status + ").");
    return;
  }
  if (!env.MEDIA) throw new Error("Media storage is not configured.");
  await env.MEDIA.delete(key);
}
