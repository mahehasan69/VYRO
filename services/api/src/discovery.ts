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
type Item = { platform:string; id:string; text:string; url:string; author:string; created_at:string; media_type:"text"|"image"|"video"; media_metadata_json?:string; attribution_required:true };
type Analysis = { category:string; summary:string; confidence:number; safety:"eligible"|"unsafe"|"uncertain" };
async function analyze(env:Env, item:Item):Promise<Analysis> {
  if (!env.AI) throw new Error("Workers AI is not configured; manual review required.");
  const prompt = [
    "Analyze this public social post for a social-network editorial queue.",
    "Return ONLY a JSON object with category, summary, confidence (0 to 1), safety (eligible, unsafe, or uncertain).",
    "Do not decide copyright, ownership, or reuse permission. Do not infer permission from public availability.",
    "If the text is insufficient, confidence is low, or context is ambiguous, use safety uncertain.",
    "Text:", item.text.slice(0,3000), "Platform:", item.platform, "Media type:", item.media_type
  ].join("\n");
  const result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
    messages:[{role:"system",content:"You are a cautious content triage assistant. Output valid JSON only."},{role:"user",content:prompt}],
    max_tokens:220, temperature:0.1
  }) as {response?:string};
  const raw = String(result?.response ?? "").replace(/^```(?:json)?/i,"").replace(/```$/,"").trim();
  const parsed = JSON.parse(raw) as Record<string,unknown>;
  const confidence = Number(parsed.confidence);
  const safety = parsed.safety === "eligible" || parsed.safety === "unsafe" ? parsed.safety : "uncertain";
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new Error("AI returned an invalid confidence score.");
  return {category:String(parsed.category ?? "Uncategorized").slice(0,60),summary:String(parsed.summary ?? "").slice(0,400),confidence,safety};
}
async function persistItems(env:Env, items:Item[]) {
  let added=0, duplicates=0, manual=0, analyzed=0;
  for (const item of items) {
    const sourceKey = await digest(item.platform + ":" + item.id);
    const id = crypto.randomUUID();
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO discovery_items (id,source_key,platform,source_id,source_url,author,content_text,media_type,media_metadata_json,status) VALUES (?,?,?,?,?,?,?,?,?, 'manual_review')"
    ).bind(id,sourceKey,item.platform,item.id,item.url,item.author,item.text,item.media_type,item.media_metadata_json??null).run();
    if (!inserted.meta.changes) { duplicates++; continue; }
    added++;
    try {
      const result = await analyze(env,item);
      analyzed++;
      // Public posts do not carry proof of reuse rights. Even a safe AI result remains in review
      // until a reviewer records a valid rights basis and evidence.
      const status = result.safety === "unsafe" && result.confidence >= 0.85 ? "rejected" : "manual_review";
      const reason = status === "rejected" ? "AI flagged potentially unsafe content; verify before any reuse." : "AI triage complete. Reuse permission has not been verified.";
      await env.DB.prepare("UPDATE discovery_items SET category=?,ai_summary=?,ai_confidence=?,ai_safety=?,ai_status='complete',status=?,review_reason=?,updated_at=datetime('now') WHERE id=?")
        .bind(result.category,result.summary,result.confidence,result.safety,status,reason,id).run();
      if(status==="manual_review") manual++;
    } catch (error) {
      manual++;
      await env.DB.prepare("UPDATE discovery_items SET ai_status='failed',status='manual_review',review_reason=?,updated_at=datetime('now') WHERE id=?")
        .bind(error instanceof Error ? error.message.slice(0,300) : "AI analysis failed; manual review required.",id).run();
    }
  }
  return {added,duplicates,manual,analyzed};
}
async function redditAccessToken(env:Env):Promise<string> {
  if(!env.REDDIT_CLIENT_ID||!env.REDDIT_CLIENT_SECRET)throw new Error("credentials_required");
  const credentials=btoa(env.REDDIT_CLIENT_ID+":"+env.REDDIT_CLIENT_SECRET);
  const response=await fetch("https://www.reddit.com/api/v1/access_token",{
    method:"POST",
    headers:{"Authorization":"Basic "+credentials,"Content-Type":"application/x-www-form-urlencoded","User-Agent":env.REDDIT_USER_AGENT||"TiazenTalkDiscovery/1.0"},
    body:"grant_type=client_credentials",
    signal:AbortSignal.timeout(12000)
  });
  if(!response.ok)throw new Error("Reddit OAuth token request failed (HTTP "+response.status+"). Check app credentials and Reddit API access.");
  const data=await response.json() as {access_token?:string};
  if(!data.access_token)throw new Error("Reddit OAuth returned no access token.");
  return data.access_token;
}
async function redditSearch(query:string,limit:number,env:Env):Promise<Item[]> {
  const token=await redditAccessToken(env);
  const url=new URL("https://oauth.reddit.com/search");
  url.searchParams.set("q",query);url.searchParams.set("sort","new");url.searchParams.set("limit",String(limit));url.searchParams.set("type","link");
  const response=await fetch(url,{headers:{"Authorization":"Bearer "+token,"User-Agent":env.REDDIT_USER_AGENT||"TiazenTalkDiscovery/1.0"},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error("Reddit OAuth search returned HTTP "+response.status+". Check app type, scopes and API access.");
  const data=await response.json() as {data?:{children?:Array<{data?:Record<string,unknown>}>}};
  return (data.data?.children??[]).flatMap(child=>{
    const p=child.data??{};const permalink=String(p.permalink??"");if(!permalink)return[];
    const hint=String(p.post_hint??"");
    return [{platform:"reddit",id:String(p.id??permalink),text:String(p.title??"")+(p.selftext?"\n"+String(p.selftext).slice(0,500):""),url:"https://www.reddit.com"+permalink,author:String(p.author??"unknown"),created_at:new Date(Number(p.created_utc??0)*1000).toISOString(),media_type:(hint==="image"?"image":p.is_video?"video":"text") as Item["media_type"],attribution_required:true as const}];
  });
}

function decodeTokenPart(value:string):ArrayBuffer {
  const padded=value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4);
  return Uint8Array.from(atob(padded),ch=>ch.charCodeAt(0)).buffer as ArrayBuffer;
}
async function decryptDiscoveryToken(env:Env,value:string):Promise<string> {
  if(!env.DISCOVERY_TOKEN_ENCRYPTION_KEY)throw new Error("Discovery token encryption key is missing.");
  const keyText=env.DISCOVERY_TOKEN_ENCRYPTION_KEY;
  const raw=Uint8Array.from(atob(keyText),ch=>ch.charCodeAt(0));
  if(raw.length!==32)throw new Error("Discovery token encryption key is invalid.");
  const key=await crypto.subtle.importKey("raw",raw.buffer as ArrayBuffer,{name:"AES-GCM"},false,["decrypt"]);
  const parts=value.split(".");
  if(parts.length!==3||parts[0]!=="v1")throw new Error("Unsupported saved X token format.");
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:decodeTokenPart(parts[1])},key,decodeTokenPart(parts[2]));
  return new TextDecoder().decode(plain);
}
async function connectedXToken(env:Env):Promise<string> {
  if(!env.ADMIN_EMAIL)throw new Error("Admin account is not configured.");
  const row=await env.DB.prepare("SELECT a.id,a.access_token_ciphertext,a.refresh_token_ciphertext,a.token_expires_at FROM discovery_provider_accounts a JOIN users u ON u.id=a.owner_user_id WHERE lower(u.email)=lower(?) AND a.provider='x' AND a.status='connected' ORDER BY a.updated_at DESC LIMIT 1")
    .bind(env.ADMIN_EMAIL.trim()).first<{id:string;access_token_ciphertext:string;refresh_token_ciphertext:string|null;token_expires_at:string|null}>();
  if(!row)throw new Error("X account is not connected. Connect it in Admin → Discovery → Accounts.");
  const expiry=row.token_expires_at?Date.parse(row.token_expires_at):0;
  if(!expiry||expiry>Date.now()+300000)return decryptDiscoveryToken(env,row.access_token_ciphertext);
  if(!row.refresh_token_ciphertext)throw new Error("X connection expired. Reconnect X in Admin → Discovery → Accounts.");
  if(!env.X_OAUTH_CLIENT_ID||!env.X_OAUTH_CLIENT_SECRET)throw new Error("X OAuth client credentials are missing from the Worker.");
  const refresh=await decryptDiscoveryToken(env,row.refresh_token_ciphertext);
  const response=await fetch("https://api.x.com/2/oauth2/token",{method:"POST",headers:{authorization:"Basic "+btoa(env.X_OAUTH_CLIENT_ID+":"+env.X_OAUTH_CLIENT_SECRET),"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"refresh_token",refresh_token:refresh}),signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error("X token refresh failed (HTTP "+response.status+"). Reconnect X if access was revoked.");
  const data=await response.json() as {access_token?:string;refresh_token?:string;expires_in?:number;scope?:string};
  if(!data.access_token)throw new Error("X did not return a refreshed access token.");
  const encryptionKeyText=env.DISCOVERY_TOKEN_ENCRYPTION_KEY;
  if(!encryptionKeyText)throw new Error("Discovery token encryption key is missing.");
  const keyBytes=Uint8Array.from(atob(encryptionKeyText),ch=>ch.charCodeAt(0));
  const key=await crypto.subtle.importKey("raw",keyBytes.buffer as ArrayBuffer,{name:"AES-GCM"},false,["encrypt"]);
  const encrypt=async(value:string)=>{const iv=new Uint8Array(12);crypto.getRandomValues(iv);const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,enc.encode(value));return "v1."+b64url(iv)+"."+b64url(new Uint8Array(cipher));};
  const b64url=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
  const accessCipher=await encrypt(data.access_token);
  const refreshCipher=data.refresh_token?await encrypt(data.refresh_token):row.refresh_token_ciphertext;
  const expires=data.expires_in?new Date(Date.now()+data.expires_in*1000).toISOString():null;
  await env.DB.prepare("UPDATE discovery_provider_accounts SET access_token_ciphertext=?,refresh_token_ciphertext=?,token_expires_at=?,scopes=COALESCE(?,scopes),status='connected',updated_at=datetime('now') WHERE id=?").bind(accessCipher,refreshCipher,expires,data.scope??null,row.id).run();
  return data.access_token;
}

async function xSearch(query:string,limit:number,token:string):Promise<Item[]> {
  const url=new URL("https://api.x.com/2/tweets/search/recent");
  url.searchParams.set("query",query);url.searchParams.set("max_results",String(Math.max(10,Math.min(100,limit))));
  url.searchParams.set("tweet.fields","created_at,author_id,attachments,lang,public_metrics");
  url.searchParams.set("expansions","attachments.media_keys,author_id");
  url.searchParams.set("user.fields","username,name");
  url.searchParams.set("media.fields","media_key,type,url,preview_image_url,alt_text,variants,duration_ms");
  const response=await fetch(url,{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(20000)});
  if(!response.ok) {
    const raw=await response.text();
    let detail="";
    try {
      const payload=JSON.parse(raw) as {title?:string;detail?:string;reason?:string;type?:string;errors?:Array<{message?:string;code?:number}>};
      detail=[payload.title,payload.reason,payload.detail,payload.errors?.map(e=>e.message??String(e.code??"")).filter(Boolean).join("; ")].filter(Boolean).join(" — ");
    } catch { detail=raw.slice(0,300).replace(/[\r\n]+/g," "); }
    throw new Error("X API HTTP "+response.status+(detail?": "+detail:""));
  }
  const data=await response.json() as {data?:Array<Record<string,unknown>>;includes?:{media?:Array<Record<string,unknown>>;users?:Array<Record<string,unknown>>}};
  const media=new Map((data.includes?.media??[]).map(m=>[String(m.media_key),m]));
  const users=new Map((data.includes?.users??[]).map(u=>[String(u.id),u]));
  return (data.data??[]).map(p=>{
    const keys=(p.attachments as {media_keys?:string[]}|undefined)?.media_keys??[];
    const assets=keys.map(k=>media.get(k)).filter(Boolean) as Array<Record<string,unknown>>;
    const kind=assets.map(m=>m.type).find(Boolean);
    const user=users.get(String(p.author_id??""));
    const username=String(user?.username??"");
    const metadata=assets.map(m=>({media_key:m.media_key,type:m.type,url:m.url??null,preview_image_url:m.preview_image_url??null,alt_text:m.alt_text??null,duration_ms:m.duration_ms??null,variants:Array.isArray(m.variants)?m.variants:[]}));
    return {platform:"x",id:String(p.id),text:String(p.text??""),url:"https://x.com/"+(username?username+"/":"i/")+"status/"+String(p.id),author:username?"@"+username+" ("+String(user?.name??username)+")":String(p.author_id??"unknown"),created_at:String(p.created_at??""),media_type:(kind==="photo"?"image":kind==="video"||kind==="animated_gif"?"video":"text") as Item["media_type"],media_metadata_json:JSON.stringify({assets:metadata,language:p.lang??null,public_metrics:p.public_metrics??null}),attribution_required:true as const};
  });
}
export async function handleDiscovery(request:Request,env:Env,url:URL):Promise<Response|null> {
  const path=url.pathname;
  const routes=["/v1/admin/discovery/search","/v1/admin/discovery/status","/v1/admin/discovery/queue","/v1/admin/discovery/review"];
  if(!routes.includes(path))return null;
  if(!await admin(request,env))return fail("FORBIDDEN","Administrator access is required.",403);
  if(path==="/v1/admin/discovery/status"&&request.method==="GET") {
    const scanner=await env.DB.prepare("SELECT last_run_at,last_result,last_error FROM discovery_scan_state WHERE id=1").first<{last_run_at:string|null;last_result:string|null;last_error:string|null}>();
    return json({ok:true,ai:env.AI?"available":"manual_fallback",scanner:scanner??{last_run_at:null,last_result:null,last_error:null},platforms:[
    {id:"instagram",name:"Instagram",status:env.INSTAGRAM_ACCESS_TOKEN&&env.INSTAGRAM_USER_ID?"configured":"credentials_required",mode:"Authorized Instagram professional-account and hashtag access"},
    {id:"facebook",name:"Facebook",status:env.FACEBOOK_ACCESS_TOKEN?"configured":"credentials_required",mode:"Authorized public Page content; not unrestricted global search"},
    {id:"tiktok",name:"TikTok",status:env.TIKTOK_ACCESS_TOKEN?"configured":"credentials_required",mode:"Authorized API scope; public discovery depends on approved API access"},
    {id:"x",name:"X",status:"oauth_account",mode:"Connected X OAuth account; recent public-post search"},
    {id:"reddit",name:"Reddit",status:env.REDDIT_CLIENT_ID&&env.REDDIT_CLIENT_SECRET?"credentials_set_unverified":"credentials_required",mode:"OAuth app-only public search; subject to Reddit API approval, rate limits and terms"}
  ]});
  }
  if(path==="/v1/admin/discovery/queue"&&request.method==="GET"){
    const status=url.searchParams.get("status")??"manual_review";
    const allowed=["manual_review","approved","rejected","all"];
    if(!allowed.includes(status))return fail("INVALID_STATUS","Unknown queue status.",400);
    const rows=await env.DB.prepare("SELECT id,platform,source_id,source_url,author,content_text,media_type,media_metadata_json,category,ai_summary,ai_confidence,ai_safety,ai_status,rights_basis,rights_evidence_url,status,review_reason,created_at,reviewed_at FROM discovery_items WHERE (?='all' OR status=?) ORDER BY created_at DESC LIMIT 100").bind(status,status).all();
    return json({ok:true,items:rows.results});
  }
  if(path==="/v1/admin/discovery/review"&&request.method==="POST"){
    const body=await request.json().catch(()=>null) as {id?:string;decision?:string;rights_basis?:string;rights_evidence_url?:string;reason?:string}|null;
    if(!body?.id||!["approve","reject"].includes(body.decision??""))return fail("INVALID_REVIEW","Provide an item ID and approve/reject decision.",400);
    const row=await env.DB.prepare("SELECT id,status FROM discovery_items WHERE id=?").bind(body.id).first<{id:string;status:string}>();
    if(!row)return fail("NOT_FOUND","Discovery item not found.",404);
    if(body.decision==="approve"){
      const bases=["creator_permission","cc_license","public_domain","own_content","other_valid_basis"];
      if(!bases.includes(body.rights_basis??"")||!/^https:\/\//i.test(body.rights_evidence_url??""))return fail("RIGHTS_EVIDENCE_REQUIRED","Approval requires a valid reuse basis and HTTPS evidence URL.",400);
      await env.DB.prepare("UPDATE discovery_items SET status='approved',rights_basis=?,rights_evidence_url=?,review_reason='Rights evidence recorded; ready for the publishing stage.',reviewed_at=datetime('now'),updated_at=datetime('now') WHERE id=?")
        .bind(body.rights_basis,body.rights_evidence_url,body.id).run();
    }else{
      await env.DB.prepare("UPDATE discovery_items SET status='rejected',review_reason=?,reviewed_at=datetime('now'),updated_at=datetime('now') WHERE id=?")
        .bind(String(body.reason??"Rejected by administrator").slice(0,300),body.id).run();
    }
    return json({ok:true,id:body.id,status:body.decision==="approve"?"approved":"rejected"});
  }
  if(path!=="/v1/admin/discovery/search")return fail("METHOD_NOT_ALLOWED","Use the supported method for this endpoint.",405);
  if(request.method!=="GET")return fail("METHOD_NOT_ALLOWED","Use GET for discovery searches.",405);
  const query=(url.searchParams.get("q")??"").trim().slice(0,180);
  if(query.length<2)return fail("INVALID_QUERY","Enter at least two characters to search.",400);
  const limit=Math.max(5,Math.min(20,Number(url.searchParams.get("limit"))||10));
  const selected=(url.searchParams.get("platforms")??"reddit,x").split(",").filter(v=>["reddit","x","instagram","facebook","tiktok"].includes(v));
  const results:Item[]=[];const providers:Record<string,string>={};
  await Promise.all(selected.map(async platform=>{
    try{
      let items:Item[]=[];
      if(platform==="reddit")items=await redditSearch(query,limit,env);
      else if(platform==="x")items=await xSearch(query,limit,await connectedXToken(env));
      else providers[platform]=platform==="instagram"?"requires authorized Instagram professional-account API access":platform==="facebook"?"requires authorized Page access; unrestricted public search is unavailable":"requires approved TikTok API access for discovery";
      results.push(...items);if(items.length)providers[platform]="connected";
    }catch(e){providers[platform]=e instanceof Error?e.message:"provider_error";}
  }));
  results.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
  const pipeline=await persistItems(env,results.slice(0,40));
  return json({ok:true,query,results:results.slice(0,40),pipeline,providers,notice:"New source records are deduplicated and AI-triaged. Uncertain analysis goes to manual review. No third-party media is downloaded or republished without documented reuse rights."});
}


/**
 * One category is scanned per cron tick to keep requests bounded. The source cursor
 * is stored in D1, so a Worker restart does not reset category rotation.
 */
export async function runScheduledDiscovery(env:Env):Promise<void> {
  const source=await env.DB.prepare(
    "SELECT s.id,s.category,s.query FROM discovery_scan_sources s WHERE s.enabled=1 ORDER BY s.id LIMIT 1 OFFSET (SELECT next_index % MAX(1,(SELECT COUNT(*) FROM discovery_scan_sources WHERE enabled=1)) FROM discovery_scan_state WHERE id=1)"
  ).first<{id:string;category:string;query:string}>();
  if(!source) return;
  await env.DB.prepare("UPDATE discovery_scan_state SET next_index=next_index+1 WHERE id=1").run();
  const providers:Record<string,string>={};
  let fetched=0, added=0, duplicates=0, manual=0, analyzed=0;
  if(env.REDDIT_CLIENT_ID&&env.REDDIT_CLIENT_SECRET) {
    try {
      const items=await redditSearch(source.query,10,env);
      const saved=await persistItems(env,items);
      fetched+=items.length;added+=saved.added;duplicates+=saved.duplicates;manual+=saved.manual;analyzed+=saved.analyzed;
      providers.reddit="ok";
    } catch(error) {
      providers.reddit=error instanceof Error?error.message:"provider_error";
      await env.DB.prepare("UPDATE discovery_scan_sources SET last_error=? WHERE id=?").bind(providers.reddit.slice(0,300),source.id).run();
    }
  } else providers.reddit="credentials_required";
  try {
      const items=await xSearch(source.query,10,await connectedXToken(env));
      const saved=await persistItems(env,items);
      fetched+=items.length;added+=saved.added;duplicates+=saved.duplicates;manual+=saved.manual;analyzed+=saved.analyzed;
      providers.x="ok";
    } catch(error) {
      providers.x=error instanceof Error?error.message:"provider_error";
    }
  const lastError=Object.entries(providers).filter(([,value])=>value!=="ok"&&value!=="credentials_required").map(([key,value])=>key+": "+value).join("; ");
  const result={category:source.category,fetched,added,duplicates,manual,analyzed,providers};
  await env.DB.prepare("UPDATE discovery_scan_sources SET last_run_at=datetime('now'),last_error=? WHERE id=?")
    .bind(lastError||null,source.id).run();
  await env.DB.prepare("UPDATE discovery_scan_state SET last_run_at=datetime('now'),last_result=?,last_error=? WHERE id=1")
    .bind(JSON.stringify(result),lastError||null).run();
}
