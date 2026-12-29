import { describe, expect, it } from "vitest";
import { createLiveKitAccessToken, createRoomAdminToken, createRoomDeleteToken } from "../src/accent-coach";

function decodeBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)), char => char.charCodeAt(0));
}

function decodePart(value: string): Record<string, unknown> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)));
}

describe("Accent Coach LiveKit access token", () => {
  it("issues a short-lived room-scoped learner token", async () => {
    const token = await createLiveKitAccessToken({
      apiKey: "LK_TEST_KEY",
      apiSecret: "test-secret-with-enough-entropy",
      identity: "learner-user-123",
      room: "accent-session-123",
      ttlSeconds: 300,
      nowSeconds: 1_800_000_000,
    });
    const [header, payload, signature] = token.split(".");
    expect(decodePart(header)).toMatchObject({ alg: "HS256", typ: "JWT" });
    expect(decodePart(payload)).toMatchObject({
      iss: "LK_TEST_KEY",
      sub: "learner-user-123",
      iat: 1_800_000_000,
      exp: 1_800_000_300,
      video: { room: "accent-session-123", roomJoin: true, roomCreate: true, canPublish: true, canSubscribe: true },
    });
    expect(signature.length).toBeGreaterThan(20);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("test-secret-with-enough-entropy"), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const signatureBytes = decodeBytes(signature);
    const signatureBuffer = new ArrayBuffer(signatureBytes.byteLength);
    new Uint8Array(signatureBuffer).set(signatureBytes);
    expect(await crypto.subtle.verify("HMAC", key, signatureBuffer, new TextEncoder().encode(header + "." + payload))).toBe(true);
  });

  it("caps the token lifetime at sixteen minutes", async () => {
    const token = await createLiveKitAccessToken({
      apiKey: "LK_TEST_KEY",
      apiSecret: "test-secret",
      identity: "learner",
      room: "room",
      ttlSeconds: 3600,
      nowSeconds: 1000,
    });
    expect(decodePart(token.split(".")[1]).exp).toBe(1960);
  });

  it("limits the dispatch token to room administration for one private room", async () => {
    const token = await createRoomAdminToken("LK_TEST_KEY", "test-secret", "accent-private-room");
    const [header, payload, signature] = token.split(".");
    expect(decodePart(header)).toMatchObject({ alg: "HS256", typ: "JWT" });
    expect(decodePart(payload)).toMatchObject({
      iss: "LK_TEST_KEY",
      sub: "tiazentalk-accent-coach-api",
      video: { room: "accent-private-room", roomAdmin: true },
    });
    expect(signature.length).toBeGreaterThan(20);
  });

  it("limits room deletion to the server-side room-create grant", async () => {
    const token = await createRoomDeleteToken("LK_TEST_KEY", "test-secret", "accent-private-room");
    const payload = decodePart(token.split(".")[1]);
    expect(payload).toMatchObject({
      iss: "LK_TEST_KEY",
      sub: "tiazentalk-accent-coach-api",
      video: { room: "accent-private-room", roomCreate: true },
    });
    expect((payload.video as Record<string, unknown>).roomAdmin).toBeUndefined();
  });
});
