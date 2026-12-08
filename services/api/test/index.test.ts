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


  it("holds submitted posts in the CISS review queue instead of publishing them", async () => {
    const preparedSql: string[] = [];
    let batchSize = 0;
    const db = {
      prepare(sql: string) {
        preparedSql.push(sql);
        return {
          bind() {
            return {
              sql,
              first: async () => ({
                id: "user-1", email: "creator@example.com", username: "creator_1",
                display_name: "Creator", bio: "", avatar_asset_id: null, discoverable: 1,
              }),
              all: async () => ({ results: [] }),
              run: async () => ({ success: true }),
            };
          },
        };
      },
      async batch(statements: unknown[]) {
        batchSize = statements.length;
        return [];
      },
    } as unknown as D1Database;

    const response = await worker.fetch(
      new Request("https://api.vyro.test/v1/posts", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: "Bearer " + "A".repeat(40) },
        body: JSON.stringify({ body: "A post awaiting review", visibility: "public" }),
      }),
      fakeEnv(db),
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      ok: true,
      reviewStatus: "pending",
      post: { status: "processing" },
    });
    expect(batchSize).toBe(3);
    expect(preparedSql.some(sql => sql.includes("'processing'"))).toBe(true);
    expect(preparedSql.some(sql => sql.includes("'review'"))).toBe(true);
    expect(preparedSql.some(sql => sql.includes("moderation_cases"))).toBe(true);
  });


  it("rejects image uploads whose bytes do not match their declared MIME type", async () => {
    let stored = false;
    const db = {
      prepare(sql: string) {
        return {
          bind() {
            return {
              first: async () => sql.includes("COUNT(*)")
                ? { total: 0 }
                : {
                    id: "user-1", email: "creator@example.com", username: "creator_1",
                    display_name: "Creator", bio: "", avatar_asset_id: null, discoverable: 1,
                  },
              all: async () => ({ results: [] }),
              run: async () => ({ success: true }),
            };
          },
        };
      },
    } as unknown as D1Database;
    const media = {
      async put() { stored = true; },
      async delete() {},
    } as unknown as R2Bucket;
    const env = { ...fakeEnv(db), MEDIA: media };
    const response = await worker.fetch(
      new Request("https://api.vyro.test/v1/media/upload", {
        method: "POST",
        headers: { Authorization: "Bearer " + "A".repeat(40), "content-type": "image/jpeg" },
        body: "this is not a jpeg",
      }),
      env,
    );
    expect(response.status).toBe(415);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_IMAGE" } });
    expect(stored).toBe(false);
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
