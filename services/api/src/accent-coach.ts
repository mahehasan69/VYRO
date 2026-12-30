import type { Env } from "./index";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const fail = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const encoder = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const sha256 = async (value: string) => b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));

function sessionCredential(request: Request): string | null {
  const bearer = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(request.headers.get("Authorization") ?? "");
  if (bearer) return bearer[1];
  const cookieName = "__Host-vyro_session=";
  const cookie = (request.headers.get("Cookie") ?? "").split(";").map(part => part.trim()).find(part => part.startsWith(cookieName));
  const value = cookie?.slice(cookieName.length) ?? "";
  return /^[A-Za-z0-9_-]{30,100}$/.test(value) ? value : null;
}

async function authenticatedUser(request: Request, env: Env): Promise<{ id: string } | null> {
  const credential = sessionCredential(request);
  if (!credential) return null;
  return env.DB.prepare(`
    SELECT u.id
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.revoked_at IS NULL
      AND julianday(s.expires_at) > julianday('now') AND u.status = 'active'
    LIMIT 1
  `).bind(await sha256(credential)).first<{ id: string }>();
}

function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get("Origin") ?? "";
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean);
  const stagingAllowed = env.APP_ENV === "staging"
    && /^https:\/\/[a-z0-9-]+\.vyro-staging\.pages\.dev$/i.test(origin);
  return !!origin && (allowed.includes(origin) || stagingAllowed);
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > 8192) return null;
  try {
    const raw = await request.text();
    if (raw.length > 8192) return null;
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

export async function createLiveKitAccessToken(input: {
  apiKey: string;
  apiSecret: string;
  identity: string;
  room: string;
  ttlSeconds?: number;
  nowSeconds?: number;
}): Promise<string> {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = Math.min(960, Math.max(60, input.ttlSeconds ?? 300));
  const header = b64url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(encoder.encode(JSON.stringify({
    iss: input.apiKey,
    sub: input.identity,
    iat: now,
    nbf: now - 5,
    exp: now + ttl,
    name: "TiazenTalk learner",
    video: {
      room: input.room,
      roomJoin: true,
      roomCreate: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    },
  })));
  const signingInput = header + "." + payload;
  const key = await crypto.subtle.importKey("raw", encoder.encode(input.apiSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput)));
  return signingInput + "." + b64url(signature);
}


export async function createRoomAdminToken(apiKey: string, apiSecret: string, room: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(encoder.encode(JSON.stringify({
    iss: apiKey,
    sub: "tiazentalk-accent-coach-api",
    iat: now,
    nbf: now - 5,
    exp: now + 60,
    video: { room, roomAdmin: true },
  })));
  const signingInput = header + "." + payload;
  const key = await crypto.subtle.importKey("raw", encoder.encode(apiSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput)));
  return signingInput + "." + b64url(signature);
}


export async function createRoomDeleteToken(apiKey: string, apiSecret: string, room: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(encoder.encode(JSON.stringify({
    iss: apiKey,
    sub: "tiazentalk-accent-coach-api",
    iat: now,
    nbf: now - 5,
    exp: now + 60,
    video: { room, roomCreate: true },
  })));
  const signingInput = header + "." + payload;
  const key = await crypto.subtle.importKey("raw", encoder.encode(apiSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput)));
  return signingInput + "." + b64url(signature);
}

async function deleteLiveKitRoom(env: Env, room: string): Promise<void> {
  if (!env.LIVEKIT_URL || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET) return;
  const baseUrl = env.LIVEKIT_URL.replace(/^wss:\/\//i, "https://").replace(/\/$/, "");
  const token = await createRoomDeleteToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, room);
  try {
    await fetch(baseUrl + "/twirp/livekit.RoomService/DeleteRoom", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ room }),
    });
  } catch {
    // The agent also deletes its room on disconnect or session expiry.
  }
}

async function dispatchCoachAgent(env: Env, room: string, scenario: string, sessionId: string, durationSeconds: number, conversationContext: Array<{ speaker: string; text: string }>): Promise<boolean> {
  if (!env.LIVEKIT_URL || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET) return false;
  const baseUrl = env.LIVEKIT_URL.replace(/^wss:\/\//i, "https://").replace(/\/$/, "");
  const token = await createRoomAdminToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, room);
  try {
    const response = await fetch(baseUrl + "/twirp/livekit.AgentDispatchService/CreateDispatch", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_name: env.ACCENT_COACH_AGENT_NAME || "tiazentalk-accent-coach",
        room,
        metadata: JSON.stringify({ session_id: sessionId, scenario, duration_seconds: durationSeconds, conversation_context: conversationContext }),
      }),
    });
    return response.ok;
  } catch { return false; }
}

export async function cleanupAccentCoachSessions(env: Env): Promise<void> {
  await env.DB.prepare(`
    UPDATE accent_coach_sessions
    SET status = 'expired', ended_at = COALESCE(ended_at, datetime('now'))
    WHERE id IN (
      SELECT id FROM accent_coach_sessions
      WHERE status = 'active' AND julianday(expires_at) <= julianday('now')
      ORDER BY expires_at LIMIT 200
    )
  `).run();
}

export async function handleAccentCoach(request: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;
  if (path === "/v1/accent-coach/status" && request.method === "GET") {
    const user = await authenticatedUser(request, env);
    if (!user) return fail("UNAUTHENTICATED", "Sign in to use Accent Coach.", 401);
    const configured = !!(env.LIVEKIT_URL && env.LIVEKIT_API_KEY && env.LIVEKIT_API_SECRET && env.LIVEKIT_API_SECRET.length >= 32 && env.LIVEKIT_URL.startsWith("wss://") && env.ACCENT_COACH_AGENT_READY === "true");
    return json({ ok: true, available: configured, provider: configured ? "livekit" : null,
      reason: configured ? null : "VOICE_AGENT_NOT_CONFIGURED" });
  }

  if (path === "/v1/accent-coach/sessions" && request.method === "POST") {
    if (!originAllowed(request, env)) return fail("ORIGIN_NOT_ALLOWED", "This app origin is not allowed.", 403);
    const user = await authenticatedUser(request, env);
    if (!user) return fail("UNAUTHENTICATED", "Sign in to start a practice session.", 401);

    if (!env.LIVEKIT_URL || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET || env.LIVEKIT_API_SECRET.length < 32 || !env.LIVEKIT_URL.startsWith("wss://") || env.ACCENT_COACH_AGENT_READY !== "true") {
      return fail("VOICE_AGENT_NOT_CONFIGURED", "The live voice coach is not configured yet. Your microphone will not be opened.", 503);
    }

    const body = await readBody(request);
    if (!body) return fail("INVALID_BODY", "Send a valid JSON object.", 400);
    if (body.consent !== true || body.consentVersion !== "accent-coach-consent-v2") {
      return fail("CONSENT_REQUIRED", "Review and accept the voice-session consent before continuing.", 400);
    }
    const scenario = typeof body.scenario === "string" ? body.scenario : "";
    const scenarios = ["everyday", "interview", "story", "interests", "pronunciation"];
    if (!scenarios.includes(scenario)) return fail("INVALID_SCENARIO", "Choose a supported practice scenario.", 400);
    const duration = Number(body.durationSeconds);
    if (![300, 600, 900].includes(duration)) return fail("INVALID_DURATION", "Choose a 5, 10, or 15 minute session.", 400);

    await cleanupAccentCoachSessions(env);
    const active = await env.DB.prepare(`
      SELECT id FROM accent_coach_sessions
      WHERE user_id = ? AND status = 'active' AND julianday(expires_at) > julianday('now') LIMIT 1
    `).bind(user.id).first();
    if (active) return fail("SESSION_ALREADY_ACTIVE", "End your current Accent Coach session before starting another.", 409);
    const concurrent = await env.DB.prepare(`
      SELECT COUNT(*) AS total FROM accent_coach_sessions
      WHERE status = 'active' AND julianday(expires_at) > julianday('now')
    `).first<{ total: number }>();
    if ((concurrent?.total ?? 0) >= 5) {
      return fail("CAPACITY_LIMIT", "All live coach rooms are currently in use. Please try again in a few minutes.", 429);
    }

    const id = crypto.randomUUID();
    const room = "accent-" + id.replace(/-/g, "");
    const expiresAt = new Date(Date.now() + duration * 1000).toISOString();
    const inserted = await env.DB.prepare(`
      INSERT INTO accent_coach_sessions
        (id, user_id, room_name, scenario, duration_limit_seconds, consent_version, expires_at)
      SELECT ?, ?, ?, ?, ?, 'accent-coach-consent-v2', ?
      WHERE (
        SELECT COUNT(*) FROM accent_coach_sessions
        WHERE status = 'active' AND julianday(expires_at) > julianday('now')
      ) < 5
      AND NOT EXISTS (
        SELECT 1 FROM accent_coach_sessions
        WHERE user_id = ? AND status = 'active' AND julianday(expires_at) > julianday('now')
      )
    `).bind(id, user.id, room, scenario, duration, expiresAt, user.id).run();
    if ((inserted.meta?.changes ?? 0) === 0) {
      return fail("CAPACITY_LIMIT", "A coach room is already active for your account or all live rooms are in use. Please try again shortly.", 429);
    }

    const prior = await env.DB.prepare(`
      SELECT t.speaker, t.body AS text
      FROM accent_coach_transcripts t
      JOIN accent_coach_sessions s ON s.id = t.session_id
      WHERE s.user_id = ?
      ORDER BY t.created_at DESC
      LIMIT 20
    `).bind(user.id).all<{ speaker: string; text: string }>();
    const conversationContext = (prior.results ?? []).reverse().map(item => ({
      speaker: item.speaker,
      text: String(item.text).slice(0, 700),
    }));

    try {
      const token = await createLiveKitAccessToken({
        apiKey: env.LIVEKIT_API_KEY,
        apiSecret: env.LIVEKIT_API_SECRET,
        identity: "learner-" + crypto.randomUUID(),
        room,
        ttlSeconds: duration + 60,
      });
      const dispatched = await dispatchCoachAgent(env, room, scenario, id, duration, conversationContext);
      if (!dispatched) {
        await env.DB.prepare("UPDATE accent_coach_sessions SET status='ended', ended_at=datetime('now') WHERE id=?").bind(id).run();
        await deleteLiveKitRoom(env, room);
        return fail("VOICE_AGENT_UNAVAILABLE", "Alex could not join the room. Please try again shortly.", 503);
      }
      return json({
        ok: true,
        session: { id, scenario, durationSeconds: duration, expiresAt },
        connection: { url: env.LIVEKIT_URL, token, tokenExpiresIn: duration + 60 },
        audioPolicy: { rawAudioStored: false, transcriptStored: false },
      }, 201);
    } catch {
      await env.DB.prepare("UPDATE accent_coach_sessions SET status='ended', ended_at=datetime('now') WHERE id=?").bind(id).run();
      return fail("VOICE_TOKEN_FAILED", "A secure voice connection could not be created.", 503);
    }
  }

  const historyMatch = path === "/v1/accent-coach/history" && request.method === "GET";
  if (historyMatch) {
    const user = await authenticatedUser(request, env);
    if (!user) return fail("UNAUTHENTICATED", "Sign in to view your coaching history.", 401);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
    const rows = await env.DB.prepare(`
      SELECT t.id, t.session_id AS sessionId, t.speaker, t.body AS text, t.created_at AS createdAt,
             s.scenario, s.created_at AS sessionCreatedAt
      FROM accent_coach_transcripts t
      JOIN accent_coach_sessions s ON s.id = t.session_id
      WHERE s.user_id = ?
      ORDER BY t.created_at DESC
      LIMIT ?
    `).bind(user.id, limit).all();
    return json({ ok: true, messages: (rows.results ?? []).reverse() });
  }

  if (path === "/v1/accent-coach/history" && request.method === "DELETE") {
    if (!originAllowed(request, env)) return fail("ORIGIN_NOT_ALLOWED", "This app origin is not allowed.", 403);
    const user = await authenticatedUser(request, env);
    if (!user) return fail("UNAUTHENTICATED", "Sign in to manage your coaching history.", 401);
    await env.DB.prepare(`
      DELETE FROM accent_coach_transcripts
      WHERE session_id IN (SELECT id FROM accent_coach_sessions WHERE user_id = ?)
    `).bind(user.id).run();
    return json({ ok: true, deleted: true });
  }

  const transcriptMatch = /^\/v1\/accent-coach\/sessions\/([0-9a-f-]{36})\/transcript$/.exec(path);
  if (transcriptMatch && request.method === "POST") {
    if (!originAllowed(request, env)) return fail("ORIGIN_NOT_ALLOWED", "This app origin is not allowed.", 403);
    const user = await authenticatedUser(request, env);
    if (!user) return fail("UNAUTHENTICATED", "Sign in to save your transcript.", 401);
    const session = await env.DB.prepare("SELECT id FROM accent_coach_sessions WHERE id = ? AND user_id = ?")
      .bind(transcriptMatch[1], user.id).first();
    if (!session) return fail("SESSION_NOT_FOUND", "This practice session was not found.", 404);
    const body = await readBody(request);
    if (!body || !Array.isArray(body.messages) || body.messages.length > 30) {
      return fail("INVALID_TRANSCRIPT", "Send up to 30 transcript messages per request.", 400);
    }
    const valid = body.messages.filter((item): item is Record<string, unknown> =>
      !!item && typeof item === "object" && !Array.isArray(item)
      && typeof item.id === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(item.id)
      && (item.speaker === "user" || item.speaker === "agent")
      && typeof item.text === "string" && item.text.trim().length > 0 && item.text.length <= 4000
    );
    for (const item of valid) {
      await env.DB.prepare(`
        INSERT INTO accent_coach_transcripts (id, session_id, speaker, body)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `).bind(item.id, transcriptMatch[1], item.speaker, String(item.text).trim()).run();
    }
    return json({ ok: true, saved: valid.length });
  }

  const endMatch = /^\/v1\/accent-coach\/sessions\/([0-9a-f-]{36})\/end$/.exec(path);
  if (endMatch && request.method === "POST") {
    if (!originAllowed(request, env)) return fail("ORIGIN_NOT_ALLOWED", "This app origin is not allowed.", 403);
    const user = await authenticatedUser(request, env);
    if (!user) return fail("UNAUTHENTICATED", "Sign in to end this session.", 401);
    const session = await env.DB.prepare(`
      SELECT room_name FROM accent_coach_sessions
      WHERE id=? AND user_id=? AND status='active'
    `).bind(endMatch[1], user.id).first<{ room_name: string }>();
    if (!session) return fail("SESSION_NOT_FOUND", "The active session was not found.", 404);
    const result = await env.DB.prepare(`
      UPDATE accent_coach_sessions
      SET status='ended', ended_at=datetime('now')
      WHERE id=? AND user_id=? AND status='active'
    `).bind(endMatch[1], user.id).run();
    if ((result.meta?.changes ?? 0) === 0) return fail("SESSION_NOT_FOUND", "The active session was not found.", 404);
    await deleteLiveKitRoom(env, session.room_name);
    return json({ ok: true, sessionId: endMatch[1], status: "ended" });
  }
  return null;
}
