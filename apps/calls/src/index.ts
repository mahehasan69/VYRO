import { DurableObject } from "cloudflare:workers";

interface Env {
  DB: D1Database;
  CALL_ROOMS: DurableObjectNamespace<CallRoom>;
  ALLOWED_ORIGINS: string;
  APP_ENV: string;
  CALLS_AUTH_SECRET?: string;
}

type AuthUser = { id: string; email: string; username: string };
type CallKind = "voice" | "video";
type SignalAttachment = { userId: string; callId: string; username: string };

const encoder = new TextEncoder();
const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
const fail = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const sha256 = async (value: string) => base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
const randomToken = () => { const bytes = new Uint8Array(32); crypto.getRandomValues(bytes); return base64url(bytes); };

function cors(request: Request, env: Env): Headers {
  const headers = new Headers();
  const origin = request.headers.get("Origin");
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean);
  const isStagingPagesOrigin = env.APP_ENV === "staging" && /^https:\/\/[a-z0-9-]+\.vyro-staging\.pages\.dev$/i.test(origin || "");
  if (origin && (allowed.includes(origin) || isStagingPagesOrigin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set("Vary", "Origin");
  }
  headers.set("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Authorization,Content-Type");
  headers.set("Access-Control-Max-Age", "600");
  return headers;
}
function secure(response: Response, headers: Headers): Response {
  const next = new Headers(response.headers);
  headers.forEach((value, key) => next.set(key, value));
  next.set("Cache-Control", "no-store");
  next.set("X-Content-Type-Options", "nosniff");
  next.set("Referrer-Policy", "no-referrer");
  return new Response(response.body, { status: response.status, headers: next });
}
async function authenticate(request: Request, env: Env): Promise<AuthUser | null> {
  const match = /^Bearer ([A-Za-z0-9_.-]{100,2048})$/.exec(request.headers.get("Authorization") || "");
  if (!match || !env.CALLS_AUTH_SECRET || env.CALLS_AUTH_SECRET.length < 32) return null;
  const parts = match[1].split(".");
  if (parts.length !== 3) return null;
  try {
    const decode = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)), ch => ch.charCodeAt(0));
    const header = JSON.parse(new TextDecoder().decode(decode(parts[0]))) as { alg?: string; typ?: string };
    const claims = JSON.parse(new TextDecoder().decode(decode(parts[1]))) as { sub?: string; sid?: string; aud?: string; scope?: string; exp?: number };
    if (header.alg !== "HS256" || claims.aud !== "tiazentalk-calls" || claims.scope !== "call:connect" ||
        !claims.sub || !claims.sid || !claims.exp || claims.exp <= Math.floor(Date.now() / 1000)) return null;
    const key = await crypto.subtle.importKey("raw", encoder.encode(env.CALLS_AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("HMAC", key, decode(parts[2]), encoder.encode(parts[0] + "." + parts[1]));
    if (!valid) return null;
    return env.DB.prepare(`
      SELECT u.id,u.email,p.username
      FROM sessions s JOIN users u ON u.id=s.user_id
      JOIN profiles p ON p.user_id=u.id
      WHERE s.id=? AND s.user_id=? AND s.revoked_at IS NULL
        AND julianday(s.expires_at)>julianday('now') AND u.status='active'
    `).bind(claims.sid, claims.sub).first<AuthUser>();
  } catch { return null; }
}
async function callParticipant(env: Env, callId: string, userId: string) {
  return env.DB.prepare("SELECT 1 AS allowed FROM call_participants WHERE call_id=? AND user_id=?")
    .bind(callId, userId).first<{ allowed: number }>();
}
async function parseBody(request: Request) {
  if (Number(request.headers.get("content-length") || 0) > 8000) return null;
  try {
    const value = await request.json() as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

export class CallRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    for (const socket of ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SignalAttachment | null;
      if (!attachment) socket.close(4401, "Session expired");
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/end" && request.method === "POST") {
      for (const socket of this.ctx.getWebSockets()) {
        try { socket.send(JSON.stringify({ type: "call-ended" })); } catch { /* stale socket */ }
        try { socket.close(1000, "Call ended"); } catch { /* stale socket */ }
      }
      return json({ ok: true });
    }
    if (url.pathname === "/init" && request.method === "POST") {
      const callId = url.searchParams.get("callId") || "";
      if (!/^[0-9a-f-]{36}$/.test(callId)) return fail("INVALID_CALL", "Invalid call room.", 400);
      await this.ctx.storage.put("callId", callId);
      await this.ctx.storage.setAlarm(Date.now() + 45_000);
      return json({ ok: true });
    }
    if (url.pathname === "/ringing" && request.method === "POST") {
      const callId = url.searchParams.get("callId") || "";
      const userId = url.searchParams.get("userId") || "";
      if (!/^[0-9a-f-]{36}$/.test(callId) || !userId) return fail("INVALID_CALL", "Invalid incoming call.", 400);
      const call = await this.env.DB.prepare("SELECT initiator_id,status FROM calls WHERE id=?").bind(callId).first<{initiator_id:string;status:string}>();
      if (!call || call.status !== "ringing") return json({ok:false});
      const invited = await this.env.DB.prepare("SELECT 1 AS ok FROM call_participants WHERE call_id=? AND user_id=? AND status='invited'").bind(callId,userId).first();
      if (!invited) return fail("FORBIDDEN", "Not an invited participant.", 403);
      await this.ctx.storage.put("recipientRinging:"+userId,true);
      for (const socket of this.ctx.getWebSockets()) {
        const peer = socket.deserializeAttachment() as SignalAttachment | null;
        if (peer?.userId === call.initiator_id) {
          try { socket.send(JSON.stringify({type:"recipient-ringing",userId})); } catch { /* stale socket */ }
        }
      }
      return json({ok:true});
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("WebSocket upgrade required", { status: 426 });
    const ticket = url.searchParams.get("ticket") || "";
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(ticket)) return new Response("Invalid call ticket", { status: 401 });
    const callState = await this.env.DB.prepare("SELECT status FROM calls WHERE id=?").bind(url.searchParams.get("callId") || "").first<{ status: string }>();
    if (!callState || !["ringing", "active"].includes(callState.status)) return new Response("Call is no longer available", { status: 410 });
    const ticketRow = await this.env.DB.prepare(`
      UPDATE call_tickets SET consumed_at=datetime('now')
      WHERE token_hash=? AND call_id=? AND consumed_at IS NULL
        AND julianday(expires_at)>julianday('now')
      RETURNING user_id
    `).bind(await sha256(ticket), url.searchParams.get("callId") || "").first<{ user_id: string }>();
    if (!ticketRow) return new Response("Call ticket expired or already used", { status: 401 });
    const callId = url.searchParams.get("callId") || "";
    const participant = await callParticipant(this.env, callId, ticketRow.user_id);
    if (!participant) return new Response("Not a call participant", { status: 403 });
    const profile = await this.env.DB.prepare("SELECT username FROM profiles WHERE user_id=?").bind(ticketRow.user_id).first<{ username: string }>();
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.ctx.acceptWebSocket(server);
    const attachment: SignalAttachment = { userId: ticketRow.user_id, callId, username: profile?.username || "member" };
    server.serializeAttachment(attachment);
    server.send(JSON.stringify({ type: "connected", userId: attachment.userId }));
    const callOwner = await this.env.DB.prepare("SELECT initiator_id FROM calls WHERE id=?").bind(callId).first<{initiator_id:string}>();
    if (callOwner?.initiator_id === attachment.userId) {
      const invited = await this.env.DB.prepare("SELECT user_id FROM call_participants WHERE call_id=? AND status='invited'").bind(callId).all<{user_id:string}>();
      for (const recipient of invited.results) {
        if (await this.ctx.storage.get<boolean>("recipientRinging:"+recipient.user_id)) {
          server.send(JSON.stringify({type:"recipient-ringing",userId:recipient.user_id}));
        }
      }
    }
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === server) continue;
      peer.send(JSON.stringify({ type: "peer-joined", userId: attachment.userId, username: attachment.username }));
      const peerInfo = peer.deserializeAttachment() as SignalAttachment | null;
      server.send(JSON.stringify({ type: "peer-joined", userId: peerInfo?.userId, username: peerInfo?.username }));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    const callId = await this.ctx.storage.get<string>("callId");
    if (!callId) return;
    await this.env.DB.batch([
      this.env.DB.prepare("UPDATE calls SET status='missed',ended_at=COALESCE(ended_at,datetime('now')) WHERE id=? AND status='ringing'").bind(callId),
      this.env.DB.prepare("UPDATE call_participants SET status='missed',left_at=datetime('now') WHERE call_id=? AND status IN ('invited','ringing') AND EXISTS(SELECT 1 FROM calls WHERE id=? AND status IN ('active','missed','ended'))").bind(callId, callId)
    ]);
    await this.env.DB.prepare("UPDATE direct_messages SET body=? WHERE body LIKE ?")
      .bind("[call-event:"+callId+"] Call · Missed","[call-event:"+callId+"]%").run();
    const state = await this.env.DB.prepare("SELECT status FROM calls WHERE id=?").bind(callId).first<{ status: string }>();
    if (state?.status === "missed") {
      for (const socket of this.ctx.getWebSockets()) {
        try { socket.send(JSON.stringify({ type: "call-ended" })); } catch { /* stale socket */ }
        try { socket.close(1000, "No answer"); } catch { /* stale socket */ }
      }
    }
  }

  async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer) {
    const attachment = socket.deserializeAttachment() as SignalAttachment | null;
    if (!attachment || typeof raw !== "string" || raw.length > 65536) {
      socket.close(4400, "Invalid signaling message");
      return;
    }
    let message: Record<string, unknown>;
    try { message = JSON.parse(raw); } catch { socket.close(4400, "Invalid signaling payload"); return; }
    const allowed = new Set(["offer", "answer", "ice-candidate", "media-state"]);
    if (typeof message.type !== "string" || !allowed.has(message.type)) return;
    const payload = JSON.stringify({ ...message, from: attachment.userId });
    const targetId = typeof message.to === "string" ? message.to : "";
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === socket) continue;
      const peerAttachment = peer.deserializeAttachment() as SignalAttachment | null;
      if (targetId && peerAttachment?.userId !== targetId) continue;
      try { peer.send(payload); } catch { /* A disconnected peer is removed by the runtime. */ }
    }
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string) {
    const attachment = socket.deserializeAttachment() as SignalAttachment | null;
    if (attachment) {
      for (const peer of this.ctx.getWebSockets()) {
        if (peer !== socket) {
          try { peer.send(JSON.stringify({ type: "peer-left", userId: attachment.userId })); } catch { /* ignore */ }
        }
      }
    }
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) socket.close(code, reason);
    else socket.close();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const headers = cors(request, env);
    if (request.method === "OPTIONS") return secure(new Response(null, { status: 204 }), headers);
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return secure(json({ ok: true, service: "tiazentalk-calls", environment: env.APP_ENV }), headers);

    // WebSocket tickets are single-use and short-lived. The ticket, not a reusable
    // account token, is placed in the WebSocket URL.
    const signalMatch = /^\/v1\/calls\/([0-9a-f-]{36})\/signal$/.exec(url.pathname);
    if (signalMatch && request.method === "GET" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const callId = signalMatch[1];
      const stub = env.CALL_ROOMS.getByName(callId);
      const target = new URL("https://call-room.internal/connect");
      target.searchParams.set("callId", callId);
      target.searchParams.set("ticket", url.searchParams.get("ticket") || "");
      const origin = request.headers.get("Origin");
      const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean);
      const isStagingPagesOrigin = env.APP_ENV === "staging" && /^https:\/\/[a-z0-9-]+\.vyro-staging\.pages\.dev$/i.test(origin || "");
      if (origin && !allowed.includes(origin) && !isStagingPagesOrigin) return secure(fail("ORIGIN_NOT_ALLOWED", "This app origin is not allowed.", 403), headers);
      return await stub.fetch(new Request(target, { method: "GET", headers: request.headers }));
    }

    const user = await authenticate(request, env);
    if (!user) return secure(fail("UNAUTHENTICATED", "Sign in to continue.", 401), headers);

    if (url.pathname === "/v1/calls" && request.method === "POST") {
      const body = await parseBody(request);
      const kind = body?.kind;
      if (kind !== "voice" && kind !== "video") return secure(fail("INVALID_INPUT", "Choose voice or video calling.", 400), headers);
      const raw = Array.isArray(body?.participants) ? body!.participants : [];
      const usernames = [...new Set(raw.filter((v): v is string => typeof v === "string").map(v => v.trim().replace(/^@/, "").toLowerCase()).filter(v => /^[a-z0-9_]{3,24}$/.test(v)))];
      if (!usernames.length || usernames.length > 7) return secure(fail("INVALID_PARTICIPANTS", "A call needs 1–7 other participants.", 400), headers);
      const placeholders = usernames.map(() => "?").join(",");
      const targets = await env.DB.prepare(`SELECT user_id,username FROM profiles WHERE discoverable=1 AND username IN (${placeholders})`).bind(...usernames).all<{ user_id: string; username: string }>();
      if (targets.results.length !== usernames.length || targets.results.some(x => x.user_id === user.id)) return secure(fail("NOT_FOUND", "One or more participants could not be found.", 404), headers);
      const ids = targets.results.map(x => x.user_id);
      const blocked = await env.DB.prepare(`SELECT 1 AS blocked FROM blocks WHERE (blocker_id=? AND blocked_id IN (${ids.map(() => "?").join(",")})) OR (blocked_id=? AND blocker_id IN (${ids.map(() => "?").join(",")})) LIMIT 1`)
        .bind(user.id, ...ids, user.id, ...ids).first();
      if (blocked) return secure(fail("CALL_NOT_ALLOWED", "A call cannot include an account blocked by either side.", 403), headers);
      const callId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO calls(id,initiator_id,kind,status) VALUES(?,?,?,'ringing')").bind(callId, user.id, kind),
        env.DB.prepare("INSERT INTO call_participants(call_id,user_id,status,joined_at) VALUES(?,?,'accepted',datetime('now'))").bind(callId, user.id),
        ...ids.map(id => env.DB.prepare("INSERT INTO call_participants(call_id,user_id,status) VALUES(?,?,'invited')").bind(callId, id))
      ]); 
      // Add a call event to each one-to-one chat so both people can see the call in their message history.
      for (const recipientId of ids) {
        const [userA,userB] = user.id < recipientId ? [user.id,recipientId] : [recipientId,user.id];
        await env.DB.prepare("INSERT OR IGNORE INTO conversations(id,user_a,user_b) VALUES(?,?,?)").bind(crypto.randomUUID(),userA,userB).run();
        const conversation = await env.DB.prepare("SELECT id FROM conversations WHERE user_a=? AND user_b=?").bind(userA,userB).first<{id:string}>();
        if (conversation) {
          await env.DB.prepare("INSERT INTO direct_messages(id,conversation_id,sender_id,body) VALUES(?,?,?,?)")
            .bind(crypto.randomUUID(),conversation.id,user.id,"[call-event:"+callId+"] "+(kind==="video"?"Video call":"Voice call")+" · Calling…").run();
          await env.DB.prepare("UPDATE conversations SET updated_at=datetime('now') WHERE id=?").bind(conversation.id).run();
        }
      }
      const room = env.CALL_ROOMS.getByName(callId);
      const initUrl = new URL("https://call-room.internal/init");
      initUrl.searchParams.set("callId", callId);
      await room.fetch(initUrl, { method: "POST" });
      return secure(json({ ok: true, call: { id: callId, kind, status: "ringing", participants: [user, ...targets.results.map(x => ({ id: x.user_id, username: x.username }))] } }, 201), headers);
    }

    const match = /^\/v1\/calls\/([0-9a-f-]{36})(?:\/(ticket|status))?$/.exec(url.pathname);
    if (match) {
      const callId = match[1], action = match[2] || "";
      if (!(await callParticipant(env, callId, user.id))) return secure(fail("NOT_FOUND", "Call not found.", 404), headers);
      if (!action && request.method === "GET") {
        const call = await env.DB.prepare("SELECT id,kind,status,created_at,started_at,ended_at FROM calls WHERE id=?").bind(callId).first();
        const participants = await env.DB.prepare("SELECT cp.user_id,cp.status,p.username,p.display_name FROM call_participants cp JOIN profiles p ON p.user_id=cp.user_id WHERE cp.call_id=?").bind(callId).all();
        return secure(json({ ok: true, call, participants: participants.results }), headers);
      }
      if (action === "ticket" && request.method === "POST") {
        const callState = await env.DB.prepare("SELECT status FROM calls WHERE id=?").bind(callId).first<{ status: string }>();
        if (!callState || !["ringing", "active"].includes(callState.status)) return secure(fail("CALL_ENDED", "This call is no longer available.", 410), headers);
        const ticket = randomToken();
        await env.DB.prepare("DELETE FROM call_tickets WHERE call_id=? AND julianday(expires_at)<=julianday('now')").bind(callId).run();
        await env.DB.prepare("INSERT INTO call_tickets(token_hash,call_id,user_id,expires_at) VALUES(?,?,?,datetime('now','+60 seconds'))")
          .bind(await sha256(ticket), callId, user.id).run();
        return secure(json({ ok: true, ticket, expiresIn: 60 }), headers);
      }
      if (action === "status" && request.method === "POST") {
        const body = await parseBody(request), status = body?.status;
        if (!["accepted", "declined", "left", "ended"].includes(String(status))) return secure(fail("INVALID_STATUS", "Unsupported call status.", 400), headers);
        const callOwner = await env.DB.prepare("SELECT initiator_id FROM calls WHERE id=?").bind(callId).first<{ initiator_id: string }>();
        if (status === "ended" && callOwner?.initiator_id !== user.id) return secure(fail("FORBIDDEN", "Only the call initiator can end the call for everyone.", 403), headers);
        const participantStatus = status === "ended" ? "left" : String(status);
        await env.DB.prepare("UPDATE call_participants SET status=?,joined_at=CASE WHEN ?='accepted' THEN COALESCE(joined_at,datetime('now')) ELSE joined_at END,left_at=CASE WHEN ? IN ('left','declined') THEN datetime('now') ELSE left_at END WHERE call_id=? AND user_id=?")
          .bind(participantStatus, participantStatus, participantStatus, callId, user.id).run();
        const callInfo = await env.DB.prepare("SELECT kind FROM calls WHERE id=?").bind(callId).first<{kind:string}>();
        const eventLabel = status === "accepted" ? "Connected" : status === "declined" ? "Declined" : status === "missed" ? "Missed" : status === "ended" || status === "left" ? "Ended" : status === "ringing" ? "Calling…" : status;
        const eventBody = "[call-event:"+callId+"] "+(callInfo?.kind==="video"?"Video call":"Voice call")+" · "+eventLabel;
        await env.DB.prepare("UPDATE direct_messages SET body=? WHERE body LIKE ?").bind(eventBody,"[call-event:"+callId+"]%").run();
        if (status === "accepted") await env.DB.prepare("UPDATE calls SET status='active',started_at=COALESCE(started_at,datetime('now')) WHERE id=? AND status='ringing'").bind(callId).run();
        if (status === "ended") {
          await env.DB.prepare("UPDATE calls SET status='ended',ended_at=COALESCE(ended_at,datetime('now')) WHERE id=?").bind(callId).run();
          const room = env.CALL_ROOMS.getByName(callId);
          await room.fetch("https://call-room.internal/end", { method: "POST" });
        }
        if (status === "left") {
          const active = await env.DB.prepare("SELECT COUNT(*) AS n FROM call_participants WHERE call_id=? AND status='accepted'").bind(callId).first<{ n: number }>();
          if ((active?.n || 0) <= 1) {
            await env.DB.prepare("UPDATE calls SET status='ended',ended_at=COALESCE(ended_at,datetime('now')) WHERE id=? AND status='active'").bind(callId).run();
            const room = env.CALL_ROOMS.getByName(callId);
            await room.fetch("https://call-room.internal/end", { method: "POST" });
          }
        }
        if (status === "declined") {
          const remaining = await env.DB.prepare("SELECT COUNT(*) AS n FROM call_participants WHERE call_id=? AND user_id<>? AND status IN ('invited','ringing')").bind(callId, user.id).first<{ n: number }>();
          if ((remaining?.n || 0) === 0) {
            await env.DB.prepare("UPDATE calls SET status='declined',ended_at=datetime('now') WHERE id=? AND status='ringing'").bind(callId).run();
            const room = env.CALL_ROOMS.getByName(callId);
            await room.fetch("https://call-room.internal/end", { method: "POST" });
          }
        }
        return secure(json({ ok: true }), headers);
      }
    }
    if (url.pathname === "/v1/calls/incoming" && request.method === "GET") {
      const rows = await env.DB.prepare(`
        SELECT c.id,c.kind,c.status,c.created_at,
          initiator.username AS caller_username,
          initiator.display_name AS caller_display_name
        FROM calls c
        JOIN call_participants mine ON mine.call_id=c.id AND mine.user_id=?
        JOIN profiles initiator ON initiator.user_id=c.initiator_id
        WHERE mine.status='invited' AND c.status IN ('ringing','active')
          AND c.created_at>datetime('now','-45 seconds')
        ORDER BY c.created_at DESC LIMIT 10
      `).bind(user.id).all<{id:string;kind:string;status:string}>();
      // Only mark ringing after the recipient's signed-in app polls for incoming calls.
      await Promise.all(rows.results.map(async call => {
        const ack = await env.CALL_ROOMS.getByName(call.id)
          .fetch("https://call-room.internal/ringing?callId="+encodeURIComponent(call.id)+"&userId="+encodeURIComponent(user.id), {method:"POST"})
          .catch(()=>new Response(null,{status:503}));
        if (ack.ok) {
          const kindLabel = call.kind === "video" ? "Video call" : "Voice call";
          await env.DB.prepare("UPDATE direct_messages SET body=? WHERE body LIKE ?")
            .bind("[call-event:"+call.id+"] "+kindLabel+" · Ringing…","[call-event:"+call.id+"]%").run();
        }
      }));
      return secure(json({ ok: true, calls: rows.results }), headers);
    }

    if (url.pathname === "/v1/calls/history" && request.method === "GET") {
      const rows = await env.DB.prepare(`
        SELECT c.id,c.kind,c.status,c.created_at,c.started_at,c.ended_at,
          (SELECT p.username FROM call_participants cp JOIN profiles p ON p.user_id=cp.user_id
           WHERE cp.call_id=c.id AND cp.user_id<>? LIMIT 1) AS other_username
        FROM calls c JOIN call_participants mine ON mine.call_id=c.id
        WHERE mine.user_id=? ORDER BY c.created_at DESC LIMIT 50
      `).bind(user.id, user.id).all();
      return secure(json({ ok: true, calls: rows.results }), headers);
    }
    return secure(fail("NOT_FOUND", "Route not found.", 404), headers);
  }
};
