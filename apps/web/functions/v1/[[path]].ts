interface PagesEnv {
  VYRO_API_ORIGIN?: string;
}

export const onRequest = async ({ request, env }: { request: Request; env: PagesEnv }): Promise<Response> => {
  const incoming = new URL(request.url);
  const staging = incoming.hostname === "vyro-staging.pages.dev" || incoming.hostname.endsWith(".vyro-staging.pages.dev");
  const origin = (env.VYRO_API_ORIGIN || (staging
    ? "https://vyro-api-staging.mahehassan69.workers.dev"
    : "https://vyro-api.mahehassan69.workers.dev")).replace(/\/$/, "");
  const upstream = new URL(incoming.pathname + incoming.search, origin);
  const headers = new Headers(request.headers);
  // Preserve the browser-facing Pages origin for API security checks (including call-token issuance).
  // The request remains same-origin from the browser; Pages forwards it server-to-server.
  headers.set("Origin", incoming.origin);
  headers.delete("Host");
  headers.delete("Content-Length");

  const init: RequestInit = {
    method: request.method,
    headers,
    redirect: "manual",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  const upstreamResponse = await fetch(upstream.toString(), init);
  const responseHeaders = new Headers(upstreamResponse.headers);
  responseHeaders.set("Cache-Control", "no-store");
  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders,
  });
};
