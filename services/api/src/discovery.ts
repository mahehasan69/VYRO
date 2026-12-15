import type { Env } from "./index";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const fail = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const enc = new TextEncoder();
const digest = async (value: string) => {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value)));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};
async function admin(request: Request, env: Env) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(request.headers.get("Authorization") ?? "");
  const cookie = (request.headers.get("Cookie") ?? "").split(";").map(v => v.trim()).find(v => v.startsWith("__Host-vyro_session="))?.slice("__Host-vyro_session=".length) ?? "";
  const token = bearer?.[1] ?? (/^[A-Za-z0-9_-]{30,100}$/.test(cookie) ? cookie : "");
  if (!token || !env.ADMIN_EMAIL) return false;
  const user = await env.DB.prepare("SELECT u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active' LIMIT 1").bind(await digest(token)).first<{email:string}>();
  return !!user && user.email.toLowerCase() === env.ADMIN_EMAIL.trim().toLowerCase();
}
type Item = { platform:string; id:string; text:string; url:string; author:string; created_at:string; media_type:"text"|"image"|"video"; attribution_required:true };
async function redditSearch(query: string, limit: number): Promise<Item[]> {
  const url = new URL("https://www.reddit.com/search.json");
  url.searchParams.set("q", query); url.searchParams.set("sort", "new"); url.searchParams.set("limit", String(limit)); url.searchParams.set("type", "link");
  const response = await fetch(url, { headers: { "User-Agent": "TiazenTalkDiscovery/1.0 (public content discovery)" } });
  if (!response.ok) throw new Error("Reddit public search returned HTTP " + response.status);
  const data = await response.json() as {data?:{children?:Array<{data?:Record<string,unknown>}>}};
  return (data.data?.children ?? []).flatMap(child => {
    const p = child.data ?? {}; const permalink = String(p.permalink ?? "");
    if (!permalink) return [];
    const hint = String(p.post_hint ?? "");
    return [{ platform:"reddit", id:String(p.id ?? permalink), text:String(p.title ?? "") + (p.selftext ? "\n" + String(p.selftext).slice(0,500) : ""), url:"https://www.reddit.com"+permalink, author:String(p.author ?? "unknown"), created_at:new Date(Number(p.created_utc ?? 0)*1000).toISOString(), media_type:(hint==="image"?"image":p.is_video?"video":"text") as Item["media_type"], attribution_required:true as const }];
  });
}
async function xSearch(query: string, limit: number, token: string): Promise<Item[]> {
  const url = new URL("https://api.x.com/2/tweets/search/recent");
  url.searchParams.set("query", query); url.searchParams.set("max_results", String(Math.max(10,limit)));
  url.searchParams.set("tweet.fields", "created_at,author_id,attachments"); url.searchParams.set("expansions", "attachments.media_keys"); url.searchParams.set("media.fields", "type,url,preview_image_url");
  const response = await fetch(url, { headers: { Authorization:"Bearer "+token } });
  if (!response.ok) throw new Error("X API returned HTTP " + response.status);
  const data = await response.json() as {data?:Array<Record<string,unknown>>;includes?:{media?:Array<Record<string,unknown>>}};
  const media = new Map((data.includes?.media ?? []).map(m=>[String(m.media_key),m]));
  return (data.data ?? []).map(p=>{
    const keys = (p.attachments as {media_keys?:string[]}|undefined)?.media_keys ?? [];
    const type = keys.map(k=>media.get(k)?.type).find(Boolean);
    return {platform:"x",id:String(p.id),text:String(p.text ?? ""),url:"https://x.com/i/web/status/"+String(p.id),author:String(p.author_id ?? "unknown"),created_at:String(p.created_at ?? ""),media_type:(type==="photo"?"image":type==="video"||type==="animated_gif"?"video":"text") as Item["media_type"],attribution_required:true as const};
  });
}
export async function handleDiscovery(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname !== "/v1/admin/discovery/search" && url.pathname !== "/v1/admin/discovery/status") return null;
  if (!await admin(request, env)) return fail("FORBIDDEN", "Administrator access is required.", 403);
  if (request.method === "GET" && url.pathname.endsWith("/status")) {
    return json({ok:true, platforms:[
      {id:"instagram",name:"Instagram",status:env.INSTAGRAM_ACCESS_TOKEN&&env.INSTAGRAM_USER_ID?"configured":"credentials_required",mode:"Authorized Instagram professional-account and hashtag access"},
      {id:"facebook",name:"Facebook",status:env.FACEBOOK_ACCESS_TOKEN?"configured":"credentials_required",mode:"Authorized public Page content; not unrestricted global search"},
      {id:"tiktok",name:"TikTok",status:env.TIKTOK_ACCESS_TOKEN?"configured":"credentials_required",mode:"Authorized API scope; public discovery depends on approved API access"},
      {id:"x",name:"X",status:env.X_BEARER_TOKEN?"configured":"credentials_required",mode:"Recent public-post search API"},
      {id:"reddit",name:"Reddit",status:"public_search",mode:"Public Reddit search endpoint; subject to Reddit rate limits and terms"}
    ]});
  }
  if (request.method !== "GET") return fail("METHOD_NOT_ALLOWED","Use GET for discovery searches.",405);
  const query=(url.searchParams.get("q") ?? "").trim().slice(0,180);
  if(query.length<2)return fail("INVALID_QUERY","Enter at least two characters to search.",400);
  const limit=Math.max(5,Math.min(20,Number(url.searchParams.get("limit"))||10));
  const selected=(url.searchParams.get("platforms") ?? "reddit,x").split(",").filter(v=>["reddit","x","instagram","facebook","tiktok"].includes(v));
  const results:Item[]=[]; const providers:Record<string,string>={};
  await Promise.all(selected.map(async platform=>{
    try {
      let items:Item[]=[];
      if(platform==="reddit")items=await redditSearch(query,limit);
      else if(platform==="x"&&env.X_BEARER_TOKEN)items=await xSearch(query,limit,env.X_BEARER_TOKEN);
      else if(platform==="x")providers.x="credentials_required";
      else providers[platform]=platform==="instagram"?"requires Instagram professional-account API credentials and supported hashtag access":platform==="facebook"?"requires authorized Page access; unrestricted public search is not available":"requires approved TikTok API access for discovery";
      results.push(...items);
      if(items.length)providers[platform]="connected";
    } catch(e) { providers[platform]=e instanceof Error?e.message:"provider_error"; }
  }));
  results.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
  return json({ok:true,query,results:results.slice(0,40),providers,notice:"Discovery results are source links and metadata. Media download and reposting require platform permission and creator reuse rights; every item must pass admin approval."});
}
