import type { Env } from "./index";
const enc = new TextEncoder();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });
const error = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const b64 = (v: Uint8Array) => btoa(String.fromCharCode(...v)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const unb64 = (v: string) => Uint8Array.from(atob(v.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4-v.length%4)%4)), c => c.charCodeAt(0));
const token = () => { const v = new Uint8Array(32); crypto.getRandomValues(v); return b64(v); };
const digest = async (v: string) => b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(v))));
async function bodyOf(req: Request) {
  if (Number(req.headers.get("content-length") ?? "0") > 16384) return null;
  try { const raw = await req.text(); if (raw.length > 16384) return null; const v: unknown = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}
const field = (b: Record<string, unknown>, k: string, n=512) => typeof b[k] === "string" ? (b[k] as string).trim().slice(0,n) : "";
const emailOK = (v: string) => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const passwordOK = (v: string) => v.length >= 12 && v.length <= 128;
const usernameOK = (v: string) => /^[a-zA-Z0-9_]{3,24}$/.test(v);
async function rateLimit(req: Request, env: Env, action: string, identity: string) {
  const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";
  const buckets = [await digest(action + ":" + ip), await digest(action + ":" + ip + ":" + identity.toLowerCase())];
  for (const bucket of buckets) {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_attempts WHERE bucket=? AND julianday(created_at) > julianday('now','-15 minutes')").bind(bucket).first<{n:number}>();
    if ((row?.n ?? 0) >= 8) return true;
  }
  await env.DB.batch(buckets.map(bucket => env.DB.prepare("INSERT INTO auth_attempts(id,bucket) VALUES(?,?)").bind(crypto.randomUUID(),bucket)));
  return false;
}
async function hashPassword(password: string, env: Env) {
  if (!env.AUTH_PEPPER) throw new Error("Missing AUTH_PEPPER");
  const salt = new Uint8Array(16); crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey("raw",enc.encode(password+env.AUTH_PEPPER),"PBKDF2",false,["deriveBits"]);
  const result = new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt,iterations:310000},key,256));
  return "pbkdf2-sha256$310000$"+b64(salt)+"$"+b64(result);
}
async function checkPassword(password: string, stored: string, env: Env) {
  if (!env.AUTH_PEPPER) return false;
  const [scheme,rounds,salt,expected] = stored.split("$"); const n=Number(rounds);
  if (scheme!=="pbkdf2-sha256" || !Number.isInteger(n) || n<100000 || n>1000000) return false;
  try {
    const key=await crypto.subtle.importKey("raw",enc.encode(password+env.AUTH_PEPPER),"PBKDF2",false,["deriveBits"]);
    const actual=new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:unb64(salt),iterations:n},key,256));
    const exp=unb64(expected); if(actual.length!==exp.length)return false;
    let diff=0; for(let i=0;i<actual.length;i++) diff|=actual[i]^exp[i]; return diff===0;
  } catch { return false; }
}
async function sendMail(env: Env,to: string,subject: string,text: string,html: string) {
  if(!env.MAIL_API_URL || !env.MAIL_API_TOKEN) return false;
  try { if(new URL(env.MAIL_API_URL).protocol!=="https:") return false; const r=await fetch(env.MAIL_API_URL,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+env.MAIL_API_TOKEN},body:JSON.stringify({to,subject,text,html})}); return r.ok; } catch { return false; }
}
async function createSession(env: Env,userId: string) {
  const raw=token(), expires=new Date(Date.now()+30*86400000).toISOString();
  await env.DB.prepare("INSERT INTO sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,?)").bind(crypto.randomUUID(),userId,await digest(raw),expires).run();
  return {token:raw,expiresAt:expires};
}
async function googleClaims(idToken: string, env: Env) {
  if(!env.GOOGLE_CLIENT_ID)return null;
  const p=idToken.split("."); if(p.length!==3)return null;
  try {
    const h=JSON.parse(new TextDecoder().decode(unb64(p[0]))) as {kid?:string;alg?:string};
    const c=JSON.parse(new TextDecoder().decode(unb64(p[1]))) as {iss?:string;aud?:string;exp?:number;sub?:string;email?:string;email_verified?:boolean;name?:string};
    if(h.alg!=="RS256" || !h.kid || c.aud!==env.GOOGLE_CLIENT_ID || !["accounts.google.com","https://accounts.google.com"].includes(c.iss??"") || !c.exp || c.exp<=Date.now()/1000 || !c.sub || !c.email || c.email_verified!==true)return null;
    const response=await fetch("https://www.googleapis.com/oauth2/v3/certs"); if(!response.ok)return null;
    const data=await response.json() as {keys?: (JsonWebKey & {kid?:string})[]};
    const jwk=data.keys?.find(k=>k.kid===h.kid); if(!jwk)return null;
    const key=await crypto.subtle.importKey("jwk",jwk,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
    const valid=await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,unb64(p[2]),enc.encode(p[0]+"."+p[1]));
    return valid ? {sub:c.sub,email:c.email.toLowerCase(),name:(c.name??c.email.split("@")[0]).slice(0,60)} : null;
  } catch { return null; }
}
async function googleUser(env: Env,g: {sub:string;email:string;name:string}) {
  const linked=await env.DB.prepare("SELECT user_id FROM google_identities WHERE google_sub=?").bind(g.sub).first<{user_id:string}>();
  if(linked)return linked.user_id;
  const existing=await env.DB.prepare("SELECT id,email_verified_at FROM users WHERE email=?").bind(g.email).first<{id:string;email_verified_at:string|null}>();
  if(existing) {
    if(!existing.email_verified_at)return null;
    await env.DB.prepare("INSERT INTO google_identities(google_sub,user_id,email) VALUES(?,?,?)").bind(g.sub,existing.id,g.email).run();
    return existing.id;
  }
  const id=crypto.randomUUID(), suffix=token().slice(0,6).toLowerCase();
  const base=g.email.split("@")[0].toLowerCase().replace(/[^a-z0-9_]/g,"").slice(0,14)||"creator";
  const username=base+"_"+suffix;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users(id,email,auth_provider,email_verified_at) VALUES(?,?,'google',datetime('now'))").bind(id,g.email),
    env.DB.prepare("INSERT INTO profiles(user_id,username,display_name) VALUES(?,?,?)").bind(id,username,g.name),
    env.DB.prepare("INSERT INTO google_identities(google_sub,user_id,email) VALUES(?,?,?)").bind(g.sub,id,g.email),
  ]);
  return id;
}
export async function handleAuth(req: Request, env: Env, url: URL): Promise<Response|null> {
  const path=url.pathname, method=req.method;
  if(path==="/v1/auth/register" && method==="POST") {
    const b=await bodyOf(req); if(!b)return error("INVALID_BODY","Send a valid JSON object.",400);
    const email=field(b,"email",254).toLowerCase(), password=typeof b.password==="string"?b.password:"", username=field(b,"username",24), display=field(b,"displayName",60);
    if(!emailOK(email)||!passwordOK(password)||!usernameOK(username)||!display)return error("INVALID_INPUT","Use a valid email, a 12–128 character password, a 3–24 character username and a display name.",400);
    if(!env.AUTH_PEPPER||!env.MAIL_API_URL||!env.MAIL_API_TOKEN||!env.PUBLIC_APP_URL)return error("AUTH_NOT_CONFIGURED","Password security, mail delivery and the public app URL must be configured.",503);
    if(await rateLimit(req,env,"register",email))return error("RATE_LIMITED","Too many attempts. Try again in 15 minutes.",429);
    const duplicate=await env.DB.prepare("SELECT id FROM users WHERE email=? UNION SELECT user_id AS id FROM profiles WHERE username=?").bind(email,username).first();
    if(duplicate)return error("ACCOUNT_EXISTS","That email or username is already in use.",409);
    const id=crypto.randomUUID(), raw=token(), tokenHash=await digest(raw), passHash=await hashPassword(password,env);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users(id,email,password_hash,auth_provider) VALUES(?,?,?,'email')").bind(id,email,passHash),
      env.DB.prepare("INSERT INTO profiles(user_id,username,display_name) VALUES(?,?,?)").bind(id,username,display),
      env.DB.prepare("INSERT INTO auth_tokens(id,user_id,token_hash,purpose,expires_at) VALUES(?,?,?,'verify_email',datetime('now','+30 minutes'))").bind(crypto.randomUUID(),id,tokenHash),
    ]);
    const link=env.PUBLIC_APP_URL.replace(/\/$/,"")+"/verify-email?token="+encodeURIComponent(raw);
    const sent=await sendMail(env,email,"Verify your VYRO email","Verify your email within 30 minutes: "+link,'<p>Welcome to VYRO.</p><p><a href="'+link+'">Verify your email</a>. This link expires in 30 minutes.</p>');
    if(!sent){await env.DB.prepare("DELETE FROM users WHERE id=?").bind(id).run();return error("EMAIL_DELIVERY_FAILED","Verification email could not be sent. No account was created.",503);}
    return json({ok:true,message:"Account created. Check your email to verify it before signing in."},201);
  }
  if(path==="/v1/auth/verify-email" && method==="POST") {
    const b=await bodyOf(req), raw=b?field(b,"token",256):""; if(!raw)return error("INVALID_TOKEN","Verification token is required.",400);
    const row=await env.DB.prepare("SELECT id,user_id FROM auth_tokens WHERE token_hash=? AND purpose='verify_email' AND consumed_at IS NULL AND expires_at>datetime('now')").bind(await digest(raw)).first<{id:string;user_id:string}>();
    if(!row)return error("INVALID_OR_EXPIRED_TOKEN","This verification link is invalid or expired.",400);
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET email_verified_at=datetime('now'),updated_at=datetime('now') WHERE id=?").bind(row.user_id),
      env.DB.prepare("UPDATE auth_tokens SET consumed_at=datetime('now') WHERE id=?").bind(row.id),
    ]);
    return json({ok:true,message:"Email verified. You can now sign in."});
  }
  if(path==="/v1/auth/login" && method==="POST") {
    const b=await bodyOf(req), email=b?field(b,"email",254).toLowerCase():"", password=b&&typeof b.password==="string"?b.password:"";
    if(!emailOK(email)||!password)return error("INVALID_CREDENTIALS","Email or password is incorrect.",401);
    if(await rateLimit(req,env,"login",email))return error("RATE_LIMITED","Too many attempts. Try again in 15 minutes.",429);
    const u=await env.DB.prepare("SELECT id,password_hash,email_verified_at,status FROM users WHERE email=?").bind(email).first<{id:string;password_hash:string|null;email_verified_at:string|null;status:string}>();
    if(!u?.password_hash||u.status!=="active"||!(await checkPassword(password,u.password_hash,env)))return error("INVALID_CREDENTIALS","Email or password is incorrect.",401);
    if(!u.email_verified_at)return error("EMAIL_NOT_VERIFIED","Verify your email before signing in.",403);
    return json({ok:true,...await createSession(env,u.id),tokenType:"Bearer"});
  }
  if(path==="/v1/auth/forgot-password" && method==="POST") {
    const b=await bodyOf(req), email=b?field(b,"email",254).toLowerCase():""; if(!emailOK(email))return error("INVALID_INPUT","Enter a valid email address.",400);
    if(await rateLimit(req,env,"forgot",email))return error("RATE_LIMITED","Too many attempts. Try again later.",429);
    const u=await env.DB.prepare("SELECT id FROM users WHERE email=? AND status='active' AND email_verified_at IS NOT NULL").bind(email).first<{id:string}>();
    if(u&&env.MAIL_API_URL&&env.MAIL_API_TOKEN&&env.PUBLIC_APP_URL) {
      const raw=token(); await env.DB.prepare("INSERT INTO auth_tokens(id,user_id,token_hash,purpose,expires_at) VALUES(?,?,?,'reset_password',datetime('now','+20 minutes'))").bind(crypto.randomUUID(),u.id,await digest(raw)).run();
      const link=env.PUBLIC_APP_URL.replace(/\/$/,"")+"/reset-password?token="+encodeURIComponent(raw);
      await sendMail(env,email,"Reset your VYRO password","Reset your password within 20 minutes: "+link,'<p>A VYRO password reset was requested.</p><p><a href="'+link+'">Reset password</a>. This link expires in 20 minutes.</p><p>If you did not request this, ignore this email.</p>');
    }
    return json({ok:true,message:"If an eligible account exists, password reset instructions will be sent."});
  }
  if(path==="/v1/auth/reset-password" && method==="POST") {
    const b=await bodyOf(req), raw=b?field(b,"token",256):"", password=b&&typeof b.password==="string"?b.password:"";
    if(!raw||!passwordOK(password))return error("INVALID_INPUT","A reset token and 12–128 character password are required.",400);
    if(!env.AUTH_PEPPER)return error("AUTH_NOT_CONFIGURED","Password security is not configured.",503);
    const row=await env.DB.prepare("SELECT id,user_id FROM auth_tokens WHERE token_hash=? AND purpose='reset_password' AND consumed_at IS NULL AND expires_at>datetime('now')").bind(await digest(raw)).first<{id:string;user_id:string}>();
    if(!row)return error("INVALID_OR_EXPIRED_TOKEN","This reset link is invalid or expired.",400);
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET password_hash=?,updated_at=datetime('now') WHERE id=?").bind(await hashPassword(password,env),row.user_id),
      env.DB.prepare("UPDATE auth_tokens SET consumed_at=datetime('now') WHERE user_id=? AND purpose='reset_password' AND consumed_at IS NULL").bind(row.user_id),
      env.DB.prepare("UPDATE sessions SET revoked_at=datetime('now') WHERE user_id=? AND revoked_at IS NULL").bind(row.user_id),
    ]);
    return json({ok:true,message:"Password reset. Sign in with your new password."});
  }
  if(path==="/v1/auth/google" && method==="POST") {
    const b=await bodyOf(req), idToken=b?field(b,"idToken",8192):""; if(!idToken)return error("INVALID_GOOGLE_TOKEN","Google ID token is required.",400);
    if(await rateLimit(req,env,"google","global"))return error("RATE_LIMITED","Too many attempts. Try again later.",429);
    const g=await googleClaims(idToken,env); if(!g)return error("INVALID_GOOGLE_TOKEN","Google sign-in could not be verified.",401);
    const userId=await googleUser(env,g); if(!userId)return error("ACCOUNT_LINK_REQUIRES_VERIFIED_EMAIL","Verify your existing email account before linking Google.",409);
    return json({ok:true,...await createSession(env,userId),tokenType:"Bearer"});
  }
  if(path==="/v1/auth/me" && method==="GET") {
    const m=/^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(req.headers.get("Authorization")??""); if(!m)return error("UNAUTHENTICATED","Sign in to continue.",401);
    const u=await env.DB.prepare("SELECT u.id,u.email,u.email_verified_at,p.username,p.display_name FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN profiles p ON p.user_id=u.id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active'").bind(await digest(m[1])).first();
    if(!u)return error("UNAUTHENTICATED","Sign in to continue.",401); return json({ok:true,user:u});
  }
  if(path==="/v1/auth/logout" && method==="POST") {
    const m=/^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(req.headers.get("Authorization")??"");
    if(m)await env.DB.prepare("UPDATE sessions SET revoked_at=datetime('now') WHERE token_hash=? AND revoked_at IS NULL").bind(await digest(m[1])).run();
    return json({ok:true,message:"Signed out."});
  }
  return null;
}
