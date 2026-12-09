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
