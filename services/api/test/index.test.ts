import { describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";
import { cleanupExpiredAuthAttempts } from "../src/auth";

const fakeEnv = (db: D1Database): Env => ({
  DB: db,
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
});

describe("VYRO API foundation", () => {
  it("accepts a first-party HttpOnly session cookie for the current user", async () => {
    const db = {
      prepare() {
        return {
          bind() { return this; },
          async first() { return { id: "user-1", email: "creator@example.com", email_verified_at: "2026-12-01", username: "creator", display_name: "Creator" }; },
        };
      },
    } as unknown as D1Database;
    const response = await worker.fetch(
      new Request("https://api.vyro.test/v1/auth/me", { headers: { Cookie: "__Host-vyro_session=" + "A".repeat(43) } }),
      fakeEnv(db),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, user: { id: "user-1" } });
    expect(response.headers.get("Set-Cookie")).toContain("SameSite=None");
    expect(response.headers.get("Set-Cookie")).toContain("Secure");
    expect(response.headers.get("Set-Cookie")).toContain("HttpOnly");
  });

  it("clears the browser session cookie when logging out", async () => {
    const db = {
      prepare() {
        return {
          bind() { return this; },
          async run() { return { meta: { changes: 1 } }; },
        };
      },
    } as unknown as D1Database;
    const response = await worker.fetch(
      new Request("https://api.vyro.test/v1/auth/logout", { method: "POST", headers: { Cookie: "__Host-vyro_session=" + "B".repeat(43) } }),
      fakeEnv(db),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toContain("__Host-vyro_session=; Max-Age=0");
    expect(response.headers.get("Set-Cookie")).toContain("HttpOnly");
  });

  it("returns versioned health status", async () => {
    const response = await worker.fetch(
      new Request("https://api.vyro.test/v1/health"),
      fakeEnv({} as D1Database),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, service: "vyro-api", version: "v1" });
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Permissions-Policy")).toBe("camera=(), microphone=(self), geolocation=()");
  });

  it("reports database readiness when D1 responds", async () => {
    const db = { prepare() { return { async first() { return { ok: 1 }; } }; } } as unknown as D1Database;
    const response = await worker.fetch(new Request("https://api.vyro.test/v1/ready"), fakeEnv(db));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, database: "connected" });
  });

  it("fails readiness when D1 is unavailable", async () => {
    const db = { prepare() { return { async first() { throw new Error("D1 unavailable"); } }; } } as unknown as D1Database;
    const response = await worker.fetch(new Request("https://api.vyro.test/v1/ready"), fakeEnv(db));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, database: "unavailable" });
  });

  it("allows only configured browser origins", async () => {
    const allowed = await worker.fetch(
      new Request("https://api.vyro.test/v1/health", { headers: { Origin: "http://localhost:5173" } }),
      fakeEnv({} as D1Database),
    );
    const denied = await worker.fetch(
      new Request("https://api.vyro.test/v1/health", { headers: { Origin: "https://attacker.test" } }),
      fakeEnv({} as D1Database),
    );
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
    expect(denied.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("allows the canonical TiazenTalk custom domain when explicitly configured", async () => {
    const env = fakeEnv({} as D1Database);
    env.ALLOWED_ORIGINS = "https://tiazentalk.cv,https://vyro-staging.pages.dev";
    const response = await worker.fetch(
      new Request("https://api.vyro.test/v1/health", {
        headers: { Origin: "https://tiazentalk.cv" },
      }),
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://tiazentalk.cv");
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(response.headers.get("Vary")).toBe("Origin");
  });

  it("answers credentialed custom-domain preflight without allowing an untrusted origin", async () => {
    const env = fakeEnv({} as D1Database);
    env.ALLOWED_ORIGINS = "https://tiazentalk.cv";
    const allowed = await worker.fetch(
      new Request("https://api.vyro.test/v1/auth/login", {
        method: "OPTIONS",
        headers: {
          Origin: "https://tiazentalk.cv",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type,authorization",
        },
      }),
      env,
    );
    const denied = await worker.fetch(
      new Request("https://api.vyro.test/v1/auth/login", {
        method: "OPTIONS",
        headers: { Origin: "https://not-tiazentalk.cv" },
      }),
      env,
    );
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe("https://tiazentalk.cv");
    expect(allowed.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(denied.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("fails closed when email auth is not configured", async () => {
    const response = await worker.fetch(
      new Request("https://api.vyro.test/v1/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "creator@example.com",
          password: "a-strong-password-123",
          username: "creator_123",
          displayName: "Creator",
        }),
      }),
      fakeEnv({} as D1Database),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "AUTH_NOT_CONFIGURED" } });
  });

  it("requires an authenticated session for private social features", async () => {
    for (const path of ["/v1/notifications", "/v1/conversations", "/v1/moderation/queue"]) {
      const response = await worker.fetch(
        new Request("https://api.vyro.test" + path),
        fakeEnv({} as D1Database),
      );
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
    }
  });

  it("returns a stable not-found envelope", async () => {
    const response = await worker.fetch(
      new Request("https://api.vyro.test/nope"),
      fakeEnv({} as D1Database),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
  });
});

describe("VYRO report moderation pipeline", () => {
  function makeSocialEnv(rateCount = 1) {
    const batched: Array<Array<{ sql: string; values: unknown[] }>> = [];
    const db = {
      prepare(sql: string) {
        let values: unknown[] = [];
        return {
          bind(...args: unknown[]) { values = args; return this; },
          async first() {
            if (sql.includes("FROM sessions s JOIN users")) return { id: "reporter-id", email: "reporter@example.com", username: "reporter", display_name: "Reporter", bio: "", avatar_asset_id: null, discoverable: 1 };
            if (sql.startsWith("INSERT INTO request_rate_limits")) return { request_count: rateCount };
            if (sql.startsWith("SELECT user_id FROM profiles")) return { user_id: "reported-user-id" };
            if ((sql.startsWith("SELECT p.id,p.author_id,p.visibility,p.status,p.community_id FROM posts") || sql.startsWith("SELECT p.id,p.author_id,p.visibility,p.status FROM posts"))) return { id: "00000000-0000-4000-8000-000000000001", author_id: "author-id", visibility: "public", status: "published" };
            if (sql.startsWith("SELECT EXISTS(SELECT 1 FROM blocks")) return { blocked: 0, follows: 0 };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
          sql,
          get values() { return values; }
        };
      },
      async batch(statements: Array<{ sql: string; values?: unknown[] }>) { batched.push(statements as Array<{sql:string;values:unknown[]}>); return []; }
    };
    return { env: { DB: db as unknown as D1Database, APP_ENV: "test", ALLOWED_ORIGINS: "", CISS_REVIEWER_EMAILS: "reviewer@example.com" } as Env, batched };
  }

  it("creates a moderation case together with every user report", async () => {
    const { env, batched } = makeSocialEnv();
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(new Request("https://api.vyro.test/v1/posts/00000000-0000-4000-8000-000000000001/report", {
      method: "POST",
      headers: { Authorization: "Bearer " + "a".repeat(40), "Content-Type": "application/json" },
      body: JSON.stringify({ category: "spam", details: "Repeated unwanted links" })
    }), env, new URL("https://api.vyro.test/v1/posts/00000000-0000-4000-8000-000000000001/report"));
    expect(response?.status).toBe(201);
    expect(batched).toHaveLength(1);
    expect(batched[0]).toHaveLength(3);
    expect(batched[0].some(statement => statement.sql.includes("INSERT INTO reports"))).toBe(true);
    expect(batched[0].some(statement => statement.sql.includes("INSERT INTO moderation_cases"))).toBe(true);
    expect(batched[0].some(statement => statement.sql.includes("INSERT INTO moderation_case_queue"))).toBe(true);
  });

  it("creates a moderation case for a reported profile", async () => {
    const { env, batched } = makeSocialEnv();
    const { handleSocial } = await import("../src/social");
    const url = new URL("https://api.vyro.test/v1/profiles/target/report");
    const response = await handleSocial(new Request(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + "a".repeat(40), "Content-Type": "application/json" },
      body: JSON.stringify({ category: "harassment", details: "Abusive profile content" })
    }), env, url);
    expect(response?.status).toBe(201);
    expect(batched).toHaveLength(1);
    expect(batched[0].some(statement => statement.sql.includes("INSERT INTO reports") && statement.values.includes("reported-user-id"))).toBe(true);
    expect(batched[0].some(statement => statement.sql.includes("INSERT INTO moderation_cases"))).toBe(true);
  });

  it("rejects report spam before inserting a report or moderation case", async () => {
    const { env, batched } = makeSocialEnv(6);
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(new Request("https://api.vyro.test/v1/posts/00000000-0000-4000-8000-000000000001/report", {
      method: "POST",
      headers: { Authorization: "Bearer " + "a".repeat(40), "Content-Type": "application/json" },
      body: JSON.stringify({ category: "spam", details: "Repeated unwanted links" })
    }), env, new URL("https://api.vyro.test/v1/posts/00000000-0000-4000-8000-000000000001/report"));
    expect(response?.status).toBe(429);
    expect(batched).toHaveLength(0);
  });
});


describe("VYRO social interactions", () => {
  const actor = { id: "actor-id", email: "actor@example.com", username: "actor", display_name: "Actor", bio: "", avatar_asset_id: null, discoverable: 1 };
  const postId = "00000000-0000-4000-8000-000000000001";
  const commentId = "00000000-0000-4000-8000-000000000002";
  function interactionEnv(options: { likeChanges?: number; commentAuthor?: string; parentBlocked?: boolean } = {}) {
    const writes: Array<{sql:string;values:unknown[]}> = [];
    const batches: Array<Array<{sql:string;values:unknown[]}>> = [];
    const db = {
      prepare(sql:string) {
        let values:unknown[]=[];
        return {
          bind(...args:unknown[]){values=args;return this;},
          async first(){
            if(sql.includes("FROM sessions s JOIN users"))return actor;
            if(sql.startsWith("INSERT INTO request_rate_limits"))return {request_count:1};
            if((sql.startsWith("SELECT p.id,p.author_id,p.visibility,p.status,p.community_id FROM posts") || sql.startsWith("SELECT p.id,p.author_id,p.visibility,p.status FROM posts")))return {id:postId,author_id:"author-id",visibility:"public",status:"published"};
            if(sql.startsWith("SELECT EXISTS(SELECT 1 FROM blocks"))return {blocked:0,follows:1};
            if(sql.startsWith("SELECT user_id FROM profiles"))return {user_id:"target-id"};
            if(sql.includes("FROM blocks WHERE (blocker_id=? AND blocked_id=?)"))return options.parentBlocked?{blocked:1}:null;
            if(sql.startsWith("SELECT id,parent_id,author_id FROM comments"))return {id:commentId,parent_id:null,author_id:"parent-author"};
            if(sql.startsWith("SELECT c.id,c.author_id,c.parent_id FROM comments"))return {id:commentId,author_id:options.commentAuthor||actor.id,parent_id:null};
            return null;
          },
          async run(){writes.push({sql,values});return {meta:{changes:options.likeChanges??1}};},
          async all(){return {results:[]};},
          get sql(){return sql;},
          get values(){return values;}
        };
      },
      async batch(statements:Array<{sql:string;values?:unknown[]}>){batches.push(statements as Array<{sql:string;values:unknown[]}>);return [];}
    };
    return {env:{DB:db as unknown as D1Database,APP_ENV:"test",ALLOWED_ORIGINS:""} as Env,writes,batches};
  }
  const token="a".repeat(40);
  async function send(env:Env,path:string,method:"GET"|"POST"|"DELETE",body?:unknown){
    const url="https://api.vyro.test"+path;
    const request=new Request(url,{method,headers:{Authorization:"Bearer "+token,...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const {handleSocial}=await import("../src/social");
    return handleSocial(request,env,new URL(url));
  }

  it("records a new like and its ranking/notification side effects once",async()=>{
    const {env,batches}=interactionEnv();
    const response=await send(env,"/v1/posts/"+postId+"/like","POST",{});
    expect(response?.status).toBe(200);
    expect(batches).toHaveLength(1);
    expect(batches[0].some(x=>x.sql.includes("INSERT INTO ranking_events")&&x.sql.includes("'like'"))).toBe(true);
    expect(batches[0].some(x=>x.sql.includes("INSERT INTO notifications")&&x.sql.includes("'like'"))).toBe(true);
  });

  it("does not create duplicate notifications or ranking events for an existing like",async()=>{
    const {env,batches}=interactionEnv({likeChanges:0});
    const response=await send(env,"/v1/posts/"+postId+"/like","POST",{});
    expect(response?.status).toBe(200);
    expect(batches).toHaveLength(0);
  });

  it("creates a comment, ranking event and author notification together",async()=>{
    const {env,batches}=interactionEnv();
    const response=await send(env,"/v1/posts/"+postId+"/comments","POST",{body:"A real comment"});
    expect(response?.status).toBe(201);
    expect(batches).toHaveLength(1);
    expect(batches[0].some(x=>x.sql.includes("INSERT INTO comments"))).toBe(true);
    expect(batches[0].some(x=>x.sql.includes("INSERT INTO ranking_events")&&x.sql.includes("'comment'"))).toBe(true);
    expect(batches[0].some(x=>x.sql.includes("INSERT INTO notifications"))).toBe(true);
  });

  it("does not allow a reply across a block relationship",async()=>{
    const {env,batches}=interactionEnv({parentBlocked:true});
    const response=await send(env,"/v1/posts/"+postId+"/comments","POST",{body:"A reply",parentId:commentId});
    expect(response?.status).toBe(404);
    expect(batches).toHaveLength(0);
  });

  it("allows a comment author to remove their own comment and its replies",async()=>{
    const {env,writes}=interactionEnv();
    const response=await send(env,"/v1/posts/"+postId+"/comments/"+commentId,"DELETE");
    expect(response?.status).toBe(200);
    expect(await response?.json()).toMatchObject({ok:true,removed_count:1});
    expect(writes.some(x=>x.sql.includes("UPDATE comments SET status='removed'"))).toBe(true);
  });

  it("notifies a creator only when a follow relationship is newly created",async()=>{
    const {env,batches}=interactionEnv();
    const response=await send(env,"/v1/follows","POST",{username:"target"});
    expect(response?.status).toBe(200);
    expect(batches).toHaveLength(1);
    expect(batches[0].some(x=>x.sql.includes("INSERT INTO notifications")&&x.sql.includes("'follow'"))).toBe(true);
  });
  it("blocks an account and removes both follow directions and stale notifications",async()=>{
    const {env,batches}=interactionEnv();
    const response=await send(env,"/v1/blocks","POST",{username:"target"});
    expect(response?.status).toBe(200);
    expect(batches).toHaveLength(1);
    expect(batches[0].some(x=>x.sql.includes("INSERT OR IGNORE INTO blocks"))).toBe(true);
    expect(batches[0].some(x=>x.sql.includes("DELETE FROM follows"))).toBe(true);
    expect(batches[0].some(x=>x.sql.includes("DELETE FROM notifications"))).toBe(true);
  });

  it("allows an account owner to unblock a previously blocked creator",async()=>{
    const {env,writes}=interactionEnv();
    const response=await send(env,"/v1/blocks?username=target","DELETE");
    expect(response?.status).toBe(200);
    expect(writes.some(x=>x.sql.includes("DELETE FROM blocks WHERE blocker_id=?"))).toBe(true);
  });

  it("records a genuine post view at most once per user per day",async()=>{
    const {env,writes}=interactionEnv();
    const response=await send(env,"/v1/posts/"+postId+"/view","POST",{});
    expect(response?.status).toBe(200);
    expect(writes.some(x=>x.sql.includes("INSERT INTO ranking_events")&&x.sql.includes("'view'")&&x.sql.includes("NOT EXISTS"))).toBe(true);
  });

  it("saves a post bookmark through an idempotent insert",async()=>{
    const {env,writes}=interactionEnv();
    const response=await send(env,"/v1/posts/"+postId+"/bookmark","POST",{});
    expect(response?.status).toBe(200);
    expect(await response?.json()).toMatchObject({ok:true,bookmarked:true});
    expect(writes.some(x=>x.sql.includes("INSERT OR IGNORE INTO bookmarks"))).toBe(true);
  });

  it("removes a saved post bookmark for the current account only",async()=>{
    const {env,writes}=interactionEnv();
    const response=await send(env,"/v1/posts/"+postId+"/bookmark","DELETE");
    expect(response?.status).toBe(200);
    expect(await response?.json()).toMatchObject({ok:true,bookmarked:false});
    expect(writes.some(x=>x.sql.includes("DELETE FROM bookmarks WHERE user_id=? AND post_id=?"))).toBe(true);
  });
});

describe("VYRO media lifecycle", () => {
  const testUser = { id: "creator-id", email: "creator@example.com", username: "creator", display_name: "Creator", bio: "", avatar_asset_id: null, discoverable: 1 };
  async function authToken() { return "m".repeat(40); }
  function mediaEnv(options: { attached?: boolean; postOwner?: string; postStatus?: string; mediaCount?: number } = {}) {
    const writes: Array<{ sql: string; values: unknown[] }> = [];
    const batched: Array<Array<{ sql: string; values?: unknown[] }>> = [];
    const puts: string[] = [];
    const deletes: string[] = [];
    const db = {
      prepare(sql: string) {
        let values: unknown[] = [];
        return {
          bind(...args: unknown[]) { values = args; return this; },
          async first() {
            if (sql.includes("FROM sessions s JOIN users")) return testUser;
            if (sql.startsWith("SELECT m.object_key,m.mime_type,m.media_type")) return { object_key: "posts/creator-id/video-id", mime_type: "video/mp4", media_type: "video", thumbnail_object_key: "thumbnails/creator-id/video-id.jpg", thumbnail_mime_type: "image/jpeg" };
            if (sql.startsWith("INSERT INTO request_rate_limits")) return { request_count: 1 };
            if ((sql.startsWith("SELECT p.id,p.author_id,p.visibility,p.status,p.community_id FROM posts") || sql.startsWith("SELECT p.id,p.author_id,p.visibility,p.status FROM posts"))) return { id: "00000000-0000-4000-8000-000000000002", author_id: options.postOwner || "creator-id", visibility: "public", status: options.postStatus || "limited" };
            if (sql.startsWith("SELECT COUNT(*) AS total FROM media_assets")) return { total: options.mediaCount ?? 0 };
            if (sql.includes("UPDATE media_assets AS m SET status='deleted'")) {
              writes.push({ sql, values });
              return options.attached ? null : { object_key: "posts/creator-id/asset-id" };
            }
            if (sql.includes("SELECT m.object_key FROM media_assets")) return null;
            return null;
          },
          async run() { writes.push({ sql, values }); return { meta: { changes: 1 } }; },
          async all() { return { results: [] }; },
          get sql() { return sql; },
        };
      },
      async batch(statements: Array<{ sql: string; values?: unknown[] }>) { batched.push(statements); return []; },
    };
    const rangeReads: Array<{ offset: number; length: number }> = [];
    const MEDIA = {
      async put(key: string) { puts.push(key); },
      async delete(key: string) { deletes.push(key); },
      async head() { return { size: 64, httpEtag: '"test-etag"' }; },
      async get(key: string, options?: { range?: { offset: number; length: number } }) {
        const source = key.includes("thumbnail") ? new Uint8Array([0xff,0xd8,0xff,0xd9]) : new Uint8Array(Array.from({length:64},(_,i)=>i));
        const bytes = options?.range ? (rangeReads.push(options.range),source.slice(options.range.offset,options.range.offset+options.range.length)) : source;
        return { body: new Response(bytes).body, httpEtag: '"test-etag"', size: source.length };
      },
    };
    return { env: { DB: db as unknown as D1Database, MEDIA: MEDIA as unknown as R2Bucket, APP_ENV: "test", ALLOWED_ORIGINS: "", AUTH_PEPPER: "media-test-secret", CISS_REVIEWER_EMAILS: "reviewer@example.com" } as Env, writes, batched, puts, deletes, rangeReads };
  }

  it("stores only signature-validated image uploads in private R2 keys", async () => {
    const { env, writes, puts } = mediaEnv();
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" }), "photo.jpg");
    const token = await authToken();
    const request = new Request("https://api.vyro.test/v1/media/upload", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: form,
    });
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(request, env, new URL(request.url));
    expect(response?.status).toBe(201);
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatch(/^posts\/creator-id\/[0-9a-f-]{36}$/);
    expect(writes.some(x => x.sql.includes("INSERT INTO media_assets"))).toBe(true);
  });

  it("accepts MP4 container uploads and records them as video media", async () => {
    const { env, writes, puts } = mediaEnv();
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array([0,0,0,24,0x66,0x74,0x79,0x70,0x69,0x73,0x6f,0x6d])], { type: "video/mp4" }), "clip.mp4");
    form.append("thumbnail", new Blob([new Uint8Array([0xff,0xd8,0xff,0xd9])], { type: "image/jpeg" }), "poster.jpg");
    const token = await authToken();
    const request = new Request("https://api.vyro.test/v1/media/upload", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: form,
    });
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(request, env, new URL(request.url));
    expect(response?.status).toBe(201);
    expect(puts).toHaveLength(2);
    expect(puts[1]).toMatch(/^thumbnails\/creator-id\//);
    const metadata = writes.find(x => x.sql.includes("INSERT INTO media_assets"));
    expect(metadata?.sql).toContain("thumbnail_object_key");
    expect(metadata?.values[3]).toBe("video");
    expect(metadata?.values[4]).toBe("video/mp4");
  });

  it("issues a short-lived signed stream URL only to an authorized viewer", async () => {
    const { env } = mediaEnv();
    const token = await authToken();
    const url = "https://api.vyro.test/v1/media/00000000-0000-4000-8000-000000000001/stream-url";
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(new Request(url, { headers: { Authorization: "Bearer " + token } }), env, new URL(url));
    expect(response?.status).toBe(200);
    const data = await response?.json() as { url: string; expires_in: number };
    expect(data.url).toContain("/stream?token=");
    expect(data.expires_in).toBe(300);
    const signedToken = new URL(data.url, "https://api.vyro.test").searchParams.get("token");
    expect(signedToken).toBeTruthy();
    const payload = signedToken!.split(".")[0];
    const decoded = atob(payload.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - payload.length % 4) % 4));
    const expiresAt = Number((JSON.parse(decoded) as { exp: number }).exp);
    const now = Math.floor(Date.now() / 1000);
    expect(expiresAt).toBeGreaterThanOrEqual(now + 299);
    expect(expiresAt).toBeLessThanOrEqual(now + 300);
  });

  it("serves authenticated video byte ranges from R2", async () => {
    const { env, rangeReads } = mediaEnv();
    const token = await authToken();
    const streamUrl = "https://api.vyro.test/v1/media/00000000-0000-4000-8000-000000000001/stream-url";
    const { handleSocial } = await import("../src/social");
    const issued = await handleSocial(new Request(streamUrl, { headers: { Authorization: "Bearer " + token } }), env, new URL(streamUrl));
    const data = await issued?.json() as { url: string };
    const request = new Request("https://api.vyro.test" + data.url, { headers: { Range: "bytes=10-19" } });
    const response = await handleSocial(request, env, new URL(request.url));
    expect(response?.status).toBe(206);
    expect(response?.headers.get("Accept-Ranges")).toBe("bytes");
    expect(response?.headers.get("Content-Range")).toBe("bytes 10-19/64");
    expect(new Uint8Array(await response!.arrayBuffer())).toEqual(new Uint8Array([10,11,12,13,14,15,16,17,18,19]));
    expect(rangeReads).toEqual([{ offset: 10, length: 10 }]);
  });

  it("rejects invalid byte ranges and invalid stream signatures", async () => {
    const { env } = mediaEnv();
    const token = await authToken();
    const streamUrl = "https://api.vyro.test/v1/media/00000000-0000-4000-8000-000000000001/stream-url";
    const { handleSocial } = await import("../src/social");
    const issued = await handleSocial(new Request(streamUrl, { headers: { Authorization: "Bearer " + token } }), env, new URL(streamUrl));
    const data = await issued?.json() as { url: string };
    const invalidRange = new Request("https://api.vyro.test" + data.url, { headers: { Range: "bytes=999-1000" } });
    const rangeResponse = await handleSocial(invalidRange, env, new URL(invalidRange.url));
    expect(rangeResponse?.status).toBe(416);
    const invalidToken = new Request("https://api.vyro.test/v1/media/00000000-0000-4000-8000-000000000001/stream?token=bad.signature");
    const tokenResponse = await handleSocial(invalidToken, env, new URL(invalidToken.url));
    expect(tokenResponse?.status).toBe(403);
  });

  it("serves generated video thumbnails only to authorized viewers", async () => {
    const { env } = mediaEnv();
    const token = await authToken();
    const url = "https://api.vyro.test/v1/media/00000000-0000-4000-8000-000000000001/thumbnail";
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(new Request(url, { headers: { Authorization: "Bearer " + token } }), env, new URL(url));
    expect(response?.status).toBe(200);
    expect(response?.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await response!.arrayBuffer())).toEqual(new Uint8Array([0xff,0xd8,0xff,0xd9]));
  });

  it("rejects a file with a spoofed image MIME type", async () => {
    const { env, puts } = mediaEnv();
    const form = new FormData();
    form.append("file", new Blob(["not an image"], { type: "image/jpeg" }), "fake.jpg");
    const token = await authToken();
    const request = new Request("https://api.vyro.test/v1/media/upload", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: form,
    });
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(request, env, new URL(request.url));
    expect(response?.status).toBe(415);
    expect(puts).toHaveLength(0);
  });

  it("detaches post media when the author deletes a post", async () => {
    const { env, batched } = mediaEnv();
    const token = await authToken();
    const postId = "00000000-0000-4000-8000-000000000002";
    const request = new Request("https://api.vyro.test/v1/posts/" + postId, {
      method: "DELETE",
      headers: { Authorization: "Bearer " + token },
    });
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(request, env, new URL(request.url));
    expect(response?.status).toBe(200);
    expect(batched).toHaveLength(1);
    expect(batched[0].some(statement => statement.sql.includes("DELETE FROM post_media"))).toBe(true);
  });

  it("lets the author remove all attachments from a pending post", async () => {
    const { env, batched } = mediaEnv();
    const token = await authToken();
    const postId = "00000000-0000-4000-8000-000000000002";
    const request = new Request("https://api.vyro.test/v1/posts/" + postId + "/media", {
      method: "PUT",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ media_ids: [] }),
    });
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(request, env, new URL(request.url));
    expect(response?.status).toBe(200);
    expect(batched).toHaveLength(1);
    expect(batched[0].some(statement => statement.sql.includes("DELETE FROM post_media"))).toBe(true);
  });

  it("prevents a user from changing another author's post attachments", async () => {
    const { env, batched } = mediaEnv({ postOwner: "another-creator" });
    const token = await authToken();
    const postId = "00000000-0000-4000-8000-000000000002";
    const request = new Request("https://api.vyro.test/v1/posts/" + postId + "/media", {
      method: "PUT",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ media_ids: [] }),
    });
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(request, env, new URL(request.url));
    expect(response?.status).toBe(404);
    expect(batched).toHaveLength(0);
  });

  it("allows an owner to delete an unused upload from R2 and marks it deleted", async () => {
    const { env, writes, deletes } = mediaEnv();
    const token = await authToken();
    const request = new Request("https://api.vyro.test/v1/media/00000000-0000-4000-8000-000000000001", {
      method: "DELETE",
      headers: { Authorization: "Bearer " + token },
    });
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(request, env, new URL(request.url));
    expect(response?.status).toBe(200);
    expect(deletes).toEqual(["posts/creator-id/asset-id"]);
    expect(writes.some(x => x.sql.includes("SET status='deleted'"))).toBe(true);
  });

  it("does not allow deleting media already attached to a post", async () => {
    const { env, deletes } = mediaEnv({ attached: true });
    const token = await authToken();
    const request = new Request("https://api.vyro.test/v1/media/00000000-0000-4000-8000-000000000001", {
      method: "DELETE",
      headers: { Authorization: "Bearer " + token },
    });
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(request, env, new URL(request.url));
    expect(response?.status).toBe(404);
    expect(deletes).toHaveLength(0);
  });
});


describe("VYRO automated CISS safeguards", () => {
  it("sends high-confidence model flags to human review without removing content or restricting the creator", async () => {
    const writes: Array<{ sql: string; values: unknown[] }> = [];
    let claimCount = 0;
    const db = {
      prepare(sql: string) {
        let values: unknown[] = [];
        return {
          bind(...args: unknown[]) { values = args; return this; },
          async first() {
            if (sql.startsWith("UPDATE moderation_bot_queue SET status='processing'")) {
              claimCount += 1;
              return claimCount === 1 ? { id: "queue-1", post_id: "post-1", attempts: 1 } : null;
            }
            if (sql.startsWith("SELECT id,author_id,body,NULL AS case_id FROM posts")) {
              return { id: "post-1", author_id: "creator-1", body: "A contextual post", case_id: null };
            }
            return null;
          },
          async all() { return { results: [] }; },
          async run() { writes.push({ sql, values }); return { meta: { changes: 1 } }; },
        };
      },
    };
    const env = {
      DB: db as unknown as D1Database,
      APP_ENV: "test",
      ALLOWED_ORIGINS: "",
      AI: { async run() { return { answers: { sexual_content: { noul: 0.99 } } }; } },
    } as unknown as Env;

    const { runModerationBatch } = await import("../src/moderation-bot");
    await runModerationBatch(env, 1);

    const review = writes.find(item => item.sql.includes("INSERT INTO moderation_cases"));
    expect(review).toBeUndefined();
    expect(writes.some(item => item.sql.includes("UPDATE posts SET status='removed'"))).toBe(false);
    expect(writes.some(item => item.sql.includes("INSERT INTO user_restrictions"))).toBe(false);
    const analysis = writes.find(item => item.sql.includes("INSERT INTO moderation_analysis"));
    expect(analysis?.values).toContain("review");
  });
});


describe("VYRO CISS fallback", () => {
  it("records unavailable CISS analysis without creating an unattended review case", async () => {
    const writes: Array<{ sql: string; values: unknown[] }> = [];
    let claimCount = 0;
    const db = {
      prepare(sql: string) {
        let values: unknown[] = [];
        return {
          bind(...args: unknown[]) { values = args; return this; },
          async first() {
            if (sql.startsWith("UPDATE moderation_bot_queue SET status='processing'")) {
              claimCount += 1;
              return claimCount === 1 ? { id: "queue-2", post_id: "post-2", attempts: 1 } : null;
            }
            if (sql.startsWith("SELECT id,author_id,body,NULL AS case_id FROM posts")) {
              return { id: "post-2", author_id: "creator-2", body: "Post awaiting review", case_id: null };
            }
            return null;
          },
          async all() { return { results: [] }; },
          async run() { writes.push({ sql, values }); return { meta: { changes: 1 } }; },
        };
      },
    };
    const env = { DB: db as unknown as D1Database, APP_ENV: "test", ALLOWED_ORIGINS: "" } as Env;
    const { runModerationBatch } = await import("../src/moderation-bot");
    await runModerationBatch(env, 1);

    expect(writes.some(item => item.sql.includes("INSERT INTO moderation_cases"))).toBe(false);
    expect(writes.some(item => item.sql.includes("'analysis_unavailable'") && item.sql.includes("'review'"))).toBe(true);
    expect(writes.some(item => item.sql.includes("UPDATE moderation_bot_queue SET status='done'"))).toBe(true);
  });
});


describe("VYRO publication safety configuration", () => {
  it("allows publishing when no human reviewer is configured", async () => {
    let postWrites = 0;
    const actor = { id: "actor-id", email: "actor@example.com", username: "actor", display_name: "Actor", bio: "", avatar_asset_id: null, discoverable: 1 };
    const db = {
      prepare(sql: string) {
        return {
          bind() { return this; },
          async first() {
            if (sql.includes("FROM sessions s JOIN users")) return actor;
            if (sql.startsWith("INSERT INTO request_rate_limits")) return { request_count: 1 };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { if (sql.includes("INSERT INTO posts")) postWrites += 1; return { meta: { changes: 1 } }; },
        };
      },
      async batch() { postWrites += 1; return []; },
    };
    const env = { DB: db as unknown as D1Database, APP_ENV: "test", ALLOWED_ORIGINS: "" } as Env;
    const url = "https://api.vyro.test/v1/posts";
    const { handleSocial } = await import("../src/social");
    const response = await handleSocial(new Request(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + "a".repeat(40), "Content-Type": "application/json" },
      body: JSON.stringify({ body: "A new post", visibility: "public" }),
    }), env, new URL(url));
    expect(response?.status).toBe(201);
    expect(await response?.json()).toMatchObject({ ok: true, post: { status: "published" } });
    expect(postWrites).toBeGreaterThan(0);
  });
});


describe("VYRO CISS model failure handling", () => {
  it("records repeated CISS failures without creating an unattended human-review case", async () => {
    const writes: Array<{ sql: string; values: unknown[] }> = [];
    let claimCount = 0;
    const db = {
      prepare(sql: string) {
        let values: unknown[] = [];
        return {
          bind(...args: unknown[]) { values = args; return this; },
          async first() {
            if (sql.startsWith("UPDATE moderation_bot_queue SET status='processing'")) {
              claimCount += 1;
              return claimCount === 1 ? { id: "queue-3", post_id: "post-3", attempts: 3 } : null;
            }
            if (sql.startsWith("SELECT id,author_id,body,NULL AS case_id FROM posts")) {
              return { id: "post-3", author_id: "creator-3", body: "Needs a human check", case_id: null };
            }
            return null;
          },
          async all() { return { results: [] }; },
          async run() { writes.push({ sql, values }); return { meta: { changes: 1 } }; },
        };
      },
    };
    const env = {
      DB: db as unknown as D1Database,
      APP_ENV: "test",
      ALLOWED_ORIGINS: "",
      AI: { async run() { return { unexpected: "shape" }; } },
    } as unknown as Env;
    const { runModerationBatch } = await import("../src/moderation-bot");
    await runModerationBatch(env, 1);

    expect(writes.some(item => item.sql.includes("INSERT INTO moderation_cases"))).toBe(false);
    expect(writes.some(item => item.sql.includes("'analysis_unavailable'") && item.sql.includes("'review'"))).toBe(true);
    expect(writes.some(item => item.sql.includes("UPDATE moderation_bot_queue SET status='done'"))).toBe(true);
    expect(writes.some(item => item.sql.includes("policy_status") && item.values.includes("allowed"))).toBe(false);
  });
});


describe("TiazenTalk direct message controls", () => {
  const messageId="00000000-0000-4000-8000-000000000099";
  function messageEnv(senderId="creator-id"){
    const writes:Array<{sql:string;values:unknown[]}>=[];
    const db={
      prepare(sql:string){
        let values:unknown[]=[];
        return{
          bind(...args:unknown[]){values=args;return this;},
          async first(){
            if(sql.includes("FROM sessions s JOIN users"))return{id:"creator-id",email:"creator@example.com",username:"creator",display_name:"Creator",bio:"",avatar_asset_id:null,discoverable:1};
            if(sql.includes("FROM direct_messages dm JOIN conversations c"))return{id:messageId,conversation_id:"00000000-0000-4000-8000-000000000010",sender_id:senderId,user_a:"creator-id",user_b:"other-id"};
            if(sql.startsWith("SELECT 1 FROM blocks"))return null;
            return null;
          },
          async run(){writes.push({sql,values});return{meta:{changes:1}};},
        };
      },
    };
    return{env:{DB:db as unknown as D1Database,APP_ENV:"test",ALLOWED_ORIGINS:""} as Env,writes};
  }
  it("allows the sender to edit their own message",async()=>{
    const {env,writes}=messageEnv();
    const url=new URL("https://api.vyro.test/v1/messages/"+messageId);
    const {handleSocial}=await import("../src/social");
    const response=await handleSocial(new Request(url,{method:"PATCH",headers:{Authorization:"Bearer "+"m".repeat(40),"Content-Type":"application/json"},body:JSON.stringify({body:"Updated text"})}),env,url);
    expect(response?.status).toBe(200);
    expect(writes.some(x=>x.sql.includes("SET body=?,edited_at=datetime('now')")&&x.values[0]==="Updated text")).toBe(true);
  });
  it("prevents a different participant from editing someone else's message",async()=>{
    const {env,writes}=messageEnv("other-id");
    const url=new URL("https://api.vyro.test/v1/messages/"+messageId);
    const {handleSocial}=await import("../src/social");
    const response=await handleSocial(new Request(url,{method:"PATCH",headers:{Authorization:"Bearer "+"m".repeat(40),"Content-Type":"application/json"},body:JSON.stringify({body:"Not allowed"})}),env,url);
    expect(response?.status).toBe(403);
    expect(writes).toHaveLength(0);
  });
  it("rejects unsupported message reactions",async()=>{
    const {env,writes}=messageEnv();
    const url=new URL("https://api.vyro.test/v1/messages/"+messageId+"/reaction");
    const {handleSocial}=await import("../src/social");
    const response=await handleSocial(new Request(url,{method:"POST",headers:{Authorization:"Bearer "+"m".repeat(40),"Content-Type":"application/json"},body:JSON.stringify({emoji:"💣"})}),env,url);
    expect(response?.status).toBe(400);
    expect(writes).toHaveLength(0);
  });
});


describe("temporary human-review bypass", () => {
  it("allows publishing when no human reviewer is configured", async () => {
    const actor = { id: "creator-id", email: "creator@example.com", username: "creator", display_name: "Creator", bio: "", avatar_asset_id: null, discoverable: 1 };
    const batches: Array<Array<{sql:string;values:unknown[]}>> = [];
    const db = {
      prepare(sql: string) {
        let values: unknown[] = [];
        return {
          bind(...args: unknown[]) { values = args; return this; },
          async first() {
            if (sql.includes("FROM sessions s JOIN users")) return actor;
            if (sql.startsWith("INSERT INTO request_rate_limits")) return { request_count: 1 };
            if (sql.includes("FROM user_restrictions")) return null;
            return null;
          },
          async run() { return { meta: { changes: 1 } }; },
          async all() { return { results: [] }; },
          get sql() { return sql; },
          get values() { return values; },
        };
      },
      async batch(statements: Array<{sql:string;values?:unknown[]}>) {
        batches.push(statements as Array<{sql:string;values:unknown[]}>);
        return [];
      },
    };
    const { handleSocial } = await import("../src/social");
    const url = new URL("https://api.vyro.test/v1/posts");
    const response = await handleSocial(new Request(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + "a".repeat(40), "Content-Type": "application/json" },
      body: JSON.stringify({ body: "A normal creator post", visibility: "public" }),
    }), { DB: db as unknown as D1Database, APP_ENV: "test", ALLOWED_ORIGINS: "" }, url);
    expect(response?.status).toBe(201);
    expect(await response?.json()).toMatchObject({ ok: true, moderation_status: "published_scanning", post: { status: "published" } });
    expect(batches).toHaveLength(1);
    expect(batches[0].some(statement => statement.sql.includes("INSERT INTO posts"))).toBe(true);
  });

  it("does not create unattended human-review cases when CISS is unavailable", async () => {
    let claimed = false;
    const statements: string[] = [];
    const db = {
      prepare(sql: string) {
        return {
          bind() { return this; },
          async first() {
            if (sql.startsWith("UPDATE moderation_bot_queue")) {
              if (claimed) return null;
              claimed = true;
              return { id: "queue-id", post_id: "post-id", attempts: 1 };
            }
            if (sql.startsWith("SELECT id,author_id,body,NULL AS case_id FROM posts")) {
              return { id: "post-id", author_id: "creator-id", body: "Hello", case_id: null };
            }
            return null;
          },
          async run() { statements.push(sql); return { meta: { changes: 1 } }; },
        };
      },
    };
    const { runModerationBatch } = await import("../src/moderation-bot");
    await runModerationBatch({ DB: db as unknown as D1Database, APP_ENV: "test", ALLOWED_ORIGINS: "" }, 1);
    expect(statements.some(sql => sql.includes("INSERT INTO moderation_cases"))).toBe(false);
    expect(statements.some(sql => sql.includes("INSERT INTO moderation_analysis"))).toBe(true);
    expect(statements.some(sql => sql.includes("UPDATE moderation_bot_queue SET status='done'"))).toBe(true);
  });
});


describe("environment-scoped preview CORS", () => {
  const previewOrigin = "https://feature-branch.vyro-staging.pages.dev";

  it("does not grant credentialed preview access to production", async () => {
    const env = { ...fakeEnv({} as D1Database), APP_ENV: "production", ALLOWED_ORIGINS: "https://tiazentalk.cv" };
    const response = await worker.fetch(new Request("https://api.vyro.test/v1/health", {
      method: "OPTIONS",
      headers: { Origin: previewOrigin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
    }), env);
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  });

  it("continues to allow preview deployments on staging", async () => {
    const env = { ...fakeEnv({} as D1Database), APP_ENV: "staging", ALLOWED_ORIGINS: "https://tiazentalk.cv" };
    const response = await worker.fetch(new Request("https://api.vyro.test/v1/health", {
      method: "OPTIONS",
      headers: { Origin: previewOrigin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
    }), env);
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(previewOrigin);
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBe("true");
  });
});


describe("authentication attempt retention", () => {
  it("removes only auth-attempt records older than one day in bounded batches", async () => {
    let executedSql = "";
    const db = {
      prepare(sql: string) {
        executedSql = sql;
        return { async run() { return { meta: { changes: 0 } }; } };
      },
    };
    await cleanupExpiredAuthAttempts({ DB: db as unknown as D1Database, APP_ENV: "test", ALLOWED_ORIGINS: "" });
    expect(executedSql).toContain("DELETE FROM auth_attempts");
    expect(executedSql).toContain("created_at < datetime('now','-1 day')");
    expect(executedSql).toContain("ORDER BY created_at");
    expect(executedSql).toContain("LIMIT 500");
  });
});
