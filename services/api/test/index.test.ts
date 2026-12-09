import { describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";

const fakeEnv = (db: D1Database): Env => ({
  DB: db,
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
});

describe("VYRO API foundation", () => {
  it("returns versioned health status", async () => {
    const response = await worker.fetch(
      new Request("https://api.vyro.test/v1/health"),
      fakeEnv({} as D1Database),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, service: "vyro-api", version: "v1" });
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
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
            if (sql.startsWith("SELECT p.id,p.author_id,p.visibility,p.status FROM posts")) return { id: "00000000-0000-4000-8000-000000000001", author_id: "author-id", visibility: "public", status: "published" };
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
    expect(batched[0]).toHaveLength(2);
    expect(batched[0].some(statement => statement.sql.includes("INSERT INTO reports"))).toBe(true);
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
