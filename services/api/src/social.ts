import type { Env } from "./index";
import { deleteMedia, getMedia, hasMediaStorage, headMedia, putMedia } from "./media-storage";

const enc = new TextEncoder();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });
const fail = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const id = () => crypto.randomUUID();
const text = (v: unknown, max: number) => typeof v === "string" ? v.trim().slice(0, max) : "";
const digest = async (v: string) => {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(v)));
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
};
async function viewer(req: Request, env: Env) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(req.headers.get("Authorization") ?? "");
  const item = (req.headers.get("Cookie") ?? "").split(";").map(part => part.trim()).find(part => part.startsWith("__Host-vyro_session="));
  const cookie = item?.slice("__Host-vyro_session=".length) ?? "";
  const session = bearer?.[1] ?? (/^[A-Za-z0-9_-]{30,100}$/.test(cookie) ? cookie : null);
  if (!session) return null;
  return env.DB.prepare("SELECT u.id,u.email,p.username,p.display_name,p.bio,p.avatar_asset_id,p.discoverable FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN profiles p ON p.user_id=u.id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active'")
    .bind(await digest(session)).first<{id:string;email:string;username:string;display_name:string;bio:string;avatar_asset_id:string|null;discoverable:number}>();
}
async function body(req: Request) {
  const raw = await req.text();
  if (raw.length > 20000) return null;
  try { const v = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}
function params(url: URL) { return Math.max(1, Math.min(30, Number(url.searchParams.get("limit")) || 20)); }
async function overSocialLimit(env: Env, userId: string, action: string, maximum: number, windowSeconds = 60) {
  const bucket = userId + ":" + action;
  const row = await env.DB.prepare(`INSERT INTO request_rate_limits(bucket,window_key,request_count)
    VALUES(?,CAST(strftime('%s','now') AS INTEGER)/?,1)
    ON CONFLICT(bucket) DO UPDATE SET
      request_count=CASE WHEN request_rate_limits.window_key=excluded.window_key THEN request_rate_limits.request_count+1 ELSE 1 END,
      window_key=excluded.window_key
    RETURNING request_count`).bind(bucket,windowSeconds).first<{request_count:number}>();
  return !row || row.request_count > maximum;
}
const blockedSql = "NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=?))";
const b64url=(v:Uint8Array)=>btoa(String.fromCharCode(...v)).replace(/=/g,"").replaceAll("+","-").replaceAll("/","_");
const unb64url=(v:string)=>Uint8Array.from(atob(v.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-v.length%4)%4)),x=>x.charCodeAt(0));
async function mediaSig(payload:string,secret:string){const k=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);return b64url(new Uint8Array(await crypto.subtle.sign("HMAC",k,enc.encode(payload))));}
async function mediaSigValid(payload:string,sig:string,secret:string){try{const k=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);return await crypto.subtle.verify("HMAC",k,unb64url(sig),enc.encode(payload));}catch{return false;}}
async function mediaAccess(env:Env,id:string,viewerId:string,reviewer:boolean){return env.DB.prepare(`SELECT m.object_key,m.mime_type,m.media_type,m.thumbnail_object_key,m.thumbnail_mime_type FROM media_assets m WHERE m.id=? AND m.status='ready' AND (EXISTS(SELECT 1 FROM profiles p WHERE p.avatar_asset_id=m.id) OR EXISTS(SELECT 1 FROM post_media pm JOIN posts p ON p.id=pm.post_id WHERE pm.media_id=m.id AND ((p.status='published' AND (p.visibility='public' OR (p.visibility='followers' AND EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.creator_id=p.author_id)) OR (p.visibility='private' AND p.author_id=?)) AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=?))) OR p.author_id=? OR ?=1)))`).bind(id,viewerId,viewerId,viewerId,viewerId,viewerId,reviewer?1:0).first<{object_key:string;mime_type:string;media_type:string;thumbnail_object_key:string|null;thumbnail_mime_type:string|null}>();}
async function streamVideo(req:Request,env:Env,id:string,token:string){
 if(!hasMediaStorage(env)||!env.AUTH_PEPPER)return fail("MEDIA_UNAVAILABLE","Video streaming is not configured.",503);
 const [payload,sig]=token.split(".");if(!payload||!sig||!await mediaSigValid(payload,sig,env.AUTH_PEPPER))return fail("INVALID_MEDIA_TOKEN","Video link is invalid or expired.",403);
 let claim:{id:string;viewer?:string;reviewer?:boolean;public?:boolean;exp:number};try{claim=JSON.parse(new TextDecoder().decode(unb64url(payload)));}catch{return fail("INVALID_MEDIA_TOKEN","Video link is invalid or expired.",403);}
 if(claim.id!==id||(!claim.viewer&&claim.public!==true)||!Number.isInteger(claim.exp)||claim.exp<Math.floor(Date.now()/1000))return fail("INVALID_MEDIA_TOKEN","Video link is invalid or expired.",403);
 const asset=claim.public===true
   ? await env.DB.prepare("SELECT m.object_key,m.mime_type,m.media_type,m.thumbnail_object_key,m.thumbnail_mime_type FROM media_assets m JOIN post_media pm ON pm.media_id=m.id JOIN posts p ON p.id=pm.post_id WHERE m.id=? AND m.status='ready' AND p.status='published' AND p.visibility='public' LIMIT 1").bind(id).first<{object_key:string;mime_type:string;media_type:string;thumbnail_object_key:string|null;thumbnail_mime_type:string|null}>()
   : await mediaAccess(env,id,claim.viewer!,claim.reviewer===true);
 if(!asset||asset.media_type!=="video")return fail("NOT_FOUND","Video not found or no longer available.",404);
 const head=await headMedia(env,asset.object_key);if(!head)return fail("NOT_FOUND","Video not found.",404);
 const size=head.size,range=req.headers.get("Range"),headers=new Headers({"Content-Type":asset.mime_type,"Accept-Ranges":"bytes","Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","ETag":head.httpEtag,"X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, noarchive","Content-Disposition":"inline"});
 if(!range){const obj=await getMedia(env,asset.object_key);if(!obj)return fail("NOT_FOUND","Video not found.",404);headers.set("Content-Length",String(size));return new Response(obj.body,{status:200,headers});}
 const m=/^bytes=(\d*)-(\d*)$/.exec(range.trim());if(!m||range.includes(",")){headers.set("Content-Range","bytes */"+size);return new Response(null,{status:416,headers});}
 let start:number,end:number;if(m[1]===""){const suffix=Number(m[2]);if(!Number.isSafeInteger(suffix)||suffix<=0){headers.set("Content-Range","bytes */"+size);return new Response(null,{status:416,headers});}start=Math.max(0,size-suffix);end=size-1;}else{start=Number(m[1]);end=m[2]===""?size-1:Number(m[2]);}
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start){headers.set("Content-Range","bytes */"+size);return new Response(null,{status:416,headers});}
 end=Math.min(end,size-1);const length=end-start+1,obj=await getMedia(env,asset.object_key,{offset:start,length});if(!obj)return fail("NOT_FOUND","Video not found.",404);
 headers.set("Content-Range",`bytes ${start}-${end}/${size}`);headers.set("Content-Length",String(length));return new Response(obj.body,{status:206,headers});
}


export async function handleSocial(req: Request, env: Env, url: URL): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/") || url.pathname.startsWith("/v1/auth/") || url.pathname === "/v1/health" || url.pathname === "/v1/ready") return null;
  const method = req.method;
  const publicPostMatch=/^\/v1\/public\/posts\/([0-9a-f-]{36})$/.exec(url.pathname);
  if(publicPostMatch&&method==="GET"){
    const item=await env.DB.prepare("SELECT p.id,p.body,p.published_at,p.visibility,pr.username,pr.display_name,(SELECT json_group_array(json_object('id',m.id,'type',m.media_type,'mime_type',m.mime_type,'thumbnail_url',CASE WHEN m.thumbnail_object_key IS NOT NULL THEN '/v1/public/media/'||m.id||'/thumbnail' ELSE NULL END,'url','/v1/public/media/'||m.id)) FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=p.id AND m.status='ready' ORDER BY pm.position) AS media,(SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count,(SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='visible') AS comment_count FROM posts p JOIN profiles pr ON pr.user_id=p.author_id WHERE p.id=? AND p.status='published' AND p.visibility='public'").bind(publicPostMatch[1]).first();
    if(!item)return fail("NOT_FOUND","This post is unavailable or is not public.",404);
    return json({ok:true,post:item});
  }
  const publicMediaMatch=/^\/v1\/public\/media\/([0-9a-f-]{36})(?:\/(thumbnail|stream-url|stream))?$/.exec(url.pathname);
  if(publicMediaMatch&&method==="GET"){
    if(!hasMediaStorage(env))return fail("MEDIA_UNAVAILABLE","Media storage is temporarily unavailable.",503);
    const assetId=publicMediaMatch[1],kind=publicMediaMatch[2]||"";
    if(kind==="stream")return streamVideo(req,env,assetId,url.searchParams.get("token")||"");
    const asset=await env.DB.prepare("SELECT m.object_key,m.mime_type,m.media_type,m.thumbnail_object_key,m.thumbnail_mime_type FROM media_assets m JOIN post_media pm ON pm.media_id=m.id JOIN posts p ON p.id=pm.post_id WHERE m.id=? AND m.status='ready' AND p.status='published' AND p.visibility='public' LIMIT 1").bind(assetId).first<{object_key:string;mime_type:string;media_type:string;thumbnail_object_key:string|null;thumbnail_mime_type:string|null}>();
    if(!asset)return fail("NOT_FOUND","Media not found or not publicly available.",404);
    if(kind==="stream-url"){
      if(asset.media_type!=="video"||!env.AUTH_PEPPER)return fail("INVALID_MEDIA","Video streaming is unavailable.",404);
      const payload=b64url(enc.encode(JSON.stringify({id:assetId,public:true,exp:Math.floor(Date.now()/1000)+300})));
      const token=payload+"."+await mediaSig(payload,env.AUTH_PEPPER);
      return json({ok:true,url:"/v1/public/media/"+assetId+"/stream?token="+encodeURIComponent(token),expires_in:300});
    }
    if(kind==="thumbnail"){
      if(!asset.thumbnail_object_key||!asset.thumbnail_mime_type)return fail("NOT_FOUND","Video thumbnail not found.",404);
      const thumb=await getMedia(env,asset.thumbnail_object_key);if(!thumb)return fail("NOT_FOUND","Video thumbnail not found.",404);
      return new Response(thumb.body,{headers:{"Content-Type":asset.thumbnail_mime_type,"Cache-Control":"public, max-age=300","X-Content-Type-Options":"nosniff"}});
    }
    if(asset.media_type==="video")return fail("INVALID_MEDIA","Use the video stream URL.",400);
    const object=await getMedia(env,asset.object_key);if(!object)return fail("NOT_FOUND","Media not found.",404);
    return new Response(object.body,{headers:{"Content-Type":asset.mime_type,"Cache-Control":"public, max-age=300","ETag":object.httpEtag,"X-Content-Type-Options":"nosniff","Content-Disposition":"inline"}});
  }
  const streamMatch=/^\/v1\/media\/([0-9a-f-]{36})\/stream$/.exec(url.pathname);
  if(streamMatch&&method==="GET")return streamVideo(req,env,streamMatch[1],url.searchParams.get("token")||"");
  if(url.pathname==="/v1/public/discover"&&method==="GET"){
    const mode=url.searchParams.get("mode")==="trending"?"trending":url.searchParams.get("mode")==="topic"?"topic":"surprise";
    const topic=text(url.searchParams.get("topic"),40).replace(/^#/,"").toLowerCase();
    const where=mode==="topic"&&topic?"AND lower(p.body) LIKE ?":"";
    const order=mode==="trending"?"(like_count*2+comment_count*3+recent_impressions*2) DESC,p.published_at DESC":"p.published_at DESC";
    const rows=await env.DB.prepare(`SELECT p.id,p.body,p.published_at,pr.username,pr.display_name,
      (SELECT json_group_array(json_object('id',m.id,'type',m.media_type)) FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=p.id AND m.status='ready' ORDER BY pm.position) AS media,
      (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count,
      (SELECT COUNT(*) FROM comments cm WHERE cm.post_id=p.id AND cm.status='visible') AS comment_count,
      (SELECT COUNT(*) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='impression' AND julianday(re.created_at)>julianday('now','-7 days')) AS recent_impressions
      FROM posts p JOIN profiles pr ON pr.user_id=p.author_id WHERE p.status='published' AND p.visibility='public' AND pr.discoverable=1
      AND (p.community_id IS NULL OR EXISTS(SELECT 1 FROM communities cp WHERE cp.id=p.community_id AND cp.visibility='public'))
      ${where} ORDER BY ${order} LIMIT 36`).bind(...(where?["%"+topic+"%"]:[])).all();
    let items=rows.results as Record<string,unknown>[];
    if(mode==="surprise"&&items.length>1){const pool=items.slice(0,24);for(let i=pool.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]];}items=pool;}
    return json({ok:true,mode,posts:items.slice(0,12)});
  }
  const me = await viewer(req, env);
  if (!me) return fail("UNAUTHENTICATED", "Sign in to continue.", 401);
  if (method !== "GET") {
    const enforcement = await env.DB.prepare("SELECT action,expires_at FROM account_enforcements WHERE user_id=? AND reversed_at IS NULL AND (expires_at IS NULL OR julianday(expires_at)>julianday('now')) ORDER BY created_at DESC LIMIT 1").bind(me.id).first<{action:string;expires_at:string|null}>();
    if (enforcement) return fail("ACCOUNT_RESTRICTED", "Your account is currently restricted from making changes. You can still browse and submit an appeal from the moderation section.", 403);
  }

  const mediaMatch = /^\/v1\/media\/([0-9a-f-]{36})$/.exec(url.pathname);
  const thumbnailMatch=/^\/v1\/media\/([0-9a-f-]{36})\/thumbnail$/.exec(url.pathname);
  const streamUrlMatch=/^\/v1\/media\/([0-9a-f-]{36})\/stream-url$/.exec(url.pathname);
  if(mediaMatch&&method==="DELETE"){
    if(!hasMediaStorage(env))return fail("MEDIA_UNAVAILABLE","Media storage is temporarily unavailable.",503);
    const eligible=`m.id=? AND m.owner_id=? AND NOT EXISTS(SELECT 1 FROM post_media pm WHERE pm.media_id=m.id) AND NOT EXISTS(SELECT 1 FROM profiles p WHERE p.avatar_asset_id=m.id)`;
    let asset=await env.DB.prepare(`UPDATE media_assets AS m SET status='deleted' WHERE ${eligible} AND m.status='ready' RETURNING object_key,thumbnail_object_key`).bind(mediaMatch[1],me.id).first<{object_key:string;thumbnail_object_key:string|null}>();
    if(!asset)asset=await env.DB.prepare(`SELECT m.object_key,m.thumbnail_object_key FROM media_assets m WHERE ${eligible} AND m.status='deleted'`).bind(mediaMatch[1],me.id).first<{object_key:string;thumbnail_object_key:string|null}>();
    if(!asset)return fail("NOT_FOUND","Unused media not found.",404);
    try{await deleteMedia(env,asset.object_key);if(asset.thumbnail_object_key)await deleteMedia(env,asset.thumbnail_object_key);}catch{return fail("MEDIA_DELETE_FAILED","The unused upload could not be deleted. Please retry.",503);}
    return json({ok:true,deleted:true});
  }
  if((mediaMatch||thumbnailMatch||streamUrlMatch)&&method==="GET"){
    if(!hasMediaStorage(env))return fail("MEDIA_UNAVAILABLE","Media storage is temporarily unavailable.",503);
    const assetId=(mediaMatch||thumbnailMatch||streamUrlMatch)![1];
    const reviewer=(env.CISS_REVIEWER_EMAILS||"").split(",").map(x=>x.trim().toLowerCase()).includes(me.email.toLowerCase());
    const asset=await mediaAccess(env,assetId,me.id,reviewer);
    if(!asset)return fail("NOT_FOUND","Media not found or not available to this account.",404);
    if(streamUrlMatch){
      if(asset.media_type!=="video")return fail("INVALID_MEDIA","Only videos can be streamed.",400);
      if(!env.AUTH_PEPPER)return fail("MEDIA_UNAVAILABLE","Secure video streaming is not configured.",503);
      const payload=b64url(enc.encode(JSON.stringify({id:assetId,viewer:me.id,reviewer,exp:Math.floor(Date.now()/1000)+300})));
      const token=payload+"."+await mediaSig(payload,env.AUTH_PEPPER);
      return json({ok:true,url:"/v1/media/"+assetId+"/stream?token="+encodeURIComponent(token),expires_in:300});
    }
    if(thumbnailMatch){
      if(!asset.thumbnail_object_key||!asset.thumbnail_mime_type)return fail("NOT_FOUND","Video thumbnail not found.",404);
      const thumb=await getMedia(env,asset.thumbnail_object_key);if(!thumb)return fail("NOT_FOUND","Video thumbnail not found.",404);
      return new Response(thumb.body,{headers:{"Content-Type":asset.thumbnail_mime_type,"Cache-Control":"private, max-age=300","X-Content-Type-Options":"nosniff"}});
    }
    const object=await getMedia(env,asset.object_key);if(!object)return fail("NOT_FOUND","Media not found.",404);
    return new Response(object.body,{headers:{"Content-Type":asset.mime_type,"Cache-Control":"private, max-age=300","ETag":object.httpEtag,"X-Content-Type-Options":"nosniff","Content-Disposition":"inline"}});
  }

  if (url.pathname === "/v1/media/upload" && method === "POST") {
    if (!hasMediaStorage(env)) return fail("MEDIA_UNAVAILABLE", "Media storage is temporarily unavailable.", 503);
    if (await overSocialLimit(env,me.id,"media-upload",12,3600)) return fail("RATE_LIMITED","You have reached the upload limit. Try again later.",429);
    const declared = Number(req.headers.get("content-length") || 0);
    if (declared > 25 * 1024 * 1024 + 512 * 1024 + 65536) return fail("FILE_TOO_LARGE","Videos must be 25 MB or smaller; images must be 10 MB or smaller.",413);
    let form: FormData;
    try { form = await req.formData(); } catch { return fail("INVALID_UPLOAD","Send a multipart form with an image file.",400); }
    const file = form.get("file");
    if (!(file instanceof File)) return fail("INVALID_UPLOAD","Choose an image file.",400);
    if (file.size < 1 || file.size > 25 * 1024 * 1024) return fail("FILE_TOO_LARGE","Media must be between 1 byte and 25 MB.",413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const thumbnailFile=form.get("thumbnail");
    let thumbnailBytes:Uint8Array|undefined,thumbnailMime:string|undefined;
    if(thumbnailFile!==null){
      if(!(thumbnailFile instanceof File)||thumbnailFile.size<1||thumbnailFile.size>512*1024)return fail("INVALID_THUMBNAIL","Video thumbnails must be image files no larger than 512 KB.",400);
      const thumb=new Uint8Array(await thumbnailFile.arrayBuffer());
      const jpeg=thumb.length>=3&&thumb[0]===0xff&&thumb[1]===0xd8&&thumb[2]===0xff;
      const png=thumb.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>thumb[i]===v);
      const webp=thumb.length>=12&&String.fromCharCode(...thumb.slice(0,4))==="RIFF"&&String.fromCharCode(...thumb.slice(8,12))==="WEBP";
      thumbnailMime=jpeg?"image/jpeg":png?"image/png":webp?"image/webp":"";
      if(!thumbnailMime)return fail("INVALID_THUMBNAIL","Thumbnail content must be a valid JPEG, PNG or WebP image.",415);
      thumbnailBytes=thumb;
    }
    const isMp4 = bytes.length >= 12 && String.fromCharCode(...bytes.slice(4,8)) === "ftyp";
    const isJpeg = bytes.length >= 3 && bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff;
    const isPng = bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
    const isWebp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0,4))==="RIFF" && String.fromCharCode(...bytes.slice(8,12))==="WEBP";
    const mediaType = isMp4 ? "video" : "image";
    const mime = isMp4 ? "video/mp4" : isJpeg ? "image/jpeg" : isPng ? "image/png" : isWebp ? "image/webp" : "";
    if (!mime) return fail("INVALID_MEDIA","Use a valid JPEG, PNG, WebP image or MP4 video.",415);
    if (mediaType === "image" && file.size > 10 * 1024 * 1024) return fail("FILE_TOO_LARGE","Images must be 10 MB or smaller.",413);
    if(thumbnailBytes&&mediaType!=="video")return fail("INVALID_THUMBNAIL","Only video uploads can include a thumbnail.",400);
    const assetId=id();let key="posts/"+me.id+"/"+assetId,thumbnailKey=thumbnailBytes?"thumbnails/"+me.id+"/"+assetId+(thumbnailMime==="image/png"?".png":thumbnailMime==="image/webp"?".webp":".jpg"):null;
    key=await putMedia(env,key,bytes,mime,me.id);
    try {
      if(thumbnailBytes&&thumbnailKey)thumbnailKey=await putMedia(env,thumbnailKey,thumbnailBytes,thumbnailMime||"image/jpeg",me.id);
      await env.DB.prepare("INSERT INTO media_assets(id,owner_id,object_key,media_type,mime_type,byte_size,thumbnail_object_key,thumbnail_mime_type,status) VALUES(?,?,?,?,?,?,?,?,'ready')").bind(assetId,me.id,key,mediaType,mime,file.size,thumbnailKey,thumbnailMime||null).run();
    } catch(error) { await deleteMedia(env,key);if(thumbnailKey)await deleteMedia(env,thumbnailKey);throw error; }
    return json({ok:true,media:{id:assetId,type:mediaType,mime_type:mime,byte_size:file.size,preview_url:"/v1/media/"+assetId,thumbnail_url:thumbnailKey?"/v1/media/"+assetId+"/thumbnail":null}},201);
  }

  if (url.pathname === "/v1/profile/avatar" && method === "POST") {
    if (await overSocialLimit(env,me.id,"avatar-upload",3,600)) return fail("RATE_LIMITED","You can change your profile photo up to 3 times every 10 minutes.",429);
    if (!hasMediaStorage(env)) return fail("MEDIA_UNAVAILABLE", "Profile photo storage is temporarily unavailable.", 503);
    const declared = Number(req.headers.get("content-length") || 0);
    if (declared > 5 * 1024 * 1024) return fail("FILE_TOO_LARGE", "Profile photos must be 5 MB or smaller.", 413);
    const form = await req.formData();
    const file = form.get("avatar");
    if (!(file instanceof File)) return fail("INVALID_IMAGE", "Choose an image to upload.", 400);
    if (file.size < 1 || file.size > 5 * 1024 * 1024) return fail("FILE_TOO_LARGE", "Profile photos must be between 1 byte and 5 MB.", 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const isPng = bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
    const isWebp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0,4)) === "RIFF" && String.fromCharCode(...bytes.slice(8,12)) === "WEBP";
    const mime = isJpeg ? "image/jpeg" : isPng ? "image/png" : isWebp ? "image/webp" : "";
    if (!mime) return fail("INVALID_IMAGE", "Use a valid JPEG, PNG or WebP image.", 415);
    const previousAvatar = await env.DB.prepare("SELECT avatar_asset_id FROM profiles WHERE user_id=?").bind(me.id).first<{avatar_asset_id:string|null}>();
    const assetId = id(); let key = "avatars/" + me.id + "/" + assetId;
    key = await putMedia(env,key,bytes,mime,me.id);
    try {
      await env.DB.prepare("INSERT INTO media_assets(id,owner_id,object_key,media_type,mime_type,byte_size,status) VALUES(?,?,?,'image',?,?,'ready')").bind(assetId,me.id,key,mime,file.size).run();
      await env.DB.prepare("UPDATE profiles SET avatar_asset_id=?,updated_at=datetime('now') WHERE user_id=?").bind(assetId,me.id).run();
    } catch (error) {
      await deleteMedia(env,key);
      throw error;
    }
    if (previousAvatar?.avatar_asset_id) {
      const orphan = await env.DB.prepare(`UPDATE media_assets AS m SET status='deleted'
        WHERE m.id=? AND m.owner_id=? AND m.status='ready'
        AND NOT EXISTS(SELECT 1 FROM post_media pm WHERE pm.media_id=m.id)
        AND NOT EXISTS(SELECT 1 FROM profiles p WHERE p.avatar_asset_id=m.id)
        RETURNING object_key,thumbnail_object_key`).bind(previousAvatar.avatar_asset_id,me.id).first<{object_key:string;thumbnail_object_key:string|null}>();
      if (orphan) {
        try { await deleteMedia(env,orphan.object_key); if(orphan.thumbnail_object_key) await deleteMedia(env,orphan.thumbnail_object_key); } catch { /* The retired asset is inaccessible; storage cleanup can be retried. */ }
      }
    }
    return json({ ok: true, avatar_asset_id: assetId, avatar_url: "/v1/media/" + assetId });
  }




  if (url.pathname === "/v1/profile/me" && method === "GET") {
    const profile = await env.DB.prepare(`SELECT p.username,p.display_name,p.bio,p.avatar_asset_id,p.cover_theme,p.discoverable,
      (SELECT COUNT(*) FROM follows f WHERE f.creator_id=p.user_id) AS followers,
      (SELECT COUNT(*) FROM follows f WHERE f.follower_id=p.user_id) AS following,
      (SELECT COUNT(*) FROM posts x WHERE x.author_id=p.user_id AND x.status='published') AS posts
      FROM profiles p WHERE p.user_id=?`).bind(me.id).first();
    const interests = await env.DB.prepare("SELECT i.slug,i.label,ui.weight FROM user_interests ui JOIN interests i ON i.id=ui.interest_id WHERE ui.user_id=? ORDER BY i.label").bind(me.id).all();
    return json({ ok: true, profile, interests: interests.results });
  }

  if (url.pathname === "/v1/profile/me" && method === "PATCH") {
    const b = await body(req); if (!b) return fail("INVALID_BODY", "Send a valid JSON object.", 400);
    const display = text(b.displayName, 60), bio = text(b.bio, 280), coverTheme = text(b.coverTheme, 16);
    if (!display) return fail("INVALID_INPUT", "Display name is required.", 400);
    if (coverTheme && !["aurora","ocean","ember","forest","midnight"].includes(coverTheme)) return fail("INVALID_INPUT","Choose a valid profile cover theme.",400);
    await env.DB.prepare("UPDATE profiles SET display_name=?,bio=?,cover_theme=COALESCE(NULLIF(?,''),cover_theme),updated_at=datetime('now') WHERE user_id=?").bind(display, bio, coverTheme, me.id).run();
    return json({ ok: true, message: "Profile updated." });
  }

  if (url.pathname === "/v1/interests" && method === "GET") {
    const [all, chosen] = await Promise.all([
      env.DB.prepare("SELECT id,slug,label FROM interests WHERE active=1 ORDER BY label").all(),
      env.DB.prepare("SELECT interest_id FROM user_interests WHERE user_id=?").bind(me.id).all<{interest_id:string}>(),
    ]);
    return json({ ok: true, interests: all.results, selected: chosen.results.map(x => x.interest_id) });
  }

  if (url.pathname === "/v1/interests" && method === "PUT") {
    const b = await body(req); const ids = Array.isArray(b?.interestIds) ? [...new Set(b.interestIds.filter((x): x is string => typeof x === "string"))].slice(0, 20) : null;
    if (!ids) return fail("INVALID_INPUT", "interestIds must be an array.", 400);
    const statements = [env.DB.prepare("DELETE FROM user_interests WHERE user_id=?").bind(me.id)];
    for (const interestId of ids) statements.push(env.DB.prepare("INSERT INTO user_interests(user_id,interest_id,weight,source) SELECT ?,id,1,'user' FROM interests WHERE id=? AND active=1").bind(me.id, interestId));
    await env.DB.batch(statements);
    return json({ ok: true, selected: ids.length });
  }

  const reviewerEmails = (env.CISS_REVIEWER_EMAILS||"").split(",").map(x=>x.trim().toLowerCase()).filter(Boolean);
  const isReviewer = reviewerEmails.includes(me.email.toLowerCase());
  if (url.pathname === "/v1/moderation/me" && method === "GET") return json({ok:true,is_reviewer:isReviewer});
  if (url.pathname === "/v1/moderation/queue" && method === "GET") {
    if (!isReviewer) return fail("FORBIDDEN","You are not authorized to review content.",403);
    const rows = await env.DB.prepare(`SELECT c.id AS case_id,c.report_id,c.priority,c.status AS case_status,c.created_at,
      p.id AS post_id,p.body,p.visibility,p.created_at AS submitted_at,pr.username,pr.display_name,
      (SELECT json_group_array(json_object('id',m.id,'type',m.media_type,'mime_type',m.mime_type))
        FROM post_media pm JOIN media_assets m ON m.id=pm.media_id
        WHERE pm.post_id=p.id AND m.status='ready' ORDER BY pm.position) AS media,
      r.category AS report_category,r.details AS report_details,
      (SELECT COUNT(*) FROM reports r2 WHERE r2.post_id=p.id AND r2.status IN ('submitted','triaged','in_review')) AS open_report_count
      FROM moderation_cases c LEFT JOIN posts p ON p.id=c.post_id
      LEFT JOIN reports r ON r.id=c.report_id
      LEFT JOIN profiles pr ON pr.user_id=COALESCE(p.author_id,r.reported_user_id)
      WHERE c.status IN ('open','reviewing') AND (p.id IS NULL OR p.status NOT IN ('removed','deleted')) ORDER BY CASE c.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END,c.created_at ASC LIMIT 100`).all();
    return json({ok:true,cases:rows.results});
  }
  if (url.pathname === "/v1/moderation/my-cases" && method === "GET") {
    const rows = await env.DB.prepare(`SELECT c.id AS case_id,c.status,c.decision,c.decision_reason,p.id AS post_id,p.body,
      a.id AS appeal_id,a.status AS appeal_status,a.outcome_reason
      FROM moderation_cases c JOIN posts p ON p.id=c.post_id
      LEFT JOIN appeals a ON a.case_id=c.id AND a.appellant_id=? 
      WHERE p.author_id=? AND c.decision='remove' ORDER BY c.updated_at DESC LIMIT 50`).bind(me.id,me.id).all();
    return json({ok:true,cases:rows.results});
  }
  const appealCreateMatch = /^\/v1\/moderation\/cases\/([0-9a-f-]{36})\/appeal$/.exec(url.pathname);
  if (appealCreateMatch && method === "POST") {
    const b=await body(req), explanation=text(b?.explanation,2000);
    if(!explanation) return fail("INVALID_INPUT","Explain why you believe this decision should be reviewed.",400);
    const item=await env.DB.prepare("SELECT c.id,c.status,c.decision,p.author_id FROM moderation_cases c JOIN posts p ON p.id=c.post_id WHERE c.id=? AND p.author_id=?").bind(appealCreateMatch[1],me.id).first<{id:string;status:string;decision:string|null;author_id:string}>();
    if(!item||item.status!=="closed"||item.decision!=="remove") return fail("NOT_FOUND","This moderation decision cannot be appealed.",404);
    const existing=await env.DB.prepare("SELECT id FROM appeals WHERE case_id=? AND appellant_id=?").bind(item.id,me.id).first();
    if(existing) return fail("CONFLICT","An appeal has already been submitted for this decision.",409);
    const appealId=id();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO appeals(id,case_id,appellant_id,explanation) VALUES(?,?,?,?)").bind(appealId,item.id,me.id,explanation),
      env.DB.prepare("UPDATE moderation_cases SET status='appealed',updated_at=datetime('now') WHERE id=?").bind(item.id)
    ]);
    return json({ok:true,appeal_id:appealId},201);
  }
  if (url.pathname === "/v1/moderation/appeals" && method === "GET") {
    if(!isReviewer) return fail("FORBIDDEN","You are not authorized to review appeals.",403);
    const rows=await env.DB.prepare(`SELECT a.id AS appeal_id,a.explanation,a.created_at,c.id AS case_id,p.id AS post_id,p.body,
      pr.username,pr.display_name FROM appeals a JOIN moderation_cases c ON c.id=a.case_id
      JOIN posts p ON p.id=c.post_id JOIN profiles pr ON pr.user_id=p.author_id
      WHERE a.status='pending' ORDER BY a.created_at ASC LIMIT 100`).all();
    return json({ok:true,appeals:rows.results});
  }
  const appealDecisionMatch = /^\/v1\/moderation\/appeals\/([0-9a-f-]{36})\/decision$/.exec(url.pathname);
  if(appealDecisionMatch && method==="POST") {
    if(!isReviewer) return fail("FORBIDDEN","You are not authorized to review appeals.",403);
    const b=await body(req), decision=text(b?.decision,20), reason=text(b?.reason,1000);
    if(!["upheld","overturned"].includes(decision)||!reason) return fail("INVALID_INPUT","Choose upheld or overturned and provide a reason.",400);
    const item=await env.DB.prepare("SELECT a.id,a.case_id,a.appellant_id,c.post_id FROM appeals a JOIN moderation_cases c ON c.id=a.case_id WHERE a.id=? AND a.status='pending'").bind(appealDecisionMatch[1]).first<{id:string;case_id:string;appellant_id:string;post_id:string|null}>();
    if(!item||!item.post_id) return fail("NOT_FOUND","Pending appeal not found.",404);
    const statements = [
      env.DB.prepare("UPDATE appeals SET status=?,reviewer_id=?,outcome_reason=?,resolved_at=datetime('now') WHERE id=?").bind(decision,me.id,reason,item.id),
      env.DB.prepare("UPDATE moderation_cases SET status='closed',decision=?,decision_reason=?,updated_at=datetime('now') WHERE id=?").bind(decision==="overturned"?"approve":"remove",reason,item.case_id),
      env.DB.prepare("UPDATE posts SET status=?,published_at=CASE WHEN ?='published' THEN datetime('now') ELSE published_at END,updated_at=datetime('now') WHERE id=?").bind(decision==="overturned"?"published":"removed",decision==="overturned"?"published":"removed",item.post_id),
      env.DB.prepare("UPDATE moderation_cases SET status='closed',decision=?,decision_reason=?,updated_at=datetime('now') WHERE post_id=? AND status IN ('open','reviewing')").bind(decision==="overturned"?"approve":"remove",reason,item.post_id),
      env.DB.prepare("UPDATE reports SET status=? WHERE post_id=? AND status IN ('submitted','triaged','in_review')").bind(decision==="overturned"?"dismissed":"resolved",item.post_id),
      env.DB.prepare("INSERT INTO moderation_actions(id,case_id,actor_id,action,reason) VALUES(?,?,?,?,?)").bind(id(),item.case_id,me.id,decision==="overturned"?"restore_content":"remove_content",reason),
      env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,post_id) VALUES(?,?,?,'moderation',?)").bind(id(),item.appellant_id,me.id,item.post_id)
    ];
    if(decision==="overturned") statements.push(env.DB.prepare("UPDATE user_restrictions SET expires_at=datetime('now') WHERE case_id=?").bind(item.case_id));
    await env.DB.batch(statements);
    return json({ok:true,decision});
  }

  const moderationDecisionMatch = /^\/v1\/moderation\/cases\/([0-9a-f-]{36})\/decision$/.exec(url.pathname);
  if (moderationDecisionMatch && method === "POST") {
    if (!isReviewer) return fail("FORBIDDEN","You are not authorized to review content.",403);
    const b=await body(req), decision=text(b?.decision,20), reason=text(b?.reason,1000);
    if (!["approve","remove"].includes(decision)||!reason) return fail("INVALID_INPUT","Choose approve or remove and provide a reason.",400);
    const item=await env.DB.prepare("SELECT c.id,c.post_id,c.status,p.status AS post_status FROM moderation_cases c JOIN posts p ON p.id=c.post_id WHERE c.id=?").bind(moderationDecisionMatch[1]).first<{id:string;post_id:string|null;status:string;post_status:string}>();
    if(!item||!item.post_id||!["open","reviewing"].includes(item.status)) return fail("NOT_FOUND","Review case not found or already decided.",404);
    const action=decision==="approve"?"no_action":"remove_content";
    const owner = await env.DB.prepare("SELECT author_id FROM posts WHERE id=?").bind(item.post_id).first<{author_id:string}>();
    const statements = [
      env.DB.prepare("UPDATE posts SET status=?,published_at=CASE WHEN ?='published' THEN datetime('now') ELSE published_at END,updated_at=datetime('now') WHERE id=?").bind(decision==="approve"?"published":"removed",decision==="approve"?"published":"removed",item.post_id),
      env.DB.prepare("UPDATE moderation_cases SET status='closed',decision=?,decision_reason=?,updated_at=datetime('now') WHERE post_id=? AND status IN ('open','reviewing','appealed')").bind(decision,reason,item.post_id),
      env.DB.prepare("UPDATE reports SET status=? WHERE post_id=? AND status IN ('submitted','triaged','in_review')").bind(decision==="approve"?"dismissed":"resolved",item.post_id),
      env.DB.prepare("INSERT INTO moderation_actions(id,case_id,actor_id,action,reason) VALUES(?,?,?,?,?)").bind(id(),item.id,me.id,action,reason)
    ];
    if(owner?.author_id && owner.author_id!==me.id) statements.push(env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,post_id) VALUES(?,?,?,'moderation',?)").bind(id(),owner.author_id,me.id,item.post_id));
    await env.DB.batch(statements);
    return json({ok:true,decision});
  }

  if (url.pathname === "/v1/posts" && method === "POST") {
    if (await overSocialLimit(env,me.id,"post-create",5,60)) return fail("RATE_LIMITED","You are posting too quickly. Try again in a minute.",429);
    const b = await body(req); if (!b) return fail("INVALID_BODY", "Send a valid JSON object.", 400);
    const content = text(b.body, 5000), visibility = text(b.visibility, 12) || "public";
    const communitySlug = text(b.community_slug, 64).toLowerCase();
    let communityId: string | null = null;
    if (communitySlug) {
      const target = await env.DB.prepare("SELECT id,visibility,status FROM communities WHERE slug=?").bind(communitySlug).first<{id:string;visibility:string;status:string}>();
      if (!target || target.status !== "active") return fail("COMMUNITY_NOT_FOUND","Community not found.",404);
      const member = await env.DB.prepare("SELECT status FROM community_members WHERE community_id=? AND user_id=?").bind(target.id,me.id).first<{status:string}>();
      if (member?.status !== "active") return fail("COMMUNITY_MEMBERSHIP_REQUIRED","Join this community before posting.",403);
      if (target.visibility === "private" && visibility !== "private") return fail("PRIVATE_COMMUNITY_POST","Posts in private communities must remain private.",400);
      communityId = target.id;
    }
    const mediaIds = Array.isArray(b.media_ids) ? b.media_ids.filter((v): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v)).slice(0,4) : [];
    if (!content && mediaIds.length===0) return fail("INVALID_INPUT", "Add text or at least one image.", 400);
    if (Array.isArray(b.media_ids) && mediaIds.length !== b.media_ids.length) return fail("INVALID_INPUT","Invalid media selection.",400);
    if (mediaIds.length > 4) return fail("INVALID_INPUT","A post can contain up to four images.",400);
    if (!["public", "followers", "private"].includes(visibility)) return fail("INVALID_INPUT", "Invalid post visibility.", 400);
    const restriction = await env.DB.prepare("SELECT expires_at FROM user_restrictions WHERE user_id=? AND julianday(expires_at)>julianday('now') ORDER BY expires_at DESC LIMIT 1").bind(me.id).first<{expires_at:string}>();
    if (restriction) return fail("POSTING_RESTRICTED","Your posting access is temporarily restricted until "+restriction.expires_at+". You can still browse VYRO and appeal a moderation decision.",403);
    if (mediaIds.length) {
      const owned = await env.DB.prepare("SELECT COUNT(*) AS total FROM media_assets WHERE owner_id=? AND status='ready' AND media_type IN ('image','video') AND id IN ("+mediaIds.map(()=>"?").join(",")+")").bind(me.id,...mediaIds).first<{total:number}>();
      if ((owned?.total||0)!==mediaIds.length) return fail("INVALID_MEDIA","One or more selected images are unavailable.",400);
    }
    const postId = id(), queueId = id(), postType=mediaIds.length?"media":"text";
    const statements = [
      env.DB.prepare("INSERT INTO posts(id,author_id,body,post_type,visibility,status,published_at,community_id) VALUES(?,?,?,?,?,'published',datetime('now'),?)").bind(postId,me.id,content,postType,visibility,communityId),
      env.DB.prepare("INSERT INTO moderation_bot_queue(id,post_id) VALUES(?,?)").bind(queueId,postId)
    ];
    mediaIds.forEach((mediaId,position)=>statements.push(env.DB.prepare("INSERT INTO post_media(post_id,media_id,position) VALUES(?,?,?)").bind(postId,mediaId,position)));
    await env.DB.batch(statements);
    return json({ ok: true, moderation_status:"published_scanning", post: { id: postId, body: content, visibility, community_id:communityId, status:"published", post_type:postType, media_ids:mediaIds, createdAt: new Date().toISOString() } }, 201);
  }

  if (url.pathname === "/v1/posts/mine" && method === "GET") {
    const limit = params(url);
    const rows = await env.DB.prepare(`SELECT p.id,p.body,COALESCE(p.published_at,p.created_at) AS published_at,p.status,pr.username,pr.display_name,pr.avatar_asset_id,(SELECT json_group_array(json_object('id',m.id,'type',m.media_type,'mime_type',m.mime_type,'thumbnail_url',CASE WHEN m.thumbnail_object_key IS NOT NULL THEN '/v1/media/'||m.id||'/thumbnail' ELSE NULL END,'url','/v1/media/'||m.id)) FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=p.id AND m.status='ready' ORDER BY pm.position) AS media,
      (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='visible') AS comment_count,
      (SELECT COUNT(DISTINCT re.user_id) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='view' AND re.user_id<>p.author_id) AS view_count,
      EXISTS(SELECT 1 FROM reactions r WHERE r.post_id=p.id AND r.user_id=?) AS liked,
      EXISTS(SELECT 1 FROM bookmarks bm WHERE bm.post_id=p.id AND bm.user_id=?) AS bookmarked
      FROM posts p JOIN profiles pr ON pr.user_id=p.author_id
      WHERE p.author_id=? AND p.status IN ('published','limited')
      ORDER BY COALESCE(p.published_at,p.created_at) DESC LIMIT ?`).bind(me.id,me.id,me.id,limit).all();
    return json({ ok: true, posts: rows.results });
  }

  if (url.pathname === "/v1/discovery/interests" && method === "GET") {
    const rows = await env.DB.prepare(`SELECT i.slug,i.label,CASE WHEN ui.user_id IS NULL THEN 0 ELSE 1 END AS selected
      FROM interests i LEFT JOIN user_interests ui ON ui.interest_id=i.id AND ui.user_id=?
      WHERE i.active=1 ORDER BY i.label COLLATE NOCASE`).bind(me.id).all();
    return json({ok:true, interests:rows.results});
  }
  if (url.pathname === "/v1/discovery/interests" && method === "PUT") {
    const b=await body(req); if(!b||!Array.isArray(b.slugs))return fail("INVALID_INPUT","Send an array of interest slugs.",400);
    const slugs=[...new Set(b.slugs.filter((v):v is string=>typeof v==="string").map(v=>v.trim().toLowerCase()).filter(Boolean))].slice(0,12);
    if(slugs.length!==b.slugs.length)return fail("INVALID_INPUT","Choose up to 12 valid interests.",400);
    const valid=await env.DB.prepare("SELECT COUNT(*) AS total FROM interests WHERE active=1 AND slug IN ("+slugs.map(()=>"?").join(",")+")").bind(...slugs).first<{total:number}>();
    if((valid?.total||0)!==slugs.length)return fail("INVALID_INPUT","One or more interests are unavailable.",400);
    const statements=[env.DB.prepare("DELETE FROM user_interests WHERE user_id=? AND source='user'").bind(me.id),
      ...slugs.map(slug=>env.DB.prepare(`INSERT INTO user_interests(user_id,interest_id,weight,source) SELECT ?,id,1,'user' FROM interests WHERE slug=? AND active=1
        ON CONFLICT(user_id,interest_id) DO UPDATE SET weight=1,source='user',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`).bind(me.id,slug))];
    await env.DB.batch(statements);
    return json({ok:true,selected:slugs});
  }
  if (url.pathname === "/v1/discovery/creators" && method === "GET") {
    const rows=await env.DB.prepare(`SELECT p.username,p.display_name,p.bio,p.avatar_asset_id,
      (SELECT COUNT(*) FROM follows f WHERE f.creator_id=p.user_id) AS followers,
      EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.creator_id=p.user_id) AS following,
      (SELECT COUNT(*) FROM posts po WHERE po.author_id=p.user_id AND po.status='published') AS posts
      FROM profiles p JOIN users u ON u.id=p.user_id
      WHERE p.user_id<>? AND p.discoverable=1 AND u.status='active'
      AND NOT EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.creator_id=p.user_id)
      AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=p.user_id) OR (b.blocker_id=p.user_id AND b.blocked_id=?))
      ORDER BY (CASE WHEN EXISTS(SELECT 1 FROM posts po WHERE po.author_id=p.user_id AND po.status='published' AND julianday(po.published_at)>julianday('now','-14 days')) THEN 30 ELSE 0 END)
        + (1.0/(1+(SELECT COUNT(*) FROM follows f WHERE f.creator_id=p.user_id))*20)
        + (SELECT COUNT(*) FROM user_interests ui JOIN interests i ON i.id=ui.interest_id WHERE ui.user_id=? AND (lower(p.bio) LIKE '%'||lower(i.slug)||'%' OR lower(p.bio) LIKE '%'||lower(i.label)||'%'))*5 DESC,
      followers ASC LIMIT 24`).bind(me.id,me.id,me.id,me.id,me.id,me.id).all();
    return json({ok:true,creators:rows.results});
  }
  if (url.pathname === "/v1/shorts" && method === "GET") {
    const limit=params(url), before=text(url.searchParams.get("before"),64);
    const rows=await env.DB.prepare(`SELECT p.id,p.body,p.post_type,p.visibility,p.published_at,p.author_id,
      pr.username,pr.display_name,pr.avatar_asset_id,
      (SELECT json_group_array(json_object('id',m.id,'type',m.media_type,'mime_type',m.mime_type,'thumbnail_url',CASE WHEN m.thumbnail_object_key IS NOT NULL THEN '/v1/media/'||m.id||'/thumbnail' ELSE NULL END,'url','/v1/media/'||m.id)) FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=p.id AND m.status='ready' AND m.media_type='video' ORDER BY pm.position) AS media,
      (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='visible') AS comment_count,
      (SELECT COUNT(DISTINCT re.user_id) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='view' AND re.user_id<>p.author_id) AS view_count,
      EXISTS(SELECT 1 FROM reactions r WHERE r.post_id=p.id AND r.user_id=?) AS liked,
      EXISTS(SELECT 1 FROM bookmarks bm WHERE bm.post_id=p.id AND bm.user_id=?) AS bookmarked
      FROM posts p JOIN profiles pr ON pr.user_id=p.author_id
      WHERE p.status='published' AND p.visibility='public' AND ${blockedSql}
      AND (p.community_id IS NULL OR EXISTS(SELECT 1 FROM communities cp WHERE cp.id=p.community_id AND cp.visibility='public'))
      AND EXISTS(SELECT 1 FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=p.id AND m.media_type='video' AND m.status='ready')
      AND NOT EXISTS(SELECT 1 FROM user_feedback uf WHERE uf.user_id=? AND uf.post_id=p.id AND uf.feedback_type IN ('hide','not_interested'))
      AND (?='' OR p.published_at<?)
      ORDER BY (SELECT COUNT(*) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='impression' AND julianday(re.created_at)>julianday('now','-7 days')) ASC,p.published_at DESC LIMIT ?`)
      .bind(me.id,me.id,me.id,me.id,me.id,before,before,limit).all();
    const items=rows.results as Record<string,unknown>[];
    if(items.length)await env.DB.batch(items.map(p=>env.DB.prepare("INSERT INTO ranking_events(id,user_id,post_id,event_type) VALUES(?,?,?,'impression')").bind(id(),me.id,p.id)));
    return json({ok:true,posts:items,nextCursor:items.length===limit?items[items.length-1].published_at:null});
  }

  if (url.pathname === "/v1/feed" && method === "GET") {
    const limit = params(url), requestedTab=url.searchParams.get("tab"), tab=requestedTab==="following"?"following":requestedTab==="trending"?"trending":"for-you";
    const before = text(url.searchParams.get("before"), 64);
    const followClause = tab === "following" ? "AND EXISTS (SELECT 1 FROM follows f WHERE f.follower_id=? AND f.creator_id=p.author_id)" : tab === "trending" ? "AND julianday(p.published_at)>julianday('now','-30 days')" : "";
    const rows = await env.DB.prepare(`SELECT p.id,p.body,p.post_type,p.visibility,p.published_at,p.author_id,
      pr.username,pr.display_name,pr.avatar_asset_id,(SELECT json_group_array(json_object('id',m.id,'type',m.media_type,'mime_type',m.mime_type,'thumbnail_url',CASE WHEN m.thumbnail_object_key IS NOT NULL THEN '/v1/media/'||m.id||'/thumbnail' ELSE NULL END,'url','/v1/media/'||m.id)) FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=p.id AND m.status='ready' ORDER BY pm.position) AS media,
      (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='visible') AS comment_count,
      (SELECT COUNT(DISTINCT re.user_id) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='view' AND re.user_id<>p.author_id) AS view_count,
      EXISTS(SELECT 1 FROM reactions r WHERE r.post_id=p.id AND r.user_id=?) AS liked,
      EXISTS(SELECT 1 FROM bookmarks bm WHERE bm.post_id=p.id AND bm.user_id=?) AS bookmarked,
      EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.creator_id=p.author_id) AS following_author,
      (SELECT COUNT(*) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='impression' AND julianday(re.created_at)>julianday('now','-7 days')) AS recent_impressions,
      (SELECT COUNT(*) FROM follows f2 WHERE f2.creator_id=p.author_id) AS creator_followers
      FROM posts p JOIN profiles pr ON pr.user_id=p.author_id
      WHERE p.status='published' AND ${blockedSql}
      AND (p.community_id IS NULL OR EXISTS(SELECT 1 FROM communities cp WHERE cp.id=p.community_id AND cp.visibility='public'))
      AND (p.visibility='public' OR (p.visibility='followers' AND EXISTS(SELECT 1 FROM follows f3 WHERE f3.follower_id=? AND f3.creator_id=p.author_id)))
      AND NOT EXISTS(SELECT 1 FROM user_feedback uf WHERE uf.user_id=? AND uf.post_id=p.id AND uf.feedback_type IN ('hide','not_interested'))
      ${followClause} ${before ? "AND p.published_at < ?" : ""}
      ORDER BY ${tab === "following" ? "p.published_at DESC" : tab === "trending" ? "(recent_impressions*3 + creator_followers + like_count*2 + comment_count*3) DESC,p.published_at DESC" : "(CASE WHEN EXISTS(SELECT 1 FROM follows fx WHERE fx.follower_id=? AND fx.creator_id=p.author_id) THEN 100 ELSE 0 END) + (SELECT COUNT(*) FROM user_interests ui JOIN interests i ON i.id=ui.interest_id WHERE ui.user_id=? AND (lower(p.body) LIKE '%#'||lower(i.slug)||'%' OR lower(p.body) LIKE '%'||lower(i.label)||'%'))*8 + (1.0/(1+recent_impressions))*20 + (CASE WHEN julianday(p.published_at)>julianday('now','-7 days') THEN 8 ELSE 0 END) DESC, p.published_at DESC"}
      LIMIT ?`).bind(
        me.id, me.id, me.id, me.id, me.id, me.id, me.id,
        ...(tab === "following" ? [me.id] : tab === "trending" ? [] : [me.id, me.id]),
        ...(before ? [before] : []), limit
      ).all();
    const feedItems = rows.results as Record<string, unknown>[];
    const eventStmts = feedItems.map(post => env.DB.prepare("INSERT INTO ranking_events(id,user_id,post_id,event_type) VALUES(?,?,?,'impression')").bind(id(), me.id, post.id));
    if (eventStmts.length) await env.DB.batch(eventStmts);
    return json({ ok: true, tab, posts: feedItems, nextCursor: feedItems.length === limit ? feedItems[feedItems.length - 1].published_at : null });
  }

  const postMatch = /^\/v1\/posts\/([0-9a-f-]{36})(?:\/(like|comments|bookmark|feedback|report|view|media)(?:\/([0-9a-f-]{36}))?)?$/.exec(url.pathname);
  if (postMatch) {
    const postId = postMatch[1], action = postMatch[2] ?? "", commentId = postMatch[3] ?? "";
    const post = await env.DB.prepare("SELECT p.id,p.author_id,p.visibility,p.status,p.community_id FROM posts p WHERE p.id=?").bind(postId).first<{id:string;author_id:string;visibility:string;status:string;community_id:string|null}>();
    if (!post || (post.status !== "published" && post.author_id !== me.id)) return fail("NOT_FOUND", "Post not found.", 404);
    if (post.author_id === me.id && (action === "media" || method === "PATCH")) {
      const restriction = await env.DB.prepare("SELECT expires_at FROM user_restrictions WHERE user_id=? AND julianday(expires_at)>julianday('now') ORDER BY expires_at DESC LIMIT 1").bind(me.id).first<{expires_at:string}>();
      if (restriction) return fail("POSTING_RESTRICTED","Your posting access is temporarily restricted until "+restriction.expires_at+".",403);
    }
    if (post.status !== "published" && action && action !== "media") return fail("NOT_FOUND", "Post not found.", 404);
    if (post.community_id) {
      const communityAccess = await env.DB.prepare("SELECT c.visibility,cm.status FROM communities c LEFT JOIN community_members cm ON cm.community_id=c.id AND cm.user_id=? WHERE c.id=? AND c.status='active'").bind(me.id,post.community_id).first<{visibility:string;status:string|null}>();
      if (!communityAccess || (communityAccess.visibility === "private" && communityAccess.status !== "active")) return fail("NOT_FOUND","Post not found.",404);
    }
    if (post.author_id !== me.id) {
      const access = await env.DB.prepare("SELECT EXISTS(SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)) AS blocked, EXISTS(SELECT 1 FROM follows WHERE follower_id=? AND creator_id=?) AS follows").bind(me.id,post.author_id,post.author_id,me.id,me.id,post.author_id).first<{blocked:number;follows:number}>();
      if (access?.blocked || post.visibility === "private" || (post.visibility === "followers" && !access?.follows)) return fail("NOT_FOUND", "Post not found.", 404);
    }
    if (!action && method === "GET") {
      const item = await env.DB.prepare("SELECT p.id,p.body,p.published_at,p.visibility,pr.username,pr.display_name,pr.avatar_asset_id,(SELECT json_group_array(json_object('id',m.id,'type',m.media_type,'mime_type',m.mime_type,'thumbnail_url',CASE WHEN m.thumbnail_object_key IS NOT NULL THEN '/v1/media/'||m.id||'/thumbnail' ELSE NULL END,'url','/v1/media/'||m.id)) FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=p.id AND m.status='ready' ORDER BY pm.position) AS media,(SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count,(SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='visible') AS comment_count,(SELECT COUNT(DISTINCT re.user_id) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='view' AND re.user_id<>p.author_id) AS view_count,EXISTS(SELECT 1 FROM reactions r WHERE r.post_id=p.id AND r.user_id=?) AS liked,EXISTS(SELECT 1 FROM bookmarks b WHERE b.post_id=p.id AND b.user_id=?) AS bookmarked FROM posts p JOIN profiles pr ON pr.user_id=p.author_id WHERE p.id=?").bind(me.id,me.id,postId).first();
      return json({ ok: true, post: item });
    }
    if (action === "media" && method === "PUT") {
      if (post.author_id !== me.id) return fail("FORBIDDEN", "You can only change media on your own posts.", 403);
      if (post.status !== "published" && post.status !== "limited") return fail("NOT_FOUND", "Post not found.", 404);
      const b = await body(req);
      if (!b || !Array.isArray(b.media_ids)) return fail("INVALID_BODY", "media_ids must be an array.", 400);
      const mediaIds = b.media_ids.filter((v): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v));
      if (mediaIds.length !== b.media_ids.length || mediaIds.length > 4 || new Set(mediaIds).size !== mediaIds.length) {
        return fail("INVALID_MEDIA", "Choose up to four unique media files.", 400);
      }
      if (mediaIds.length) {
        const owned = await env.DB.prepare("SELECT COUNT(*) AS total FROM media_assets WHERE owner_id=? AND status='ready' AND media_type IN ('image','video') AND id IN ("+mediaIds.map(()=>"?").join(",")+")")
          .bind(me.id,...mediaIds).first<{total:number}>();
        if ((owned?.total||0) !== mediaIds.length) return fail("INVALID_MEDIA", "One or more selected media files are unavailable.", 400);
      }
      const previous = await env.DB.prepare("SELECT m.id,m.object_key,m.thumbnail_object_key FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=?")
        .bind(postId).all<{id:string;object_key:string;thumbnail_object_key:string|null}>();
      const statements = [env.DB.prepare("DELETE FROM post_media WHERE post_id=?").bind(postId)];
      statements.unshift(
        env.DB.prepare("UPDATE posts SET status='published',published_at=COALESCE(published_at,datetime('now')),updated_at=datetime('now') WHERE id=? AND author_id=?").bind(postId,me.id),
        env.DB.prepare("INSERT INTO moderation_bot_queue(id,post_id) VALUES(?,?) ON CONFLICT(post_id) DO UPDATE SET status='pending',attempts=0,next_attempt_at=datetime('now'),last_error=NULL,updated_at=datetime('now')").bind(id(),postId)
      );
      mediaIds.forEach((mediaId,position)=>statements.push(env.DB.prepare("INSERT INTO post_media(post_id,media_id,position) VALUES(?,?,?)").bind(postId,mediaId,position)));
      await env.DB.batch(statements);
      if (hasMediaStorage(env)) {
        for (const oldMedia of previous.results) {
          if (mediaIds.includes(oldMedia.id)) continue;
          const orphan = await env.DB.prepare(`UPDATE media_assets AS m SET status='deleted'
            WHERE m.id=? AND m.owner_id=? AND m.status='ready'
            AND NOT EXISTS(SELECT 1 FROM post_media pm WHERE pm.media_id=m.id)
            AND NOT EXISTS(SELECT 1 FROM profiles p WHERE p.avatar_asset_id=m.id)
            RETURNING object_key,thumbnail_object_key`).bind(oldMedia.id,me.id).first<{object_key:string;thumbnail_object_key:string|null}>();
          if (orphan) {
            try { await deleteMedia(env,orphan.object_key); if(orphan.thumbnail_object_key) await deleteMedia(env,orphan.thumbnail_object_key); } catch { /* Deleted metadata prevents further reads; retry is available via DELETE /v1/media/:id. */ }
          }
        }
      }
      return json({ok:true,media_ids:mediaIds,moderation_status:"published_scanning"});
    }
    if (!action && method === "PATCH") {
      if (post.author_id !== me.id) return fail("FORBIDDEN", "You can only edit your own posts.", 403);
      if (!reviewerEmails.length) return fail("CISS_NOT_CONFIGURED","Post updates are paused until at least one content reviewer is configured.",503);
      const b = await body(req), content = text(b?.body, 5000);
      if (!content) return fail("INVALID_INPUT", "Post text cannot be empty.", 400);
      await env.DB.batch([
        env.DB.prepare("UPDATE posts SET body=?,status='published',published_at=COALESCE(published_at,datetime('now')),updated_at=datetime('now') WHERE id=? AND author_id=?").bind(content,postId,me.id),
        env.DB.prepare("INSERT INTO moderation_bot_queue(id,post_id) VALUES(?,?) ON CONFLICT(post_id) DO UPDATE SET status='pending',attempts=0,next_attempt_at=datetime('now'),last_error=NULL,updated_at=datetime('now')").bind(id(),postId)
      ]);
      return json({ ok: true, moderation_status:"published_scanning", post: { id: postId, body: content, status:"published" } });
    }
    if (!action && method === "DELETE") {
      if (post.author_id !== me.id) return fail("FORBIDDEN", "You can only delete your own posts.", 403);
      const attached = await env.DB.prepare("SELECT m.id,m.object_key,m.thumbnail_object_key FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=?")
        .bind(postId).all<{id:string;object_key:string;thumbnail_object_key:string|null}>();
      await env.DB.batch([
        env.DB.prepare("UPDATE posts SET status='deleted',updated_at=datetime('now') WHERE id=? AND author_id=?").bind(postId,me.id),
        env.DB.prepare("UPDATE moderation_cases SET status='closed',decision='withdrawn',decision_reason='Author deleted the post before review.',updated_at=datetime('now') WHERE post_id=? AND status IN ('open','reviewing')").bind(postId),
        env.DB.prepare("DELETE FROM post_media WHERE post_id=?").bind(postId)
      ]);
      if (hasMediaStorage(env)) {
        for (const oldMedia of attached.results) {
          const orphan = await env.DB.prepare(`UPDATE media_assets AS m SET status='deleted'
            WHERE m.id=? AND m.owner_id=? AND m.status='ready'
            AND NOT EXISTS(SELECT 1 FROM post_media pm WHERE pm.media_id=m.id)
            AND NOT EXISTS(SELECT 1 FROM profiles p WHERE p.avatar_asset_id=m.id)
            RETURNING object_key,thumbnail_object_key`).bind(oldMedia.id,me.id).first<{object_key:string;thumbnail_object_key:string|null}>();
          if (orphan) {
            try { await deleteMedia(env,orphan.object_key); if(orphan.thumbnail_object_key) await deleteMedia(env,orphan.thumbnail_object_key); } catch { /* Owner can retry with DELETE /v1/media/:id. */ }
          }
        }
      }
      return json({ ok: true, deleted: true });
    }
    if (action === "view" && method === "POST") {
      if (post.author_id !== me.id) await env.DB.prepare("INSERT INTO ranking_events(id,user_id,post_id,event_type) SELECT ?,?,?,'view' WHERE NOT EXISTS (SELECT 1 FROM ranking_events WHERE user_id=? AND post_id=? AND event_type='view' AND julianday(created_at)>julianday('now','-1 day'))").bind(id(),me.id,postId,me.id,postId).run();
      return json({ ok: true });
    }
    if (action === "like" && method === "POST") {
      const result = await env.DB.prepare("INSERT OR IGNORE INTO reactions(user_id,post_id,reaction_type) VALUES(?,?,'like')").bind(me.id, postId).run();
      if (Number(result.meta?.changes || 0) > 0) {
        const statements=[env.DB.prepare("INSERT INTO ranking_events(id,user_id,post_id,event_type) VALUES(?,?,?,'like')").bind(id(),me.id,postId)];
        if(post.author_id!==me.id)statements.push(env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,post_id) VALUES(?,?,?,'like',?)").bind(id(),post.author_id,me.id,postId));
        await env.DB.batch(statements);
      }
      return json({ ok: true, liked: true });
    }
    if (action === "like" && method === "DELETE") {
      await env.DB.prepare("DELETE FROM reactions WHERE user_id=? AND post_id=?").bind(me.id, postId).run();
      return json({ ok: true, liked: false });
    }
    if (action === "bookmark" && method === "POST") {
      const b=await body(req),collection=text(b?.collection,32)||"Saved";
      await env.DB.prepare("INSERT OR IGNORE INTO bookmarks(user_id,post_id) VALUES(?,?)").bind(me.id,postId).run();
      await env.DB.prepare("UPDATE bookmarks SET collection_name=? WHERE user_id=? AND post_id=?").bind(collection,me.id,postId).run();
      return json({ ok: true, bookmarked: true, collection });
    }
    if (action === "bookmark" && method === "DELETE") {
      await env.DB.prepare("DELETE FROM bookmarks WHERE user_id=? AND post_id=?").bind(me.id, postId).run();
      return json({ ok: true, bookmarked: false });
    }
    if (action === "comments" && method === "GET") {
      const comments = await env.DB.prepare("SELECT c.id,c.parent_id,c.author_id,c.body,c.created_at,p.username,p.display_name,CASE WHEN c.author_id=? OR ?=post.author_id THEN 1 ELSE 0 END AS can_delete FROM comments c JOIN profiles p ON p.user_id=c.author_id JOIN posts post ON post.id=c.post_id WHERE c.post_id=? AND c.status='visible' AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=c.author_id) OR (b.blocker_id=c.author_id AND b.blocked_id=?)) ORDER BY c.created_at ASC LIMIT 100").bind(me.id,me.id,postId,me.id,me.id).all();
      return json({ ok: true, comments: comments.results });
    }
    if (action === "comments" && commentId && method === "DELETE") {
      if(await overSocialLimit(env,me.id,"comment-delete",20,60))return fail("RATE_LIMITED","Too many comment actions. Try again in a minute.",429);
      const target=await env.DB.prepare("SELECT c.id,c.author_id,c.parent_id FROM comments c WHERE c.id=? AND c.post_id=? AND c.status='visible'").bind(commentId,postId).first<{id:string;author_id:string;parent_id:string|null}>();
      if(!target)return fail("NOT_FOUND","Comment not found.",404);
      if(target.author_id!==me.id&&post.author_id!==me.id)return fail("FORBIDDEN","You can only remove your own comment or a comment on your post.",403);
      const result=await env.DB.prepare("UPDATE comments SET status='removed' WHERE (id=? OR (? IS NULL AND parent_id=?)) AND status='visible'").bind(commentId,target.parent_id,commentId).run();
      return json({ok:true,removed_count:Number(result.meta?.changes||0)});
    }
    if (action === "comments" && method === "POST") {
      if (await overSocialLimit(env,me.id,"comment-create",12,60)) return fail("RATE_LIMITED","You are commenting too quickly. Try again in a minute.",429);
      const b = await body(req), comment = text(b?.body, 1200);
      const parentId = text(b?.parentId, 64);
      let notificationRecipient = post.author_id;
      if (!comment) return fail("INVALID_INPUT", "Comment cannot be empty.", 400);
      if (parentId) {
        const parent = await env.DB.prepare("SELECT id,parent_id,author_id FROM comments WHERE id=? AND post_id=? AND status='visible'").bind(parentId, postId).first<{id:string;parent_id:string|null;author_id:string}>();
        if (!parent) return fail("NOT_FOUND", "The comment you're replying to is no longer available.", 404);
        if (parent.parent_id) return fail("INVALID_INPUT", "Replies can only be made to a comment, not another reply.", 400);
        notificationRecipient = parent.author_id;
      }
      if(parentId){
        const parentBlocked=await env.DB.prepare("SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)").bind(me.id,notificationRecipient,notificationRecipient,me.id).first();
        if(parentBlocked)return fail("NOT_FOUND","The comment you're replying to is unavailable.",404);
      }
      const commentId = id();
      const statements=[env.DB.prepare("INSERT INTO comments(id,post_id,author_id,parent_id,body) VALUES(?,?,?,?,?)").bind(commentId, postId, me.id, parentId || null, comment),env.DB.prepare("INSERT INTO ranking_events(id,user_id,post_id,event_type) VALUES(?,?,?,'comment')").bind(id(),me.id,postId)];
      if(notificationRecipient&&notificationRecipient!==me.id)statements.push(env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,post_id,comment_id) VALUES(?,?,?,?,?,?)").bind(id(),notificationRecipient,me.id,parentId ? "reply" : "comment",postId,commentId));
      await env.DB.batch(statements);
      return json({ ok: true, comment: { id: commentId, parent_id: parentId || null, body: comment } }, 201);
    }
    if (action === "feedback" && method === "POST") {
      const b = await body(req), kind = text(b?.type, 24);
      if (!["hide","not_interested","show_less","show_more"].includes(kind)) return fail("INVALID_INPUT", "Unsupported feed feedback.", 400);
      await env.DB.prepare("INSERT INTO user_feedback(id,user_id,post_id,feedback_type) VALUES(?,?,?,?)").bind(id(), me.id, postId, kind).run();
      return json({ ok: true });
    }
    if (action === "report" && method === "POST") {
      if (await overSocialLimit(env,me.id,"report-create",5,3600)) return fail("RATE_LIMITED","You have reached the report limit. Try again later.",429);
      const b = await body(req), category = text(b?.category, 40), details = text(b?.details, 1000);
      if (!["spam","harassment","hate","violence","sexual_content","self_harm","misinformation","copyright","other"].includes(category)) return fail("INVALID_INPUT", "Choose a valid report category.", 400);
      const reportId = id(), caseId = id();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO reports(id,reporter_id,post_id,reported_user_id,category,details) VALUES(?,?,?,?,?,?)").bind(reportId, me.id, postId, post.author_id, category, details),
        env.DB.prepare("INSERT INTO moderation_cases(id,report_id,post_id,reported_user_id,priority,status) VALUES(?,?,?,?, 'normal','open')").bind(caseId,reportId,postId,post.author_id),
        env.DB.prepare("INSERT INTO moderation_case_queue(id,case_id) VALUES(?,?)").bind(id(),caseId)
      ]);
      return json({ ok: true, reportId, caseId, message: "Report submitted for review." }, 201);
    }
  }

  const profileReportMatch=/^\/v1\/profiles\/([a-z0-9_]{3,24})\/report$/i.exec(url.pathname);
  if(profileReportMatch&&method==="POST"){
    if(await overSocialLimit(env,me.id,"report-create",5,3600))return fail("RATE_LIMITED","You have reached the report limit. Try again later.",429);
    const username=profileReportMatch[1].toLowerCase();
    const target=await env.DB.prepare("SELECT user_id FROM profiles WHERE username=? COLLATE NOCASE").bind(username).first();
    if(!target)return fail("NOT_FOUND","Account not found.",404);
    if(target.user_id===me.id)return fail("INVALID_INPUT","You cannot report your own profile.",400);
    const b=await body(req),category=text(b?.category,40),details=text(b?.details,1000);
    if(!["spam","harassment","hate","violence","sexual_content","self_harm","misinformation","copyright","other"].includes(category))return fail("INVALID_INPUT","Choose a valid report category.",400);
    const reportId=id(),caseId=id();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO reports(id,reporter_id,post_id,reported_user_id,category,details) VALUES(?,?,NULL,?,?,?)").bind(reportId,me.id,target.user_id,category,details),
      env.DB.prepare("INSERT INTO moderation_cases(id,report_id,post_id,reported_user_id,priority,status) VALUES(?,?,NULL,?,?,?)").bind(caseId,reportId,target.user_id,"normal","open"),
      env.DB.prepare("INSERT INTO moderation_case_queue(id,case_id) VALUES(?,?)").bind(id(),caseId)
    ]);
    return json({ok:true,reportId,caseId,message:"Profile report submitted for review."},201);
  }
  if(url.pathname==="/v1/blocks"&&method==="GET"){
    const rows=await env.DB.prepare("SELECT b.blocked_id,p.username,p.display_name,b.created_at FROM blocks b JOIN profiles p ON p.user_id=b.blocked_id WHERE b.blocker_id=? ORDER BY b.created_at DESC").bind(me.id).all();
    return json({ok:true,blocked_accounts:rows.results});
  }
  if(url.pathname==="/v1/blocks"&&method==="POST"){
    if(await overSocialLimit(env,me.id,"block-create",10,3600))return fail("RATE_LIMITED","You have reached the block action limit. Try again later.",429);
    const b=await body(req),username=text(b?.username,24).replace(/^@/,"").toLowerCase();
    if(!username)return fail("INVALID_INPUT","Enter a username.",400);
    const target=await env.DB.prepare("SELECT user_id FROM profiles WHERE username=? COLLATE NOCASE").bind(username).first<{user_id:string}>();
    if(!target)return fail("NOT_FOUND","Account not found.",404);
    if(target.user_id===me.id)return fail("INVALID_INPUT","You cannot block yourself.",400);
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO blocks(blocker_id,blocked_id) VALUES(?,?)").bind(me.id,target.user_id),
      env.DB.prepare("DELETE FROM follows WHERE (follower_id=? AND creator_id=?) OR (follower_id=? AND creator_id=?)").bind(me.id,target.user_id,target.user_id,me.id),
      env.DB.prepare("DELETE FROM notifications WHERE (recipient_id=? AND actor_id=?) OR (recipient_id=? AND actor_id=?)").bind(me.id,target.user_id,target.user_id,me.id)
    ]);
    return json({ok:true,blocked:true});
  }
  if(url.pathname==="/v1/blocks"&&method==="DELETE"){
    const username=text(url.searchParams.get("username"),24).replace(/^@/,"");
    if(!username)return fail("INVALID_INPUT","Enter a username.",400);
    await env.DB.prepare("DELETE FROM blocks WHERE blocker_id=? AND blocked_id=(SELECT user_id FROM profiles WHERE username=? COLLATE NOCASE)").bind(me.id,username).run();
    return json({ok:true,blocked:false});
  }

  if (url.pathname === "/v1/follows" && method === "POST") {
    if (await overSocialLimit(env,me.id,"follow-create",20,60)) return fail("RATE_LIMITED","Too many follow actions. Try again in a minute.",429);
    const b = await body(req), username = text(b?.username, 24).replace(/^@/, "").toLowerCase();
    if (!username) return fail("INVALID_INPUT", "Enter a username.", 400);
    const target = await env.DB.prepare("SELECT user_id FROM profiles WHERE username=? COLLATE NOCASE AND discoverable=1").bind(username).first<{user_id:string}>();
    if (!target) return fail("NOT_FOUND", "Creator not found.", 404);
    if (target.user_id === me.id) return fail("INVALID_INPUT", "You cannot follow yourself.", 400);
    const blocked = await env.DB.prepare("SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)").bind(me.id,target.user_id,target.user_id,me.id).first();
    if (blocked) return fail("NOT_FOUND", "Creator not found.", 404);
    const result = await env.DB.prepare("INSERT OR IGNORE INTO follows(follower_id,creator_id) VALUES(?,?)").bind(me.id,target.user_id).run();
    if (Number(result.meta?.changes || 0) > 0) await env.DB.batch([env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type) VALUES(?,?,?,'follow')").bind(id(),target.user_id,me.id)]);
    return json({ ok: true, following: true });
  }
  if (url.pathname === "/v1/follows" && method === "DELETE") {
    const username = text(url.searchParams.get("username"), 24).replace(/^@/, "");
    await env.DB.prepare("DELETE FROM follows WHERE follower_id=? AND creator_id=(SELECT user_id FROM profiles WHERE username=? COLLATE NOCASE)").bind(me.id,username).run();
    return json({ ok: true, following: false });
  }

  if (url.pathname === "/v1/presence" && method === "POST") {
    await env.DB.prepare("INSERT INTO user_presence(user_id,last_seen_at) VALUES(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(user_id) DO UPDATE SET last_seen_at=excluded.last_seen_at").bind(me.id).run();
    return json({ok:true});
  }

  if (url.pathname === "/v1/conversations" && method === "GET") {
    const rows = await env.DB.prepare(`SELECT c.id,c.updated_at,
      CASE WHEN c.user_a=? THEN pb.username ELSE pa.username END AS username,
      CASE WHEN c.user_a=? THEN pb.display_name ELSE pa.display_name END AS display_name,
      CASE WHEN c.user_a=? THEN pb.avatar_asset_id ELSE pa.avatar_asset_id END AS avatar_asset_id,
      (SELECT CASE WHEN dm.body LIKE '[call-event:%' THEN substr(dm.body,instr(dm.body,'] ')+2) ELSE dm.body END FROM direct_messages dm WHERE dm.conversation_id=c.id ORDER BY dm.created_at DESC LIMIT 1) AS last_message,
      (SELECT dm.created_at FROM direct_messages dm WHERE dm.conversation_id=c.id ORDER BY dm.created_at DESC LIMIT 1) AS last_message_at,
      (SELECT COUNT(*) FROM direct_messages dm WHERE dm.conversation_id=c.id AND dm.sender_id<>? AND dm.read_at IS NULL) AS unread_count,
      EXISTS(SELECT 1 FROM conversation_pins cp WHERE cp.user_id=? AND cp.conversation_id=c.id) AS is_pinned
      FROM conversations c JOIN profiles pa ON pa.user_id=c.user_a JOIN profiles pb ON pb.user_id=c.user_b
      WHERE (c.user_a=? OR c.user_b=?) AND NOT EXISTS(SELECT 1 FROM blocks b WHERE b.blocker_id=? AND b.blocked_id=CASE WHEN c.user_a=? THEN c.user_b ELSE c.user_a END) AND NOT EXISTS(SELECT 1 FROM blocks b WHERE b.blocked_id=? AND b.blocker_id=CASE WHEN c.user_a=? THEN c.user_b ELSE c.user_a END) ORDER BY is_pinned DESC,c.updated_at DESC LIMIT 100`).bind(me.id,me.id,me.id,me.id,me.id,me.id,me.id,me.id,me.id,me.id,me.id).all();
    return json({ok:true,conversations:rows.results});
  }
  if (url.pathname === "/v1/conversations" && method === "POST") {
    if (await overSocialLimit(env,me.id,"conversation-create",10,60)) return fail("RATE_LIMITED","You are starting conversations too quickly.",429);
    const b = await body(req), username = text(b?.username,24).replace(/^@/,"");
    if (!username) return fail("INVALID_INPUT","Enter a username.",400);
    const target = await env.DB.prepare("SELECT user_id FROM profiles WHERE username=? COLLATE NOCASE AND discoverable=1").bind(username).first<{user_id:string}>();
    if (!target || target.user_id===me.id) return fail("NOT_FOUND","Creator not found.",404);
    const blocked = await env.DB.prepare("SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)").bind(me.id,target.user_id,target.user_id,me.id).first();
    if (blocked) return fail("NOT_FOUND","Creator not found.",404);
    const [userA,userB] = me.id < target.user_id ? [me.id,target.user_id] : [target.user_id,me.id];
    await env.DB.prepare("INSERT OR IGNORE INTO conversations(id,user_a,user_b) VALUES(?,?,?)").bind(id(),userA,userB).run();
    const conversation = await env.DB.prepare("SELECT id FROM conversations WHERE user_a=? AND user_b=?").bind(userA,userB).first<{id:string}>();
    return json({ok:true,conversation_id:conversation?.id},201);
  }
  const conversationMatch = /^\/v1\/conversations\/([0-9a-f-]{36})(?:\/(messages|read|presence|typing|pin))?$/.exec(url.pathname);
  if (conversationMatch) {
    const conversationId = conversationMatch[1], action = conversationMatch[2] || "";
    const conversation = await env.DB.prepare("SELECT id,user_a,user_b FROM conversations WHERE id=? AND (user_a=? OR user_b=?)").bind(conversationId,me.id,me.id).first<{id:string;user_a:string;user_b:string}>();
    if (!conversation) return fail("NOT_FOUND","Conversation not found.",404);
    const otherId = conversation.user_a===me.id ? conversation.user_b : conversation.user_a;
    const blocked = await env.DB.prepare("SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)").bind(me.id,otherId,otherId,me.id).first();
    if (blocked) return fail("NOT_FOUND","Conversation not found.",404);
    if (action==="pin" && (method==="POST" || method==="DELETE")) {
      if(method==="POST") await env.DB.prepare("INSERT OR IGNORE INTO conversation_pins(user_id,conversation_id) VALUES(?,?)").bind(me.id,conversationId).run();
      else await env.DB.prepare("DELETE FROM conversation_pins WHERE user_id=? AND conversation_id=?").bind(me.id,conversationId).run();
      return json({ok:true,pinned:method==="POST"});
    }
    if (action==="presence" && method==="GET") {
      const [presence,typing] = await Promise.all([
        env.DB.prepare("SELECT last_seen_at FROM user_presence WHERE user_id=?").bind(otherId).first<{last_seen_at:string}>(),
        env.DB.prepare("SELECT 1 AS typing FROM direct_message_typing WHERE conversation_id=? AND user_id=? AND julianday(updated_at)>julianday('now','-8 seconds')").bind(conversationId,otherId).first<{typing:number}>()
      ]);
      const isOnline=!!presence?.last_seen_at && Date.now()-new Date(presence.last_seen_at).getTime()<75000;
      return json({ok:true,is_online:isOnline?1:0,last_seen_at:presence?.last_seen_at||null,typing:typing?1:0});
    }
    if (action==="typing" && (method==="POST" || method==="DELETE")) {
      if(method==="POST") await env.DB.prepare("INSERT INTO direct_message_typing(conversation_id,user_id,updated_at) VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(conversation_id,user_id) DO UPDATE SET updated_at=excluded.updated_at").bind(conversationId,me.id).run();
      else await env.DB.prepare("DELETE FROM direct_message_typing WHERE conversation_id=? AND user_id=?").bind(conversationId,me.id).run();
      return json({ok:true});
    }
    if (action==="messages" && method==="GET") {
      const rows = await env.DB.prepare(`SELECT dm.id,dm.sender_id,dm.body,dm.created_at,dm.read_at,dm.reply_to_id,dm.edited_at,dm.deleted_at,p.username,p.display_name,
        parent.body AS reply_body,reply_profile.username AS reply_username,
        (SELECT json_group_array(json_object('emoji',r.emoji,'count',r.count,'reacted',r.reacted))
          FROM (SELECT dmr.emoji,COUNT(*) AS count,MAX(CASE WHEN dmr.user_id=? THEN 1 ELSE 0 END) AS reacted
            FROM direct_message_reactions dmr WHERE dmr.message_id=dm.id GROUP BY dmr.emoji) r) AS reactions
        FROM (SELECT * FROM direct_messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 100) dm
        JOIN profiles p ON p.user_id=dm.sender_id
        LEFT JOIN direct_messages parent ON parent.id=dm.reply_to_id
        LEFT JOIN profiles reply_profile ON reply_profile.user_id=parent.sender_id
        ORDER BY dm.created_at ASC`).bind(me.id,conversationId).all();

      return json({ok:true,messages:rows.results});
    }
    if (action==="messages" && method==="POST") {
      if (await overSocialLimit(env,me.id,"message-send",30,60)) return fail("RATE_LIMITED","You are sending messages too quickly. Try again in a minute.",429);
      const b=await body(req), message=text(b?.body,4000), replyToId=typeof b?.replyToId==="string"?b.replyToId:"";
      if(!message) return fail("INVALID_INPUT","Message cannot be empty.",400);
      if(replyToId){const parent=await env.DB.prepare("SELECT id FROM direct_messages WHERE id=? AND conversation_id=? AND deleted_at IS NULL").bind(replyToId,conversationId).first();if(!parent)return fail("INVALID_REPLY","The message you are replying to is unavailable.",400);}
      const messageId=id();
      await env.DB.prepare("INSERT INTO direct_messages(id,conversation_id,sender_id,body,reply_to_id) VALUES(?,?,?,?,?)").bind(messageId,conversationId,me.id,message,replyToId||null).run();
      await env.DB.prepare("UPDATE conversations SET updated_at=datetime('now') WHERE id=?").bind(conversationId).run();
      await env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,conversation_id) VALUES(?,?,?,'message',?)").bind(id(),otherId,me.id,conversationId).run();
      return json({ok:true,message:{id:messageId,sender_id:me.id,body:message,created_at:new Date().toISOString()}},201);
    }
    if (action==="read" && method==="POST") {
      await env.DB.prepare("UPDATE direct_messages SET read_at=COALESCE(read_at,datetime('now')) WHERE conversation_id=? AND sender_id<>? AND read_at IS NULL").bind(conversationId,me.id).run();
      return json({ok:true});
    }
  }

  const directMessageMatch=/^\/v1\/messages\/([0-9a-f-]{36})(?:\/(reaction))?$/.exec(url.pathname);
  if(directMessageMatch){
    const messageId=directMessageMatch[1],action=directMessageMatch[2]||"";
    const record=await env.DB.prepare(`SELECT dm.id,dm.conversation_id,dm.sender_id,c.user_a,c.user_b FROM direct_messages dm JOIN conversations c ON c.id=dm.conversation_id WHERE dm.id=? AND (c.user_a=? OR c.user_b=?)`).bind(messageId,me.id,me.id).first<{id:string;conversation_id:string;sender_id:string;user_a:string;user_b:string}>();
    if(!record)return fail("NOT_FOUND","Message not found.",404);
    const otherId=record.user_a===me.id?record.user_b:record.user_a;
    const blocked=await env.DB.prepare("SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)").bind(me.id,otherId,otherId,me.id).first();
    if(blocked)return fail("NOT_FOUND","Message not found.",404);
    if(action==="reaction"&&method==="POST"){
      const b=await body(req),emoji=text(b?.emoji,8);
      if(!["❤️","👍","😂","😮","😢","🔥"].includes(emoji))return fail("INVALID_REACTION","Choose a supported reaction.",400);
      const existing=await env.DB.prepare("SELECT emoji FROM direct_message_reactions WHERE message_id=? AND user_id=?").bind(messageId,me.id).first<{emoji:string}>();
      if(existing?.emoji===emoji)await env.DB.prepare("DELETE FROM direct_message_reactions WHERE message_id=? AND user_id=?").bind(messageId,me.id).run();
      else await env.DB.prepare("INSERT INTO direct_message_reactions(message_id,user_id,emoji) VALUES(?,?,?) ON CONFLICT(message_id,user_id) DO UPDATE SET emoji=excluded.emoji,created_at=datetime('now')").bind(messageId,me.id,emoji).run();
      return json({ok:true});
    }
    if(!action&&method==="PATCH"){
      if(record.sender_id!==me.id)return fail("FORBIDDEN","You can only edit your own messages.",403);
      const b=await body(req),message=text(b?.body,4000);
      if(!message)return fail("INVALID_INPUT","Message cannot be empty.",400);
      const result=await env.DB.prepare("UPDATE direct_messages SET body=?,edited_at=datetime('now') WHERE id=? AND sender_id=? AND deleted_at IS NULL").bind(message,messageId,me.id).run();
      if(!(result.meta?.changes||0))return fail("NOT_FOUND","Message is no longer available to edit.",404);
      return json({ok:true});
    }
    if(!action&&method==="DELETE"){
      if(record.sender_id!==me.id)return fail("FORBIDDEN","You can only delete your own messages.",403);
      const result=await env.DB.prepare("UPDATE direct_messages SET body='This message was deleted',deleted_at=datetime('now'),edited_at=NULL WHERE id=? AND sender_id=? AND deleted_at IS NULL").bind(messageId,me.id).run();
      if(!(result.meta?.changes||0))return fail("NOT_FOUND","Message is no longer available to delete.",404);
      await env.DB.prepare("DELETE FROM direct_message_reactions WHERE message_id=?").bind(messageId).run();
      return json({ok:true});
    }
  }

  const creatorMatch = /^\/v1\/creators\/([A-Za-z0-9_]{3,24})$/.exec(url.pathname);
  if (creatorMatch && method === "GET") {
    const username = creatorMatch[1];
    const target = await env.DB.prepare("SELECT p.user_id,p.username,p.display_name,p.bio,p.avatar_asset_id,p.discoverable FROM profiles p JOIN users u ON u.id=p.user_id WHERE p.username=? COLLATE NOCASE AND u.status='active'").bind(username).first<{user_id:string;username:string;display_name:string;bio:string;avatar_asset_id:string|null;discoverable:number}>();
    if (!target || (!target.discoverable && target.user_id !== me.id)) return fail("NOT_FOUND", "Creator not found.", 404);
    const relation = await env.DB.prepare("SELECT EXISTS(SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)) AS blocked,EXISTS(SELECT 1 FROM follows WHERE follower_id=? AND creator_id=?) AS is_following").bind(me.id,target.user_id,target.user_id,me.id,me.id,target.user_id).first<{blocked:number;is_following:number}>();
    if (relation?.blocked && target.user_id !== me.id) return fail("NOT_FOUND", "Creator not found.", 404);
    const profile = await env.DB.prepare(`SELECT p.username,p.display_name,p.bio,p.avatar_asset_id,p.cover_theme,p.discoverable,
      (SELECT COUNT(*) FROM follows f WHERE f.creator_id=p.user_id) AS followers,
      (SELECT COUNT(*) FROM follows f WHERE f.follower_id=p.user_id) AS following,
      (SELECT COUNT(*) FROM posts x WHERE x.author_id=p.user_id AND x.status='published' AND x.visibility='public') AS posts
      FROM profiles p WHERE p.user_id=?`).bind(target.user_id).first();
    const posts = await env.DB.prepare(`SELECT p.id,p.body,p.published_at,pr.username,pr.display_name,pr.avatar_asset_id,
      (SELECT json_group_array(json_object('id',m.id,'type',m.media_type,'mime_type',m.mime_type,'thumbnail_url',CASE WHEN m.thumbnail_object_key IS NOT NULL THEN '/v1/media/'||m.id||'/thumbnail' ELSE NULL END,'url','/v1/media/'||m.id))
        FROM post_media pm JOIN media_assets m ON m.id=pm.media_id
        WHERE pm.post_id=p.id AND m.status='ready' ORDER BY pm.position) AS media,
      (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='visible') AS comment_count,
      (SELECT COUNT(DISTINCT re.user_id) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='view' AND re.user_id<>p.author_id) AS view_count,
      EXISTS(SELECT 1 FROM reactions r WHERE r.post_id=p.id AND r.user_id=?) AS liked,
      EXISTS(SELECT 1 FROM bookmarks bm WHERE bm.post_id=p.id AND bm.user_id=?) AS bookmarked
      FROM posts p JOIN profiles pr ON pr.user_id=p.author_id WHERE p.author_id=? AND p.status='published' AND p.visibility='public'
      ORDER BY p.published_at DESC LIMIT 30`).bind(me.id,me.id,target.user_id).all();
    return json({ok:true,profile:{...profile,is_following:relation?.is_following??0},posts:posts.results});
  }

  if (url.pathname === "/v1/creators" && method === "GET") {
    const q = text(url.searchParams.get("q"), 40);
    if (q.length < 2) return json({ ok: true, creators: [] });
    const results = await env.DB.prepare(`SELECT p.username,p.display_name,p.bio,p.avatar_asset_id,
      (SELECT COUNT(*) FROM follows f WHERE f.creator_id=p.user_id) AS followers,
      EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.creator_id=p.user_id) AS following
      FROM profiles p JOIN users u ON u.id=p.user_id WHERE p.user_id<>? AND p.discoverable=1 AND u.status='active'
      AND (p.username LIKE ? OR p.display_name LIKE ?) AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=p.user_id) OR (b.blocker_id=p.user_id AND b.blocked_id=?))
      ORDER BY followers ASC LIMIT 20`).bind(me.id,me.id,"%"+q+"%","%"+q+"%",me.id,me.id).all();
    return json({ ok: true, creators: results.results });
  }

  if (url.pathname === "/v1/bookmarks" && method === "GET") {
    const collection=text(url.searchParams.get("collection"),32);
    const posts = await env.DB.prepare(`SELECT p.id,p.body,p.published_at,p.author_id,b.collection_name,pr.username,pr.display_name,
      (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count
      FROM bookmarks b JOIN posts p ON p.id=b.post_id JOIN profiles pr ON pr.user_id=p.author_id
      WHERE b.user_id=? AND (?='' OR b.collection_name=?) AND p.status='published' AND (p.visibility='public' OR p.author_id=?)
      AND NOT EXISTS(SELECT 1 FROM blocks x WHERE (x.blocker_id=? AND x.blocked_id=p.author_id) OR (x.blocker_id=p.author_id AND x.blocked_id=?))
      ORDER BY b.created_at DESC LIMIT 50`).bind(me.id,collection,collection,me.id,me.id,me.id).all();
    return json({ ok: true, posts: posts.results });
  }

  if (url.pathname === "/v1/notifications" && method === "GET") {
    const [rows, unread] = await Promise.all([
      env.DB.prepare(`SELECT n.id,n.type,n.created_at,n.read_at,n.post_id,n.comment_id,n.conversation_id,
        p.username,p.display_name,pr.avatar_asset_id
        FROM notifications n JOIN profiles p ON p.user_id=n.actor_id
        LEFT JOIN profiles pr ON pr.user_id=n.actor_id
        WHERE n.recipient_id=? AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=n.actor_id) OR (b.blocker_id=n.actor_id AND b.blocked_id=?)) ORDER BY n.created_at DESC LIMIT 50`).bind(me.id,me.id,me.id).all(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM notifications n WHERE n.recipient_id=? AND n.read_at IS NULL AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=n.actor_id) OR (b.blocker_id=n.actor_id AND b.blocked_id=?))").bind(me.id,me.id,me.id).first<{count:number}>()
    ]);
    return json({ ok: true, notifications: rows.results, unread_count: unread?.count || 0 });
  }
  const notificationReadMatch = /^\/v1\/notifications\/([0-9a-f-]{36})\/read$/.exec(url.pathname);
  if (notificationReadMatch && method === "POST") {
    await env.DB.prepare("UPDATE notifications SET read_at=COALESCE(read_at,datetime('now')) WHERE id=? AND recipient_id=?").bind(notificationReadMatch[1],me.id).run();
    return json({ok:true});
  }
  if (url.pathname === "/v1/notifications/read-all" && method === "POST") {
    await env.DB.prepare("UPDATE notifications SET read_at=COALESCE(read_at,datetime('now')) WHERE recipient_id=? AND read_at IS NULL").bind(me.id).run();
    return json({ok:true});
  }

  // Communities: public discovery, private join requests, and role-aware access.
  if (url.pathname === "/v1/communities" && method === "GET") {
    const q=text(url.searchParams.get("q"),48);
    const rows=await env.DB.prepare(`SELECT c.id,c.slug,c.name,c.description,c.visibility,c.owner_id,c.created_at,
      (SELECT COUNT(*) FROM community_members cm WHERE cm.community_id=c.id AND cm.status='active') AS member_count,
      (SELECT cm.status FROM community_members cm WHERE cm.community_id=c.id AND cm.user_id=?) AS membership_status,
      (SELECT cm.role FROM community_members cm WHERE cm.community_id=c.id AND cm.user_id=?) AS my_role
      FROM communities c WHERE c.status='active' AND (c.visibility='public' OR EXISTS(SELECT 1 FROM community_members x WHERE x.community_id=c.id AND x.user_id=? AND x.status='active'))
      AND (?='' OR c.name LIKE '%'||?||'%' OR c.description LIKE '%'||?||'%' OR c.slug LIKE '%'||?||'%')
      ORDER BY member_count DESC,c.created_at DESC LIMIT 40`).bind(me.id,me.id,me.id,q,q,q,q).all();
    return json({ok:true,communities:rows.results});
  }
  if (url.pathname === "/v1/communities" && method === "POST") {
    const b=await body(req);if(!b)return fail("INVALID_INPUT","Invalid community details.",400);
    const name=text(b.name,60),description=text(b.description,500),visibility=b.visibility==="private"?"private":"public";
    const slug=text(b.slug||name.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,""),40).toLowerCase();
    if(name.length<3||slug.length<3||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))return fail("INVALID_INPUT","Use a community name of at least 3 characters and a valid URL slug.",400);
    if(await overSocialLimit(env,me.id,"community-create",3,3600))return fail("RATE_LIMITED","You can create up to 3 communities per hour.",429);
    const communityId=id();
    try{
      await env.DB.batch([
        env.DB.prepare("INSERT INTO communities(id,slug,name,description,visibility,owner_id) VALUES(?,?,?,?,?,?)").bind(communityId,slug,name,description,visibility,me.id),
        env.DB.prepare("INSERT INTO community_members(community_id,user_id,role,status) VALUES(?,?,'owner','active')").bind(communityId,me.id)
      ]);
    }catch{return fail("SLUG_UNAVAILABLE","That community address is already in use.",409);}
    return json({ok:true,community:{id:communityId,slug,name,description,visibility,role:"owner",membership_status:"active"}},201);
  }
  if(url.pathname==="/v1/community-invites/accept"&&method==="POST"){
    const b=await body(req),token=text(b?.token,128);
    if(!token)return fail("INVALID_INPUT","Invitation token is required.",400);
    const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
    const tokenHash=[...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,"0")).join("");
    const invite=await env.DB.prepare("SELECT ci.id,ci.community_id,ci.max_uses,ci.use_count,c.slug,c.visibility FROM community_invites ci JOIN communities c ON c.id=ci.community_id WHERE ci.token_hash=? AND ci.revoked_at IS NULL AND julianday(ci.expires_at)>julianday('now') AND ci.use_count<ci.max_uses AND c.status='active'").bind(tokenHash).first<{id:string;community_id:string;max_uses:number;use_count:number;slug:string;visibility:string}>();
    if(!invite)return fail("INVITE_INVALID","This invitation is invalid, expired, revoked or already used.",404);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO community_members(community_id,user_id,role,status) VALUES(?,?,'member','active') ON CONFLICT(community_id,user_id) DO UPDATE SET status=CASE WHEN community_members.status='banned' THEN 'banned' ELSE 'active' END").bind(invite.community_id,me.id),
      env.DB.prepare("UPDATE community_invites SET use_count=use_count+1 WHERE id=? AND use_count<max_uses AND revoked_at IS NULL").bind(invite.id)
    ]);
    const joined=await env.DB.prepare("SELECT status FROM community_members WHERE community_id=? AND user_id=?").bind(invite.community_id,me.id).first<{status:string}>();
    if(joined?.status!=="active")return fail("COMMUNITY_BANNED","You cannot join this community.",403);
    return json({ok:true,slug:invite.slug,membership_status:"active"});
  }

  const communityMatch=new RegExp("^/v1/communities/([a-z0-9-]+)(?:/(join|leave|posts|members|invites))?$").exec(url.pathname);
  if(communityMatch){
    const slug=communityMatch[1],action=communityMatch[2]||"";
    const community=await env.DB.prepare("SELECT id,slug,name,description,visibility,owner_id,created_at FROM communities WHERE slug=? AND status='active'").bind(slug).first<{id:string;slug:string;name:string;description:string;visibility:string;owner_id:string;created_at:string}>();
    if(!community)return fail("NOT_FOUND","Community not found.",404);
    const membership=await env.DB.prepare("SELECT role,status FROM community_members WHERE community_id=? AND user_id=?").bind(community.id,me.id).first<{role:string;status:string}>();
    if(community.visibility==="private"&&membership?.status!=="active"&&action!=="join")return fail("NOT_FOUND","Community not found.",404);
    if(action==="join"&&method==="POST"){
      if(membership?.status==="banned")return fail("COMMUNITY_BANNED","You cannot join this community.",403);
      const status=community.visibility==="private"?"pending":"active";
      await env.DB.prepare("INSERT INTO community_members(community_id,user_id,role,status) VALUES(?,?,'member',?) ON CONFLICT(community_id,user_id) DO UPDATE SET status=CASE WHEN community_members.status='banned' THEN 'banned' ELSE excluded.status END").bind(community.id,me.id,status).run();
      const current=await env.DB.prepare("SELECT status FROM community_members WHERE community_id=? AND user_id=?").bind(community.id,me.id).first<{status:string}>();
      return json({ok:true,membership_status:current?.status||status});
    }
    if(action==="leave"&&method==="POST"){
      if(membership?.role==="owner")return fail("OWNER_CANNOT_LEAVE","Transfer ownership before leaving this community.",409);
      await env.DB.prepare("DELETE FROM community_members WHERE community_id=? AND user_id=?").bind(community.id,me.id).run();
      return json({ok:true,left:true});
    }
    if(action==="invites"&&method==="POST"){
      if(!membership||membership.status!=="active"||!["owner","admin","moderator"].includes(membership.role))return fail("FORBIDDEN","Only community moderators can create invites.",403);
      const b=await body(req); if(!b)return fail("INVALID_BODY","Send a valid JSON object.",400);
      const maxUses=Math.max(1,Math.min(100,Number(b.max_uses)||1));
      const days=Math.max(1,Math.min(30,Number(b.expires_in_days)||7));
      const token=id()+id().replace(/-/g,"");
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
      const tokenHash=[...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,"0")).join("");
      const inviteId=id();
      await env.DB.prepare("INSERT INTO community_invites(id,community_id,token_hash,created_by,expires_at,max_uses) VALUES(?,?,?,?,datetime('now',?),?)")
        .bind(inviteId,community.id,tokenHash,me.id,"+"+days+" days",maxUses).run();
      return json({ok:true,invite:{id:inviteId,token,expires_in_days:days,max_uses:maxUses,uses:0}},201);
    }
    if(action==="invites"&&method==="DELETE"){
      if(!membership||membership.status!=="active"||!["owner","admin","moderator"].includes(membership.role))return fail("FORBIDDEN","Only community moderators can revoke invites.",403);
      const b=await body(req); if(!b||typeof b.invite_id!=="string")return fail("INVALID_INPUT","invite_id is required.",400);
      await env.DB.prepare("UPDATE community_invites SET revoked_at=datetime('now') WHERE id=? AND community_id=? AND revoked_at IS NULL").bind(b.invite_id,community.id).run();
      return json({ok:true,revoked:true});
    }
    if(action==="members"&&method==="POST"){
      if(!membership||membership.status!=="active"||!["owner","admin","moderator"].includes(membership.role))return fail("FORBIDDEN","Only community moderators can manage membership.",403);
      const b=await body(req); if(!b||typeof b.username!=="string"||typeof b.operation!=="string")return fail("INVALID_INPUT","username and operation are required.",400);
      const target=await env.DB.prepare("SELECT user_id FROM profiles WHERE username=?").bind(b.username.trim().toLowerCase()).first<{user_id:string}>();
      if(!target)return fail("NOT_FOUND","Member not found.",404);
      if(target.user_id===community.owner_id)return fail("OWNER_PROTECTED","The community owner cannot be changed here.",409);
      if(membership.role==="moderator"&&b.operation==="set_role")return fail("FORBIDDEN","Moderators cannot change member roles.",403);
      if(b.operation==="approve"){
        await env.DB.prepare("UPDATE community_members SET status='active',joined_at=datetime('now') WHERE community_id=? AND user_id=? AND status='pending'").bind(community.id,target.user_id).run();
      }else if(b.operation==="remove"||b.operation==="ban"){
        await env.DB.prepare("UPDATE community_members SET status=? WHERE community_id=? AND user_id=?").bind(b.operation==="ban"?"banned":"pending",community.id,target.user_id).run();
      }else if(b.operation==="set_role"&&["admin","moderator","member"].includes(String(b.role))){
        await env.DB.prepare("UPDATE community_members SET role=? WHERE community_id=? AND user_id=? AND status='active'").bind(b.role,community.id,target.user_id).run();
      }else return fail("INVALID_OPERATION","Unsupported membership operation.",400);
      return json({ok:true,updated:true});
    }
    if(action==="members"&&method==="GET"){
      if(membership?.status!=="active")return fail("FORBIDDEN","Join this community to view its members.",403);
      const members=await env.DB.prepare(`SELECT p.username,p.display_name,p.avatar_asset_id,cm.role,cm.joined_at
        FROM community_members cm JOIN profiles p ON p.user_id=cm.user_id
        WHERE cm.community_id=? AND cm.status='active' ORDER BY CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'moderator' THEN 2 ELSE 3 END,cm.joined_at LIMIT 100`).bind(community.id).all();
      return json({ok:true,members:members.results});
    }
    if(action==="posts"&&method==="GET"){
      if(membership?.status!=="active")return fail("FORBIDDEN","Join this community to view its posts.",403);
      const posts=await env.DB.prepare(`SELECT p.id,p.body,p.published_at,p.author_id,pr.username,pr.display_name,pr.avatar_asset_id,
        (SELECT json_group_array(json_object('id',m.id,'type',m.media_type,'mime_type',m.mime_type,'thumbnail_url',CASE WHEN m.thumbnail_object_key IS NOT NULL THEN '/v1/media/'||m.id||'/thumbnail' ELSE NULL END,'url','/v1/media/'||m.id)) FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=p.id AND m.status='ready' ORDER BY pm.position) AS media,
        (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count,
        (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='visible') AS comment_count,
        EXISTS(SELECT 1 FROM reactions r WHERE r.post_id=p.id AND r.user_id=?) AS liked,
        EXISTS(SELECT 1 FROM bookmarks bm WHERE bm.post_id=p.id AND bm.user_id=?) AS bookmarked
        FROM posts p JOIN profiles pr ON pr.user_id=p.author_id WHERE p.community_id=? AND p.status='published'
        AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=?))
        ORDER BY p.published_at DESC LIMIT ?`).bind(me.id,me.id,community.id,me.id,me.id,params(url)).all();
      return json({ok:true,community,posts:posts.results});
    }
    if(!action&&method==="GET")return json({ok:true,community,membership_status:membership?.status||null,my_role:membership?.role||null,member_count:await env.DB.prepare("SELECT COUNT(*) AS count FROM community_members WHERE community_id=? AND status='active'").bind(community.id).first("count")});
  }

  if (url.pathname === "/v1/creator/analytics" && method === "GET") {
    const summary = await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM posts WHERE author_id=? AND status='published') AS posts,
      (SELECT COUNT(DISTINCT re.user_id) FROM ranking_events re JOIN posts p ON p.id=re.post_id WHERE p.author_id=? AND p.status='published' AND re.event_type='view' AND re.user_id<>p.author_id) AS views,
      (SELECT COUNT(*) FROM ranking_events re JOIN posts p ON p.id=re.post_id WHERE p.author_id=? AND p.status='published' AND re.event_type='impression' AND julianday(re.created_at)>julianday('now','-7 days')) AS impressions,
      (SELECT COUNT(*) FROM reactions r JOIN posts p ON p.id=r.post_id WHERE p.author_id=? AND p.status='published') AS likes,
      (SELECT COUNT(*) FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.author_id=? AND p.status='published' AND c.status='visible') AS comments,
      (SELECT COUNT(*) FROM follows WHERE creator_id=?) AS followers`).bind(me.id,me.id,me.id,me.id,me.id,me.id).first<{posts:number;views:number;impressions:number;likes:number;comments:number;followers:number}>();
    const engagementRate = summary && summary.impressions>0 ? ((summary.likes+summary.comments)/summary.impressions)*100 : 0;
    const daily = await env.DB.prepare(`WITH RECURSIVE days(day) AS (
      SELECT date('now','-6 days') UNION ALL SELECT date(day,'+1 day') FROM days WHERE day<date('now')
    )
    SELECT days.day,
      (SELECT COUNT(*) FROM ranking_events re JOIN posts p ON p.id=re.post_id WHERE p.author_id=? AND p.status='published' AND date(re.created_at)=days.day AND re.event_type='impression') AS impressions,
      (SELECT COUNT(DISTINCT re.user_id) FROM ranking_events re JOIN posts p ON p.id=re.post_id WHERE p.author_id=? AND p.status='published' AND date(re.created_at)=days.day AND re.event_type='view' AND re.user_id<>p.author_id) AS views,
      (SELECT COUNT(*) FROM reactions r JOIN posts p ON p.id=r.post_id WHERE p.author_id=? AND p.status='published' AND date(r.created_at)=days.day) AS likes,
      (SELECT COUNT(*) FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.author_id=? AND p.status='published' AND c.status='visible' AND date(c.created_at)=days.day) AS comments
    FROM days ORDER BY days.day ASC`).bind(me.id,me.id,me.id,me.id).all();
    const perPost = await env.DB.prepare(`SELECT p.id,p.body,p.published_at,
      (SELECT COUNT(*) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='impression' AND julianday(re.created_at)>julianday('now','-7 days')) AS impressions,
      (SELECT COUNT(DISTINCT re.user_id) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='view' AND re.user_id<>p.author_id) AS views,
      (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS likes,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='visible') AS comments
      FROM posts p WHERE p.author_id=? AND p.status='published' ORDER BY p.published_at DESC LIMIT 30`).bind(me.id).all();
    return json({ ok: true, summary: {...(summary||{}),engagementRate}, daily: daily.results, posts: perPost.results });
  }

  return null;
}
