import { cleanupExpiredAuthAttempts, handleAuth } from "./auth";
import { handleSocial } from "./social";
import { handleModeration } from "./moderation";
import { runModerationBatch, runReportInvestigationBatch, runAppealReviewBatch } from "./moderation-bot";
import { handleStorageAccounts } from "./storage-accounts";
import { handleAdmin } from "./admin";
import { handleDiscovery } from "./discovery";
import { handleDiscoveryAccounts } from "./discovery-accounts";
import { cleanupAccentCoachSessions, handleAccentCoach } from "./accent-coach";

export interface Env {
  DB: D1Database;
  MEDIA?: R2Bucket;
  HF_NAMESPACE?: string;
  HF_BUCKET?: string;
  HF_ACCESS_KEY_ID?: string;
  HF_SECRET_ACCESS_KEY?: string;
  STORAGE_CREDENTIALS_KEY?: string;
  ADMIN_EMAIL?: string;
  APP_ENV: string;
  ALLOWED_ORIGINS: string;
  AUTH_PEPPER?: string;
  CALLS_AUTH_SECRET?: string;
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
  ACCENT_COACH_AGENT_READY?: string;
  ACCENT_COACH_AGENT_NAME?: string;
  GOOGLE_CLIENT_ID?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  PUBLIC_APP_URL?: string;
  CISS_REVIEWER_EMAILS?: string;
  AI?: Ai;
  X_BEARER_TOKEN?: string;
  REDDIT_CLIENT_ID?: string;
  REDDIT_CLIENT_SECRET?: string;
  REDDIT_USER_AGENT?: string;
  INSTAGRAM_ACCESS_TOKEN?: string;
  INSTAGRAM_USER_ID?: string;
  FACEBOOK_ACCESS_TOKEN?: string;
  TIKTOK_ACCESS_TOKEN?: string;
  DISCOVERY_TOKEN_ENCRYPTION_KEY?: string;
  X_OAUTH_CLIENT_ID?: string;
  X_OAUTH_CLIENT_SECRET?: string;
  REDDIT_OAUTH_CLIENT_ID?: string;
  REDDIT_OAUTH_CLIENT_SECRET?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
}

const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });

function corsHeaders(request: Request, env: Env): Headers {
  const headers = new Headers();
  const origin = request.headers.get("Origin");
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  // Cloudflare Pages gives each deployment a unique subdomain
  // (for example: <deployment-id>.vyro-staging.pages.dev). Allow only
  // HTTPS origins belonging to this staging Pages project, in addition
  // to the explicitly configured origins above.
  const isVyroPagesDeployment =
    env.APP_ENV === "staging" && !!origin && /^https:\/\/[a-z0-9-]+\.vyro-staging\.pages\.dev$/i.test(origin);
  if (origin && (allowed.includes(origin) || isVyroPagesDeployment)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  headers.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type,Authorization");
  headers.set("Access-Control-Max-Age", "600");
  return headers;
}

function withSecurity(response: Response, cors: Headers): Response {
  const headers = new Headers(response.headers);
  cors.forEach((value, key) => headers.set(key, value));
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") {
      return withSecurity(new Response(null, { status: 204 }), cors);
    }

    const url = new URL(request.url);
    let response: Response;
    try {
      const accentCoachResponse = await handleAccentCoach(request, env, url);
      if (accentCoachResponse) return withSecurity(accentCoachResponse, cors);
      const accountResponse = await handleDiscoveryAccounts(request, env, url);
      if (accountResponse) return withSecurity(accountResponse, cors);
      const discoveryResponse = await handleDiscovery(request, env, url);
      if (discoveryResponse) return withSecurity(discoveryResponse, cors);
      const moderationResponse = await handleModeration(request, env, url);
      if (moderationResponse) return withSecurity(moderationResponse, cors);
      const adminResponse = await handleAdmin(request, env, url);
      if (adminResponse) return withSecurity(adminResponse, cors);
      const storageResponse = await handleStorageAccounts(request, env, url);
      if (storageResponse) return withSecurity(storageResponse, cors);
      const authResponse = await handleAuth(request, env, url);
      if (authResponse) return withSecurity(authResponse, cors);
      const socialResponse = await handleSocial(request, env, url);
      if (socialResponse) return withSecurity(socialResponse, cors);
    } catch {
      response = json({ error: { code: "INTERNAL_ERROR", message: "The request could not be completed." } }, 500);
      return withSecurity(response, cors);
    }

    if (url.pathname === "/v1/health" && request.method === "GET") {
      response = json({ ok: true, service: "vyro-api", environment: env.APP_ENV, version: "v1" });
    } else if (url.pathname === "/v1/ready" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1").first();
        response = json({ ok: true, database: "connected" });
      } catch {
        response = json({ ok: false, database: "unavailable" }, 503);
      }
    } else {
      response = json({ error: { code: "NOT_FOUND", message: "Route not found" } }, 404);
    }

    return withSecurity(response, cors);
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(Promise.allSettled([runModerationBatch(env, 5), runReportInvestigationBatch(env, 5), runAppealReviewBatch(env, 5), cleanupExpiredAuthAttempts(env), cleanupAccentCoachSessions(env)]));
  },
};
