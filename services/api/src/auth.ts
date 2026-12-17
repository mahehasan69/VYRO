import type { Env } from "./index";
const enc = new TextEncoder();
const json = (data: unknown, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
const error = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const b64 = (v: Uint8Array) => btoa(String.fromCharCode(...v)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const unb64 = (v: string) => Uint8Array.from(atob(v.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4-v.length%4)%4)), c => c.charCodeAt(0));
const token = () => { const v = new Uint8Array(32); crypto.getRandomValues(v); return b64(v); };
const SESSION_COOKIE = "__Host-vyro_session";
const cookieHeader = (value: string, maxAge: number) => `${SESSION_COOKIE}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=None`;
function sessionFromRequest(req: Request) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(req.headers.get("Authorization") ?? "");
  if (bearer) return bearer[1];
  const item = (req.headers.get("Cookie") ?? "").split(";").map(part => part.trim()).find(part => part.startsWith(SESSION_COOKIE + "="));
  const value = item?.slice(SESSION_COOKIE.length + 1) ?? "";
  return /^[A-Za-z0-9_-]{30,100}$/.test(value) ? value : null;
}
const digest = async (v: string) => b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(v))));
async function bodyOf(req: Request) {
  if (Number(req.headers.get("content-length") ?? "0") > 16384) return null;
  try { const raw = await req.text(); if (raw.length > 16384) return null; const v: unknown = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}
const field = (b: Record<string, unknown>, k: string, n=512) => typeof b[k] === "string" ? (b[k] as string).trim().slice(0,n) : "";
const emailOK = (v: string) => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const passwordOK = (v: string) => v.length >= 12 && v.length <= 128;
// Cloudflare Workers Web Crypto limits a single PBKDF2 derive operation to 100,000 iterations.
const PASSWORD_PBKDF2_ITERATIONS = 100_000;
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
export async function cleanupExpiredAuthAttempts(env: Env): Promise<void> {
  await env.DB.prepare(`DELETE FROM auth_attempts
    WHERE id IN (
      SELECT id FROM auth_attempts
      WHERE created_at < datetime('now','-1 day')
      ORDER BY created_at
      LIMIT 500
    )`).run();
}

async function hashPassword(password: string, env: Env) {
  if (!env.AUTH_PEPPER) throw new Error("Missing AUTH_PEPPER");
  const salt = new Uint8Array(16); crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey("raw",enc.encode(password+env.AUTH_PEPPER),"PBKDF2",false,["deriveBits"]);
  const result = new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt,iterations:PASSWORD_PBKDF2_ITERATIONS},key,256));
  return `pbkdf2-sha256$${PASSWORD_PBKDF2_ITERATIONS}$${b64(salt)}$${b64(result)}`;
}
async function checkPassword(password: string, stored: string, env: Env) {
  if (!env.AUTH_PEPPER) return false;
  const [scheme,rounds,salt,expected] = stored.split("$"); const n=Number(rounds);
  if (scheme!=="pbkdf2-sha256" || !Number.isInteger(n) || n<100000 || n>PASSWORD_PBKDF2_ITERATIONS) return false;
  try {
    const key=await crypto.subtle.importKey("raw",enc.encode(password+env.AUTH_PEPPER),"PBKDF2",false,["deriveBits"]);
    const actual=new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:unb64(salt),iterations:n},key,256));
    const exp=unb64(expected); if(actual.length!==exp.length)return false;
    let diff=0; for(let i=0;i<actual.length;i++) diff|=actual[i]^exp[i]; return diff===0;
  } catch { return false; }
}
async function sendMail(env: Env,to: string,subject: string,text: string,html: string) {
  if(!env.RESEND_API_KEY) return false;
  const from = env.RESEND_FROM || "VYRO <no-reply@mail.wonderlin.online>";
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + env.RESEND_API_KEY },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    });
    return r.ok;
  } catch { return false; }
}

async function otpHash(code: string, env: Env) {
  if (!env.AUTH_PEPPER) throw new Error("Missing AUTH_PEPPER");
  const key = await crypto.subtle.importKey("raw", enc.encode(env.AUTH_PEPPER), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  return b64(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode("vyro-otp-v1:"+code))));
}
function constantTimeEqual(a: string, b: string) { if(a.length!==b.length)return false; let diff=0; for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i); return diff===0; }
function makeOtp() {
  const v = new Uint32Array(1); crypto.getRandomValues(v);
  return String(v[0] % 1000000).padStart(6,"0");
}
async function issueOtp(env: Env, userId: string, purpose: "verify_email"|"reset_password", email: string) {
  const recent = await env.DB.prepare("SELECT id FROM auth_tokens WHERE user_id=? AND purpose=? AND julianday(created_at)>julianday('now','-60 seconds')").bind(userId,purpose).first();
  if (recent) return {cooldown:true};
  const code=makeOtp(), hash=await otpHash(code,env);
  await env.DB.batch([
    env.DB.prepare("UPDATE auth_tokens SET consumed_at=datetime('now') WHERE user_id=? AND purpose=? AND consumed_at IS NULL").bind(userId,purpose),
    env.DB.prepare("INSERT INTO auth_tokens(id,user_id,token_hash,purpose,expires_at,attempt_count) VALUES(?,?,?, ?,datetime('now','+5 minutes'),0)").bind(crypto.randomUUID(),userId,hash,purpose),
  ]);
  const subject=purpose==="verify_email"?"Your VYRO verification code":"Your VYRO password reset code";
  const purposeText=purpose==="verify_email"?"verify your email address":"reset your password";
  const sent=await sendMail(env,email,subject,`Your VYRO code is ${code}. Use it to ${purposeText}. It expires in 5 minutes. If you did not request this, ignore this email.`,
    `<div style="font-family:Arial,sans-serif"><h2>VYRO</h2><p>Use this code to ${purposeText}:</p><p style="font-size:32px;font-weight:700;letter-spacing:8px">${code}</p><p>This code expires in 5 minutes. Never share it with anyone.</p></div>`);
  return {cooldown:false,sent};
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

  if (path === "/v1/auth/call-token" && method === "POST") {
    const origin = req.headers.get("Origin") ?? "";
    const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map(v => v.trim()).filter(Boolean);
    const isStagingPagesOrigin = env.APP_ENV === "staging" && /^https:\/\/[a-z0-9-]+\.vyro-staging\.pages\.dev$/i.test(origin);
    if (!origin || (!allowed.includes(origin) && !isStagingPagesOrigin)) return error("ORIGIN_NOT_ALLOWED", "This app origin is not allowed.", 403);
    if (!env.CALLS_AUTH_SECRET || env.CALLS_AUTH_SECRET.length < 32) return error("CALLS_NOT_CONFIGURED", "Secure calling is not configured yet.", 503);
    const session = sessionFromRequest(req);
    if (!session) return error("UNAUTHENTICATED", "Sign in to continue.", 401);
    const record = await env.DB.prepare(`
      SELECT s.id AS session_id, u.id AS user_id
      FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=? AND s.revoked_at IS NULL
        AND julianday(s.expires_at)>julianday('now') AND u.status='active'
    `).bind(await digest(session)).first<{session_id:string;user_id:string}>();
    if (!record) return error("UNAUTHENTICATED", "Sign in to continue.", 401);
    const now = Math.floor(Date.now() / 1000);
    const header = b64(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
    const payload = b64(enc.encode(JSON.stringify({ sub: record.user_id, sid: record.session_id, aud: "tiazentalk-calls", scope: "call:connect", iat: now, exp: now + 300 })));
    const unsigned = header + "." + payload;
    const key = await crypto.subtle.importKey("raw", enc.encode(env.CALLS_AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(unsigned)));
    return json({ ok: true, token: unsigned + "." + b64(signature), expiresIn: 300 });
  }

  if(path==="/v1/auth/username-availability" && method==="GET") {
    const username=(url.searchParams.get("username") ?? "").trim();
    if(!usernameOK(username)) return json({valid:false,available:false});
    const existing=await env.DB.prepare("SELECT user_id FROM profiles WHERE LOWER(username)=LOWER(?) LIMIT 1").bind(username).first();
    return json({valid:true,available:!existing});
  }

  if(path==="/v1/auth/register" && method==="POST") {
    const b=await bodyOf(req); if(!b)return error("INVALID_BODY","Send a valid JSON object.",400);
    const email=field(b,"email",254).toLowerCase(), password=typeof b.password==="string"?b.password:"", username=field(b,"username",24), display=field(b,"displayName",60);
    if(!emailOK(email)||!passwordOK(password)||!usernameOK(username)||!display)return error("INVALID_INPUT","Use a valid email, a 12–128 character password, a 3–24 character username and a display name.",400);
    if(!env.AUTH_PEPPER||!env.RESEND_API_KEY)return error("AUTH_NOT_CONFIGURED","Password security and email delivery must be configured.",503);
    if(await rateLimit(req,env,"register",email))return error("RATE_LIMITED","Too many attempts. Try again in 15 minutes.",429);
    const duplicate=await env.DB.prepare("SELECT id FROM users WHERE email=? UNION SELECT user_id AS id FROM profiles WHERE LOWER(username)=LOWER(?)").bind(email,username).first();
    if(duplicate)return error("ACCOUNT_EXISTS","That email or username is already in use.",409);
    const id=crypto.randomUUID(), passHash=await hashPassword(password,env);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users(id,email,password_hash,auth_provider) VALUES(?,?,?,'email')").bind(id,email,passHash),
      env.DB.prepare("INSERT INTO profiles(user_id,username,display_name) VALUES(?,?,?)").bind(id,username,display),
    ]);
    const issued=await issueOtp(env,id,"verify_email",email);
    if(!issued.sent)return error("EMAIL_DELIVERY_FAILED","Your account is saved but the code could not be emailed. Use resend verification after delivery is fixed.",503);
    return json({ok:true,message:"Account created. Enter the 6-digit code sent to your email."},201);
  }
  if(path==="/v1/auth/verify-email" && method==="POST") {
    const b=await bodyOf(req), email=b?field(b,"email",254).toLowerCase():"", code=b?field(b,"code",6):"";
    if(!emailOK(email)||!/^\d{6}$/.test(code))return error("INVALID_INPUT","Enter your email and 6-digit code.",400);
    const u=await env.DB.prepare("SELECT id FROM users WHERE email=? AND email_verified_at IS NULL").bind(email).first<{id:string}>();
    if(!u)return error("INVALID_OR_EXPIRED_CODE","The code is invalid or expired.",400);
    const row=await env.DB.prepare("SELECT id,token_hash,attempt_count FROM auth_tokens WHERE user_id=? AND purpose='verify_email' AND consumed_at IS NULL AND expires_at>datetime('now') ORDER BY created_at DESC LIMIT 1").bind(u.id).first<{id:string;token_hash:string;attempt_count:number}>();
    if(!row || row.attempt_count>=5)return error("INVALID_OR_EXPIRED_CODE","The code is invalid or expired. Request a new code.",400);
    const expected=await otpHash(code,env);
    if(!constantTimeEqual(expected,row.token_hash)) {
      await env.DB.prepare("UPDATE auth_tokens SET attempt_count=attempt_count+1,consumed_at=CASE WHEN attempt_count+1>=5 THEN datetime('now') ELSE consumed_at END WHERE id=?").bind(row.id).run();
      return error("INVALID_OR_EXPIRED_CODE","The code is invalid or expired.",400);
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET email_verified_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND email_verified_at IS NULL").bind(u.id),
      env.DB.prepare("UPDATE auth_tokens SET consumed_at=datetime('now') WHERE id=? AND consumed_at IS NULL").bind(row.id),
      env.DB.prepare("UPDATE auth_tokens SET consumed_at=datetime('now') WHERE user_id=? AND purpose='verify_email' AND consumed_at IS NULL").bind(u.id),
    ]);
    return json({ok:true,message:"Email verified. You can now sign in."});
  }
  if(path==="/v1/auth/resend-verification" && method==="POST") {
    const b=await bodyOf(req), email=b?field(b,"email",254).toLowerCase():"";
    if(!emailOK(email))return error("INVALID_INPUT","Enter a valid email address.",400);
    if(await rateLimit(req,env,"resend-verification",email))return error("RATE_LIMITED","Too many attempts. Try again later.",429);
    const u=await env.DB.prepare("SELECT id,email FROM users WHERE email=? AND email_verified_at IS NULL").bind(email).first<{id:string;email:string}>();
    if(u) {
      const issued=await issueOtp(env,u.id,"verify_email",u.email);
      if(issued.cooldown)return error("COOLDOWN","Wait at least 60 seconds before requesting another code.",429);
      if(!issued.sent)return error("EMAIL_DELIVERY_FAILED","The code could not be sent. Try again later.",503);
    }
    return json({ok:true,message:"If the account needs verification, a code has been sent."});
  }
  if(path==="/v1/auth/login" && method==="POST") {
    const b=await bodyOf(req), email=b?field(b,"email",254).toLowerCase():"", password=b&&typeof b.password==="string"?b.password:"";
    if(!emailOK(email)||!password)return error("INVALID_CREDENTIALS","Email or password is incorrect.",401);
    if(await rateLimit(req,env,"login",email))return error("RATE_LIMITED","Too many attempts. Try again in 15 minutes.",429);
    const u=await env.DB.prepare("SELECT id,password_hash,email_verified_at,status FROM users WHERE email=?").bind(email).first<{id:string;password_hash:string|null;email_verified_at:string|null;status:string}>();
    if(!u?.password_hash||u.status!=="active"||!(await checkPassword(password,u.password_hash,env)))return error("INVALID_CREDENTIALS","Email or password is incorrect.",401);
    if(!u.email_verified_at)return error("EMAIL_NOT_VERIFIED","Verify your email before signing in.",403);
    const issued = await createSession(env,u.id);
    return json({ok:true,expiresAt:issued.expiresAt,tokenType:"Cookie"},200,{"Set-Cookie":cookieHeader(issued.token,30*86400)});
  }

  if(path==="/v1/auth/forgot-password" && method==="POST") {
    const b=await bodyOf(req), email=b?field(b,"email",254).toLowerCase():"";
    if(!emailOK(email))return error("INVALID_INPUT","Enter a valid email address.",400);
    if(await rateLimit(req,env,"forgot",email))return error("RATE_LIMITED","Too many attempts. Try again later.",429);
    const u=await env.DB.prepare("SELECT id,email FROM users WHERE email=? AND status='active' AND email_verified_at IS NOT NULL AND password_hash IS NOT NULL").bind(email).first<{id:string;email:string}>();
    if(u&&env.RESEND_API_KEY&&env.AUTH_PEPPER) {
      const issued=await issueOtp(env,u.id,"reset_password",u.email);
      if(issued.cooldown)return error("COOLDOWN","Wait at least 60 seconds before requesting another code.",429);
      if(!issued.sent)return error("EMAIL_DELIVERY_FAILED","The reset code could not be sent. Try again later.",503);
    }
    return json({ok:true,message:"If an eligible account exists, a password reset code has been sent."});
  }
  if(path==="/v1/auth/verify-reset-code" && method==="POST") {
    const b=await bodyOf(req), email=b?field(b,"email",254).toLowerCase():"", code=b?field(b,"code",6):"";
    if(!emailOK(email)||!/^[0-9]{6}$/.test(code))return error("INVALID_INPUT","Enter your email and 6-digit reset code.",400);
    if(!env.AUTH_PEPPER)return error("AUTH_NOT_CONFIGURED","Password security is not configured.",503);
    if(await rateLimit(req,env,"verify-reset",email))return error("RATE_LIMITED","Too many attempts. Try again later.",429);
    const u=await env.DB.prepare("SELECT id FROM users WHERE email=? AND status='active' AND email_verified_at IS NOT NULL").bind(email).first<{id:string}>();
    if(!u)return error("INVALID_OR_EXPIRED_CODE","The code is invalid or expired.",400);
    const row=await env.DB.prepare("SELECT id,token_hash,attempt_count FROM auth_tokens WHERE user_id=? AND purpose='reset_password' AND consumed_at IS NULL AND expires_at>datetime('now') ORDER BY created_at DESC LIMIT 1").bind(u.id).first<{id:string;token_hash:string;attempt_count:number}>();
    if(!row||row.attempt_count>=5)return error("INVALID_OR_EXPIRED_CODE","The code is invalid or expired. Request a new code.",400);
    if(!constantTimeEqual(await otpHash(code,env),row.token_hash)) {
      await env.DB.prepare("UPDATE auth_tokens SET attempt_count=attempt_count+1,consumed_at=CASE WHEN attempt_count+1>=5 THEN datetime('now') ELSE consumed_at END WHERE id=?").bind(row.id).run();
      return error("INVALID_OR_EXPIRED_CODE","The code is invalid or expired.",400);
    }
    return json({ok:true,message:"Reset code verified. Choose a new password."});
  }
  if(path==="/v1/auth/reset-password" && method==="POST") {
    const b=await bodyOf(req), email=b?field(b,"email",254).toLowerCase():"", code=b?field(b,"code",6):"", password=b&&typeof b.password==="string"?b.password:"";
    if(!emailOK(email)||!/^\d{6}$/.test(code)||!passwordOK(password))return error("INVALID_INPUT","Email, 6-digit reset code and a 12–128 character new password are required.",400);
    if(!env.AUTH_PEPPER)return error("AUTH_NOT_CONFIGURED","Password security is not configured.",503);
    const u=await env.DB.prepare("SELECT id FROM users WHERE email=? AND status='active' AND email_verified_at IS NOT NULL").bind(email).first<{id:string}>();
    if(!u)return error("INVALID_OR_EXPIRED_CODE","The code is invalid or expired.",400);
    const row=await env.DB.prepare("SELECT id,token_hash,attempt_count FROM auth_tokens WHERE user_id=? AND purpose='reset_password' AND consumed_at IS NULL AND expires_at>datetime('now') ORDER BY created_at DESC LIMIT 1").bind(u.id).first<{id:string;token_hash:string;attempt_count:number}>();
    if(!row||row.attempt_count>=5)return error("INVALID_OR_EXPIRED_CODE","The code is invalid or expired. Request a new code.",400);
    if(!constantTimeEqual(await otpHash(code,env),row.token_hash)) {
      await env.DB.prepare("UPDATE auth_tokens SET attempt_count=attempt_count+1,consumed_at=CASE WHEN attempt_count+1>=5 THEN datetime('now') ELSE consumed_at END WHERE id=?").bind(row.id).run();
      return error("INVALID_OR_EXPIRED_CODE","The code is invalid or expired.",400);
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET password_hash=?,updated_at=datetime('now') WHERE id=?").bind(await hashPassword(password,env),u.id),
      env.DB.prepare("UPDATE auth_tokens SET consumed_at=datetime('now') WHERE id=? AND consumed_at IS NULL").bind(row.id),
      env.DB.prepare("UPDATE auth_tokens SET consumed_at=datetime('now') WHERE user_id=? AND purpose='reset_password' AND consumed_at IS NULL").bind(u.id),
      env.DB.prepare("UPDATE sessions SET revoked_at=datetime('now') WHERE user_id=? AND revoked_at IS NULL").bind(u.id),
    ]);
    return json({ok:true,message:"Password changed. Sign in with your new password."});
  }
  if(path==="/v1/auth/google" && method==="POST") {
    const b=await bodyOf(req), idToken=b?field(b,"idToken",8192):""; if(!idToken)return error("INVALID_GOOGLE_TOKEN","Google ID token is required.",400);
    if(await rateLimit(req,env,"google","global"))return error("RATE_LIMITED","Too many attempts. Try again later.",429);
    const g=await googleClaims(idToken,env); if(!g)return error("INVALID_GOOGLE_TOKEN","Google sign-in could not be verified.",401);
    const userId=await googleUser(env,g); if(!userId)return error("ACCOUNT_LINK_REQUIRES_VERIFIED_EMAIL","Verify your existing email account before linking Google.",409);
    const issued = await createSession(env,userId);
    return json({ok:true,expiresAt:issued.expiresAt,tokenType:"Cookie"},200,{"Set-Cookie":cookieHeader(issued.token,30*86400)});
  }
  if(path==="/v1/auth/me" && method==="GET") {
    const session = sessionFromRequest(req); if(!session)return error("UNAUTHENTICATED","Sign in to continue.",401);
    const u=await env.DB.prepare("SELECT u.id,u.email,u.email_verified_at,p.username,p.display_name FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN profiles p ON p.user_id=u.id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active'").bind(await digest(session)).first();
    if(!u)return error("UNAUTHENTICATED","Sign in to continue.",401); return json({ok:true,user:u},200,{"Set-Cookie":cookieHeader(session,30*86400)});
  }
  if(path==="/v1/auth/call-token" && method==="POST") {
    if(!env.CALLS_AUTH_SECRET || env.CALLS_AUTH_SECRET.length < 32)
      return error("CALLING_NOT_CONFIGURED","Secure calling is not configured yet.",503);
    const session=sessionFromRequest(req);
    if(!session)return error("UNAUTHENTICATED","Sign in to start a call.",401);
    const current=await env.DB.prepare("SELECT s.id,s.user_id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active'").bind(await digest(session)).first<{id:string;user_id:string}>();
    if(!current)return error("UNAUTHENTICATED","Your session has expired. Sign in again.",401);
    const encode=(value:unknown)=>b64(new Uint8Array(new TextEncoder().encode(JSON.stringify(value)))).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
    const header=encode({alg:"HS256",typ:"JWT"});
    const now=Math.floor(Date.now()/1000);
    const payload=encode({sub:current.user_id,sid:current.id,aud:"tiazentalk-calls",scope:"call:connect",iat:now,exp:now+300});
    const signingInput=header+"."+payload;
    const key=await crypto.subtle.importKey("raw",enc.encode(env.CALLS_AUTH_SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
    const signature=b64(new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(signingInput))));
    return json({ok:true,token:signingInput+"."+signature,expiresIn:300});
  }
  if(path==="/v1/auth/logout" && method==="POST") {
    const session = sessionFromRequest(req);
    if(session)await env.DB.prepare("UPDATE sessions SET revoked_at=datetime('now') WHERE token_hash=? AND revoked_at IS NULL").bind(await digest(session)).run();
    return json({ok:true,message:"Signed out."},200,{"Set-Cookie":cookieHeader("",0)});
  }
  return null;
}
