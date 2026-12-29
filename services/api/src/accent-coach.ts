import type { Env } from "./index";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const enc = new TextEncoder();
const b64url = (value: Uint8Array) => btoa(String.fromCharCode(...value)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const encodeJson = (value: unknown) => b64url(enc.encode(JSON.stringify(value)));
const fail = (code: string, message: string, status: number) => json({ error: { code, message } }, status);

async function authenticate(request: Request, env: Env) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(request.headers.get("Authorization") ?? "");
  const cookie = (request.headers.get("Cookie") ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith("__Host-vyro_session="));
  const raw = bearer?.[1] ?? cookie?.slice("__Host-vyro_session=".length) ?? "";
  if (!/^[A-Za-z0-9_-]{30,100}$/.test(raw)) return null;
  const digest = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(raw))));
  return env.DB.prepare(`SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active'`)
    .bind(digest).first<{ id: string }>();
}

async function signLiveKitToken(payload: Record<string, unknown>, secret: string) {
  const header = encodeJson({ alg: "HS256", typ: "JWT" });
  const body = encodeJson(payload);
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(header + "." + body)));
  return header + "." + body + "." + b64url(signature);
}

async function createSession(request: Request, env: Env): Promise<Response> {
  const user = await authenticate(request, env);
  if (!user) return fail("UNAUTHENTICATED", "Sign in to start a private coaching session.", 401);
  if (!env.LIVEKIT_URL || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET || !env.LIVEKIT_AGENT_NAME) {
    return fail("VOICE_SERVICE_NOT_CONFIGURED", "The live voice service is not configured yet. No audio session was started.", 503);
  }
  const raw = await request.text();
  if (raw.length > 4096) return fail("INVALID_REQUEST", "Session request is too large.", 413);
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail("INVALID_REQUEST", "A valid session request is required.", 400);
    body = parsed as Record<string, unknown>;
  } catch { return fail("INVALID_REQUEST", "A valid session request is required.", 400); }

  if (body.consent !== true) return fail("CONSENT_REQUIRED", "Confirm that you understand this is an AI coaching session before continuing.", 400);
  const scenarios = new Set(["everyday", "interview", "story", "interests", "pronunciation"]);
  const scenario = typeof body.scenario === "string" && scenarios.has(body.scenario) ? body.scenario : "everyday";
  const duration = [5, 10, 15].includes(Number(body.durationMinutes)) ? Number(body.durationMinutes) : 10;

  // Count every session start, including sessions the user ends early, to prevent limit bypass.
  const recent = await env.DB.prepare(`SELECT COUNT(*) AS count FROM accent_coach_sessions
    WHERE user_id=? AND julianday(created_at)>julianday('now','-1 hour')`)
    .bind(user.id).first<{ count: number }>();
  if ((recent?.count ?? 0) >= 3) return fail("SESSION_LIMIT", "You have reached the current session-start limit. Try again later.", 429);

  const sessionId = crypto.randomUUID();
  const roomName = "accent-" + sessionId;
  // Avoid exposing an internal account identifier in the LiveKit participant list.
  const identity = "learner-" + crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const metadata = JSON.stringify({ sessionId, scenario, durationMinutes: duration, targetVariety: "general_american" });
  const claims = {
    iss: env.LIVEKIT_API_KEY,
    sub: identity,
    nbf: now - 5,
    exp: now + 300,
    video: { roomJoin: true, room: roomName, canPublish: true, canSubscribe: true, canPublishData: true },
    roomConfig: { agents: [{ agentName: env.LIVEKIT_AGENT_NAME, metadata }] },
  };
  const token = await signLiveKitToken(claims, env.LIVEKIT_API_SECRET);
  await env.DB.prepare(`INSERT INTO accent_coach_sessions(id,user_id,scenario,consent_at,status)
    VALUES(?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'created')`)
    .bind(sessionId, user.id, scenario).run();

  return json({
    sessionId,
    serverUrl: env.LIVEKIT_URL,
    participantToken: token,
    expiresInSeconds: 300,
    durationMinutes: duration,
    coach: { name: "Alex", disclosure: "AI speaking coach — not a human" },
  }, 201);
}

async function endSession(request: Request, env: Env, sessionId: string): Promise<Response> {
  const user = await authenticate(request, env);
  if (!user) return fail("UNAUTHENTICATED", "Sign in to end this coaching session.", 401);
  const result = await env.DB.prepare(`UPDATE accent_coach_sessions
    SET status='completed', ended_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id=? AND user_id=? AND status IN ('created','active')`)
    .bind(sessionId, user.id).run();
  if (!result.meta.changes) return fail("SESSION_NOT_FOUND", "The coaching session was not found or has already ended.", 404);
  return json({ ok: true, sessionId, status: "completed" });
}

export async function handleAccentCoach(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname === "/v1/accent-coach/sessions" && request.method === "POST") return createSession(request, env);
  const endMatch = /^\/v1\/accent-coach\/sessions\/([0-9a-f-]{36})\/end$/i.exec(url.pathname);
  if (endMatch && request.method === "POST") return endSession(request, env, endMatch[1]);
  return null;
}
