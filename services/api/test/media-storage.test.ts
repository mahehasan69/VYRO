import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/index";
import { deleteMedia, getMedia, headMedia, putMedia, verifyHfStorage } from "../src/media-storage";

const env = {
  HF_NAMESPACE: "tiazentalk-test",
  HF_BUCKET: "media",
  HF_ACCESS_KEY_ID: "HFAK_TEST_ACCESS",
  HF_SECRET_ACCESS_KEY: "test-secret-key",
} as Env;

afterEach(() => vi.unstubAllGlobals());

describe("Hugging Face S3 media adapter", () => {
  it("uploads into the namespace bucket and returns a provider-tagged key", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const storedKey = await putMedia(env, "posts/user-1/image-1", new Uint8Array([1, 2, 3]), "image/jpeg");

    expect(storedKey).toBe("hf:posts/user-1/image-1");
    const [request] = fetchMock.mock.calls[0] as unknown as [Request];
    expect(request.url).toBe("https://tiazentalk-test.s3.hf.co/media/posts/user-1/image-1");
    expect(request.method).toBe("PUT");
    expect(request.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=HFAK_TEST_ACCESS\//);
    expect(request.headers.get("content-type")).toBe("image/jpeg");
    expect(request.headers.get("authorization")).toContain("SignedHeaders=");
    expect(request.redirect).toBe("manual");
  });

  it("normalizes a Hub-style namespace/bucket ID to the S3 bucket path", async () => {
    const objects = new Map<string, string>();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.method === "PUT") { objects.set(request.url, await request.clone().text()); return new Response(null, { status: 200 }); }
      if (request.method === "GET") return new Response(objects.get(request.url) ?? null, { status: objects.has(request.url) ? 200 : 404 });
      if (request.method === "DELETE") { objects.delete(request.url); return new Response(null, { status: 204 }); }
      return new Response(null, { status: 405 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await verifyHfStorage({
      namespace: "mahehasan69", bucket: "mahehasan69/tiazentalk-media",
      accessKeyId: "HFAK_TEST_ACCESS", secretAccessKey: "test-secret-key",
    });

    const [request] = fetchMock.mock.calls[0] as unknown as [Request];
    expect(new URL(request.url).pathname).toMatch(/^\\/tiazentalk-media\\/\\.tiazentalk\\/connection-check\\//);
  });

  it("downloads private objects and supports byte ranges", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([4, 5]), {
      status: 206,
      headers: { "content-length": "2", etag: '"etag-value"' },
    }));
    vi.stubGlobal("fetch", fetchMock);

    const object = await getMedia(env, "hf:posts/user-1/video-1", { offset: 10, length: 2 });

    expect(object?.size).toBe(2);
    expect(object?.httpEtag).toBe("etag-value");
    const [request] = fetchMock.mock.calls[0] as unknown as [Request];
    expect(request.headers.get("range")).toBe("bytes=10-11");
  });

  it("checks object size and deletes the exact stored key", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { "content-length": "123", etag: '"head-etag"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    const head = await headMedia(env, "hf:avatars/user-1/avatar-1");
    await deleteMedia(env, "hf:avatars/user-1/avatar-1");

    expect(head).toEqual({ size: 123, httpEtag: "head-etag" });
    expect((fetchMock.mock.calls[0][0] as Request).method).toBe("HEAD");
    expect((fetchMock.mock.calls[1][0] as Request).method).toBe("DELETE");
    expect((fetchMock.mock.calls[1][0] as Request).url).toBe("https://tiazentalk-test.s3.hf.co/media/avatars/user-1/avatar-1");
  });

  it("returns null when an object does not exist", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    await expect(getMedia(env, "hf:posts/missing")).resolves.toBeNull();
  });
});


  it("verifies write/read access with a temporary object and removes only that object", async () => {
    const objects = new Map<string, string>();
    const calls: Array<{ url: string; method: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = request.url;
      const method = request.method;
      calls.push({ url, method });
      if (method === "PUT") {
        objects.set(url, await request.clone().text());
        return new Response(null, { status: 200 });
      }
      if (method === "GET") return new Response(objects.get(url) ?? null, { status: objects.has(url) ? 200 : 404 });
      if (method === "DELETE") { objects.delete(url); return new Response(null, { status: 204 }); }
      return new Response(null, { status: 405 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await verifyHfStorage({
      namespace: "tiazentalk-test", bucket: "media",
      accessKeyId: "HFAK_TEST_ACCESS", secretAccessKey: "test-secret-key",
    });

    expect(result).toEqual({ write: true, read: true, cleanup: true });
    expect(calls.map((call) => call.method)).toEqual(["PUT", "GET", "DELETE"]);
    expect(calls[0].url).toContain("/media/.tiazentalk/connection-check/");
    expect(calls[0].url).toBe(calls[1].url);
    expect(calls[1].url).toBe(calls[2].url);
    expect(objects.size).toBe(0);
  });
