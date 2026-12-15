interface PagesEnv {
  VYRO_API_ORIGIN?: string;
}

export const onRequest = async ({ request, env }: { request: Request; env: PagesEnv }): Promise<Response> => {
  const incoming = new URL(request.url);
  // TiazenTalk's custom domain is attached to the staging Pages project.
  // Keep auth on this same origin so the __Host- session cookie is first-party.
  const origin = (env.VYRO_API_ORIGIN || "https://vyro-api-staging.mahehassan69.workers.dev").replace(/\/$/, "");
  const upstream = new URL(incoming.pathname + incoming.search, origin);
  const headers = new Headers(request.headers);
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
