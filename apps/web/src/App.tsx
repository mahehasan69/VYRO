import { useEffect, useState } from "react";
import type { FormEvent } from "react";

const API = import.meta.env.VITE_VYRO_API_URL || "https://vyro-api.mahehassan69.workers.dev";
type Mode = "login" | "register" | "verify" | "forgot" | "reset";
type User = { id?: string; email: string; username?: string; display_name?: string };
type Notice = { kind: "error" | "success"; text: string } | null;
type Diagnostic = { time: string; method: string; path: string; status: string; durationMs: number; bodyFields: string[]; error: string; errorCode: string; cfRay: string };

function reportDiagnostic(detail: Diagnostic) {
  window.dispatchEvent(new CustomEvent<Diagnostic>("vyro-diagnostic", { detail }));
}

async function request(path: string, body?: unknown, token?: string, method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
  const requestMethod = method ?? (body === undefined ? "GET" : "POST");
  const bodyFields = body && typeof body === "object" ? Object.keys(body as Record<string, unknown>).sort() : [];
  const started = performance.now();
  let response: Response;
  try {
    response = await fetch(API + path, {
      method: requestMethod,
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: "Bearer " + token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Network request failed";
    reportDiagnostic({ time: new Date().toISOString(), method: requestMethod, path, status: "NETWORK / CORS ERROR", durationMs: Math.round(performance.now() - started), bodyFields, error: message, errorCode: "FETCH_FAILED", cfRay: "" });
    throw new Error("Could not reach VYRO API. Open Diagnostics below and copy the report.");
  }
  const data = await response.json().catch(() => ({}));
  const detail: Diagnostic = {
    time: new Date().toISOString(), method: requestMethod, path, status: String(response.status),
    durationMs: Math.round(performance.now() - started), bodyFields,
    error: data?.error?.message || data?.message || "",
    errorCode: data?.error?.code || "",
    cfRay: response.headers.get("cf-ray") || "",
  };
  reportDiagnostic(detail);
  if (!response.ok) throw new Error(detail.error || "Request failed (" + response.status + ")");
  return data;
}

function DiagnosticsPanel() {
  const [last, setLast] = useState<Diagnostic | null>(null);
  const [check, setCheck] = useState("Not run");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const receive = (event: Event) => setLast((event as CustomEvent<Diagnostic>).detail);
    window.addEventListener("vyro-diagnostic", receive);
    return () => window.removeEventListener("vyro-diagnostic", receive);
  }, []);
  const runChecks = async () => {
    setBusy(true); setCheck("Checking API health and database…");
    try {
      await request("/v1/health");
      await request("/v1/ready");
      setCheck("Passed: API reachable and database connected.");
    } catch (error) {
      setCheck(error instanceof Error ? error.message : "Connection check failed.");
    } finally { setBusy(false); }
  };
  const report = [
    "VYRO diagnostic report (no passwords, OTPs, tokens or form values)",
    "Page URL: " + window.location.href,
    "Page origin: " + window.location.origin,
    "API base: " + API,
    "Build mode: " + import.meta.env.MODE,
    "Build ID: " + (import.meta.env.VITE_VYRO_BUILD_ID || "not set"),
    "Browser: " + navigator.userAgent,
    "Connection check: " + check,
    "Last request: " + (last ? JSON.stringify(last, null, 2) : "No API request recorded"),
  ].join("\n");
  return <details className="diagnostics-panel">
    <summary><span>Connection diagnostics</span><small>Help us trace login and registration errors</small></summary>
    <div className="diagnostics-content">
      <div className="diagnostics-actions">
        <button type="button" className="outline-button" onClick={()=>void runChecks()} disabled={busy}>{busy ? "Checking…" : "Run connection checks"}</button>
        <button type="button" className="text-button" onClick={()=>void navigator.clipboard.writeText(report)}>Copy diagnostic report</button>
      </div>
      <div className="diagnostic-status"><span>Check result</span><b>{check}</b></div>
      <div className="diagnostic-status"><span>Page origin</span><b>{window.location.origin}</b></div>
      <div className="diagnostic-status"><span>API endpoint</span><b>{API}</b></div>
      {last ? <div className="diagnostic-last">
        <div className="diagnostic-status"><span>Last request</span><b>{last.method} {last.path} · HTTP {last.status}</b></div>
        <div className="diagnostic-status"><span>Duration</span><b>{last.durationMs} ms</b></div>
        <div className="diagnostic-status"><span>Submitted field names only</span><b>{last.bodyFields.join(", ") || "No request body"}</b></div>
        {last.errorCode && <div className="diagnostic-status"><span>API error code</span><b>{last.errorCode}</b></div>}
        {last.error && <p className="diagnostic-error">{last.error}</p>}
        {last.cfRay && <div className="diagnostic-status"><span>Cloudflare Ray ID</span><b>{last.cfRay}</b></div>}
        <small>Captured: {last.time}</small>
      </div> : <p className="diagnostic-hint">No request recorded yet. Run the checks or try signing in to capture the exact result.</p>}
      <p className="diagnostic-hint">This report deliberately excludes passwords, verification codes, session tokens and the actual values entered in the form.</p>
    </div>
  </details>;
}

function Brand() { return <div className="brand"><span className="brand-mark">V</span><span>VYRO</span></div>; }

function AuthScreen() {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [code, setCode] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const switchMode = (next: Mode) => { setNotice(null); setMode(next); };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setNotice(null);
    try {
      if (mode === "register") {
        await request("/v1/auth/register", { email, password, username, displayName });
        setMode("verify"); setNotice({ kind: "success", text: "Account created. Enter the six-digit code sent to your email." });
      } else if (mode === "verify") {
        await request("/v1/auth/verify-email", { email, code });
        setMode("login"); setCode(""); setNotice({ kind: "success", text: "Email verified. You can now sign in." });
      } else if (mode === "login") {
        const data = await request("/v1/auth/login", { email, password });
        sessionStorage.setItem("vyro_session", data.token); window.dispatchEvent(new Event("vyro-auth"));
      } else if (mode === "forgot") {
        await request("/v1/auth/forgot-password", { email }); setMode("reset");
        setNotice({ kind: "success", text: "If your account is eligible, a reset code has been sent." });
      } else {
        await request("/v1/auth/reset-password", { email, code, password });
        setMode("login"); setCode(""); setPassword(""); setNotice({ kind: "success", text: "Password updated. Sign in with your new password." });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Something went wrong.";
      setNotice({ kind: "error", text: message });
      if (message.toLowerCase().includes("verify your email")) setMode("verify");
    } finally { setBusy(false); }
  };
  const title = mode === "register" ? "Create your space." : mode === "verify" ? "One last step." : mode === "forgot" ? "Get back in." : mode === "reset" ? "Set a new password." : "Your world, in motion.";
  const subtitle = mode === "register" ? "Join a network built for discovery, not popularity contests." : mode === "verify" ? "Check your inbox for your six-digit verification code." : mode === "forgot" ? "We'll send a reset code if an eligible account exists." : mode === "reset" ? "Enter the code from your email and choose a new password." : "A more thoughtful place to discover people, ideas and moments.";
  return <main className="auth-layout">
    <section className="auth-visual"><div className="visual-orbit orbit-one"/><div className="visual-orbit orbit-two"/><div className="visual-glow"/>
      <div className="visual-top"><Brand/><span className="beta-label">A NEW SOCIAL SPACE</span></div>
      <div className="visual-copy"><div className="eyebrow"><span className="eyebrow-dot"/> BUILT FOR REAL DISCOVERY</div><h1>Find your<br/><em>own signal.</em></h1><p>Less noise. More perspective. A network where good ideas can travel further — whoever shares them.</p><div className="visual-points"><span><b>01</b> Organic discovery</span><span><b>02</b> Fair creator reach</span><span><b>03</b> Your interests, your feed</span></div></div>
      <div className="visual-footer"><span>VYRO / SOCIAL, REIMAGINED</span><span>01 — 03</span></div>
    </section>
    <section className="auth-panel"><div className="mobile-brand"><Brand/></div><div className="auth-card">
      <div className="auth-heading"><div className="eyebrow">WELCOME TO VYRO</div><h2>{title}</h2><p>{subtitle}</p></div>
      <form onSubmit={submit}>
        {mode === "register" && <><label>Display name<input value={displayName} onChange={e=>setDisplayName(e.target.value)} placeholder="How people will know you" maxLength={60} required/></label><label>Username<div className="input-prefix"><span>@</span><input value={username} onChange={e=>setUsername(e.target.value)} placeholder="yourname" minLength={3} maxLength={24} pattern="[A-Za-z0-9_]{3,24}" required/></div><small>3–24 letters, numbers or underscores</small></label></>}
        <label>Email address<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required/></label>
        {(mode === "login" || mode === "register" || mode === "reset") && <label>{mode === "reset" ? "New password" : "Password"}<input type="password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="At least 12 characters" minLength={12} maxLength={128} autoComplete={mode === "login" ? "current-password" : "new-password"} required/></label>}
        {(mode === "verify" || mode === "reset") && <label>Six-digit code<input className="code-input" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,"").slice(0,6))} placeholder="000000" pattern="[0-9]{6}" minLength={6} maxLength={6} required/></label>}
        {notice && <div className={"notice " + notice.kind} role="status">{notice.text}</div>}
        <button className="primary-button" type="submit" disabled={busy}>{busy ? <span className="spinner"/> : null}{busy ? "Please wait…" : mode === "register" ? "Create account" : mode === "verify" ? "Verify email" : mode === "forgot" ? "Send reset code" : mode === "reset" ? "Update password" : "Sign in"} <span>↗</span></button>
      </form>
      {mode === "verify" && <button className="text-button resend" onClick={async()=>{setBusy(true);setNotice(null);try{await request("/v1/auth/resend-verification",{email});setNotice({kind:"success",text:"If your account needs verification, a new code has been sent."});}catch(e){setNotice({kind:"error",text:e instanceof Error?e.message:"Could not resend code."});}finally{setBusy(false);}}} disabled={busy}>Resend verification code</button>}
      {mode === "login" && <div className="auth-links"><button className="text-button" onClick={()=>switchMode("forgot")}>Forgot password?</button><span>New to VYRO? <button className="inline-link" onClick={()=>switchMode("register")}>Create account</button></span></div>}
      {mode === "register" && <div className="auth-links centered">Already have an account? <button className="inline-link" onClick={()=>switchMode("login")}>Sign in</button></div>}
      {(mode === "verify" || mode === "forgot" || mode === "reset") && <div className="auth-links centered"><button className="inline-link" onClick={()=>switchMode("login")}>← Back to sign in</button></div>}
      <div className="auth-legal">By continuing, you agree to use VYRO responsibly and respect the people in your network.</div>
      <DiagnosticsPanel/>
    </div><div className="panel-bottom"><span>© 2026 VYRO</span><span>MADE FOR CONNECTION</span></div></section>
  </main>;
}

const navItems = [{icon:"⌂",label:"Home"},{icon:"⌕",label:"Explore"},{icon:"♡",label:"Notifications"},{icon:"▤",label:"Bookmarks"},{icon:"◎",label:"Profile"},{icon:"✉",label:"Messages"}];
type Post = {id:string;body:string;published_at:string;username:string;display_name:string;like_count:number;comment_count:number;liked:number;bookmarked:number};
type Creator = {username:string;display_name:string;bio:string;followers:number;following:number};
type ProfileData = {display_name:string;username:string;bio:string;followers:number;following:number;posts:number};
type CommentData = {id:string;body:string;created_at:string;username:string;display_name:string};
type OwnPost = {id:string;body:string;visibility:string;status:string;created_at:string;review_status:string|null;review_note:string|null};
function NetworkShell({user,onLogout}:{user:User;onLogout:()=>void}) {
  const [active,setActive]=useState("Home"),[tab,setTab]=useState("for-you"),[posts,setPosts]=useState<Post[]>([]),[draft,setDraft]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[query,setQuery]=useState(""),[creators,setCreators]=useState<Creator[]>([]);const [ownPosts,setOwnPosts]=useState<OwnPost[]>([]),[ownPostsError,setOwnPostsError]=useState(""),[profile,setProfile]=useState<ProfileData|null>(null),[profileName,setProfileName]=useState(""),[profileBio,setProfileBio]=useState(""),[profileBusy,setProfileBusy]=useState(false),[commentPost,setCommentPost]=useState<Post|null>(null),[comments,setComments]=useState<CommentData[]>([]),[commentDraft,setCommentDraft]=useState(""),[commentBusy,setCommentBusy]=useState(false);
  const name=user.display_name||user.username||user.email.split("@")[0],initial=name.slice(0,1).toUpperCase(),token=sessionStorage.getItem("vyro_session")||undefined;
  const load=async()=>{setBusy(true);try{const d=await request("/v1/feed?tab="+tab+"&limit=20",undefined,token);setPosts(d.posts||[]);}catch(e){setNotice(e instanceof Error?e.message:"Feed unavailable.");}finally{setBusy(false);}};
  useEffect(()=>{if(active==="Home")void load();},[active,tab]);
  useEffect(()=>{if(active==="Profile")void loadProfile();},[active]);
  const publish=async(e:FormEvent)=>{e.preventDefault();if(!draft.trim())return;setBusy(true);try{await request("/v1/posts",{body:draft.trim(),visibility:"public"},token);setDraft("");await load();setNotice("Your post is live.");}catch(x){setNotice(x instanceof Error?x.message:"Could not publish.");}finally{setBusy(false);}};
  const openComments=async(p:Post)=>{setCommentPost(p);setComments([]);setCommentDraft("");try{const d=await request("/v1/posts/"+p.id+"/comments",undefined,token);setComments(d.comments||[]);}catch(e){setNotice(e instanceof Error?e.message:"Could not load comments.");}};
  const sendComment=async(e:FormEvent)=>{e.preventDefault();if(!commentPost||!commentDraft.trim())return;setCommentBusy(true);try{await request("/v1/posts/"+commentPost.id+"/comments",{body:commentDraft.trim()},token);setCommentDraft("");const d=await request("/v1/posts/"+commentPost.id+"/comments",undefined,token);setComments(d.comments||[]);setPosts(a=>a.map(x=>x.id===commentPost.id?{...x,comment_count:x.comment_count+1}:x));}catch(x){setNotice(x instanceof Error?x.message:"Could not add comment.");}finally{setCommentBusy(false);}};
  const hidePost=async(p:Post)=>{try{await request("/v1/posts/"+p.id+"/feedback",{type:"hide"},token);setPosts(a=>a.filter(x=>x.id!==p.id));setNotice("Post hidden from your feed.");}catch(e){setNotice(e instanceof Error?e.message:"Could not hide post.");}};
  const loadProfile=async()=>{setProfileBusy(true);setOwnPostsError("");try{const d=await request("/v1/profile/me",undefined,token);const v=d.profile as ProfileData|null;if(!v)throw new Error("Your profile record was not found. Please sign out and sign in again.");setProfile(v);setProfileName(v.display_name||"");setProfileBio(v.bio||"");try{const m=await request("/v1/posts/mine",undefined,token);setOwnPosts(m.posts||[]);}catch{setOwnPosts([]);setOwnPostsError("Your profile is available. Post history will appear when the Creator Studio API is deployed.");}}catch(e){setProfile(null);setNotice(e instanceof Error?e.message:"Could not load profile.");}finally{setProfileBusy(false);}};
  const saveProfile=async(e:FormEvent)=>{e.preventDefault();setProfileBusy(true);try{await request("/v1/profile/me",{displayName:profileName,bio:profileBio},token,"PATCH");await loadProfile();setNotice("Profile updated.");}catch(x){setNotice(x instanceof Error?x.message:"Could not save profile.");}finally{setProfileBusy(false);}};
  const like=async(p:Post)=>{try{if(p.liked)await request("/v1/posts/"+p.id+"/like",undefined,token,"DELETE");else await request("/v1/posts/"+p.id+"/like",{},token);setPosts(a=>a.map(x=>x.id===p.id?{...x,liked:p.liked?0:1,like_count:p.like_count+(p.liked?-1:1)}:x));}catch(e){setNotice(e instanceof Error?e.message:"Action failed.");}};
  const bookmark=async(p:Post)=>{try{if(p.bookmarked)await request("/v1/posts/"+p.id+"/bookmark",undefined,token,"DELETE");else await request("/v1/posts/"+p.id+"/bookmark",{},token);setPosts(a=>a.map(x=>x.id===p.id?{...x,bookmarked:p.bookmarked?0:1}:x));}catch(e){setNotice(e instanceof Error?e.message:"Action failed.");}};
  const search=async(e:FormEvent)=>{e.preventDefault();try{const d=await request("/v1/creators?q="+encodeURIComponent(query),undefined,token);setCreators(d.creators||[]);}catch(x){setNotice(x instanceof Error?x.message:"Search failed.");}};
  const follow=async(creator:Creator)=>{try{if(creator.following)await request("/v1/follows?username="+encodeURIComponent(creator.username),undefined,token,"DELETE");else await request("/v1/follows",{username:creator.username},token);setCreators(a=>a.map(x=>x.username===creator.username?{...x,following:creator.following?0:1,followers:Math.max(0,x.followers+(creator.following?-1:1))}:x));}catch(e){setNotice(e instanceof Error?e.message:"Follow action failed.");}};
  return <div className="network-app"><aside className="sidebar"><Brand/><div className="sidebar-label">YOUR SPACE</div><nav>{navItems.map(n=><button key={n.label} className={"nav-item "+(active===n.label?"active":"")} onClick={()=>setActive(n.label)}><span>{n.icon}</span>{n.label}</button>)}</nav><div className="sidebar-bottom"><div className="mini-user"><div className="avatar">{initial}</div><div><b>{name}</b><small>@{user.username||"creator"}</small></div><button onClick={onLogout}>↗</button></div></div></aside>
  <main className="network-main"><header className="network-header"><div><span className="eyebrow">YOUR NETWORK</span><h1>{active}</h1></div><button type="button" className="header-profile-button" onClick={()=>setActive("Profile")} aria-label="Open your profile" title="Open your profile"><span className="avatar">{initial}</span></button></header>{notice&&<div className="app-notice">{notice}<button onClick={()=>setNotice("")}>×</button></div>}
  {active==="Home"&&<><section className="welcome-banner compact-welcome"><div><span className="eyebrow">YOUR SPACE, YOUR PERSPECTIVE</span><h2>Good to see you,<br/><em>{name.split(" ")[0]}.</em></h2><p>Share something worth discovering.</p></div><div className="banner-art"><div className="banner-ring ring-a"/><div className="banner-ring ring-b"/><span>V</span></div></section>
  <form className="composer" onSubmit={publish}><div className="avatar">{initial}</div><div className="composer-main"><textarea value={draft} onChange={e=>setDraft(e.target.value)} placeholder="What’s on your mind? Share an idea or a moment…" maxLength={5000}/><div className="composer-bottom"><span>{draft.length}/5000</span><button className="primary-button mini-primary" disabled={busy||!draft.trim()}>Publish post ↗</button></div></div></form>
  <div className="feed-toolbar"><div><span className="eyebrow">THE COMMUNITY</span><h3>Your feed</h3></div><div className="feed-tabs"><button className={tab==="for-you"?"selected":""} onClick={()=>setTab("for-you")}>For you</button><button className={tab==="following"?"selected":""} onClick={()=>setTab("following")}>Following</button></div></div>
  {busy?<div className="feed-loading">Loading…</div>:posts.length===0?<div className="empty-feed"><div className="empty-icon">✳</div><h3>Your signal starts here.</h3><p>No posts yet. Publish the first post or discover creators to build your network.</p><button className="outline-button" onClick={()=>setActive("Explore")}>Discover creators ↗</button></div>:<div className="posts-list">{posts.map(p=><article className="post-card" key={p.id}><div className="post-head"><div className="avatar">{p.display_name.slice(0,1).toUpperCase()}</div><div className="post-author"><b>{p.display_name}</b><small>@{p.username} · {new Date(p.published_at).toLocaleString()}</small></div></div><p className="post-body">{p.body}</p><div className="post-actions"><button className={p.liked?"action-on":""} onClick={()=>void like(p)}>♡ <span>{p.like_count} Likes</span></button><button onClick={()=>void openComments(p)}>◷ <span>{p.comment_count} Comments</span></button><button className="post-more" onClick={()=>void hidePost(p)} aria-label="Hide post" title="Hide this post">···</button><button className={p.bookmarked?"action-on":""} onClick={()=>void bookmark(p)}>▤ <span>Save</span></button></div></article>)}</div>}</>}
  {active==="Explore"&&<section className="section-page"><div className="page-intro"><span className="eyebrow">FIND YOUR PEOPLE</span><h2>Discover new voices.</h2><p>Search creators by username or display name. Discovery doesn't depend only on follower counts.</p></div><form className="search-form" onSubmit={search}><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search creators…" minLength={2}/><button className="primary-button mini-primary">Search ↗</button></form><div className="creator-results">{creators.map(c=><div className="creator-card" key={c.username}><div className="avatar large">{c.display_name.slice(0,1).toUpperCase()}</div><div className="creator-info"><b>{c.display_name}</b><small>@{c.username} · {c.followers} followers</small><p>{c.bio||"A new voice in VYRO."}</p></div><button className="outline-button" onClick={()=>void follow(c)}>{c.following?"Unfollow":"Follow"}</button></div>)}</div></section>}
  {active==="Notifications"&&<SimpleDataList endpoint="/v1/notifications" title="You're all caught up."/>}
  {active==="Bookmarks"&&<SimpleDataList endpoint="/v1/bookmarks" title="No bookmarks yet."/>}
  {active==="Profile"&&<section className="section-page profile-page"><div className="page-intro"><span className="eyebrow">YOUR IDENTITY</span><h2>Your profile.</h2><p>Shape how people discover you across VYRO.</p></div>{profileBusy&&!profile?<div className="feed-loading">Loading profile…</div>:<><div className="profile-summary"><div className="profile-avatar">{initial}</div><div><h3>{profile?.display_name||name}</h3><span>@{profile?.username||user.username||"creator"}</span></div></div><div className="profile-stats"><div><b>{profile?.posts??0}</b><span>Posts</span></div><div><b>{profile?.followers??0}</b><span>Followers</span></div><div><b>{profile?.following??0}</b><span>Following</span></div></div><section className="own-posts"><div className="own-posts-heading"><div><span className="eyebrow">CREATOR STUDIO</span><h3>Your posts & review status</h3></div><button className="outline-button" onClick={()=>void loadProfile()}>Refresh</button></div>{ownPostsError?<p className="own-post-empty">{ownPostsError}</p>:ownPosts.length?ownPosts.map(p=><article className="own-post-row" key={p.id}><div className="own-post-copy"><p>{p.body}</p><time>{new Date(p.created_at).toLocaleString()}</time></div><span className={"review-state state-"+p.status}>{p.status==="processing"?"In safety review":p.status==="published"?"Published":p.status==="limited"?"Limited":p.status}</span></article>):<p className="own-post-empty">Your submitted posts will appear here.</p>}</section><form className="profile-edit" onSubmit={saveProfile}><label>Display name<input value={profileName} onChange={e=>setProfileName(e.target.value)} maxLength={60} required/></label><label>Bio<textarea value={profileBio} onChange={e=>setProfileBio(e.target.value)} maxLength={280} placeholder="A little about you…"/></label><div className="profile-form-bottom"><span>{profileBio.length}/280</span><button className="primary-button mini-primary" disabled={profileBusy}>Save profile</button></div></form></>}</section>}
  {active==="Messages"&&<section className="section-page"><div className="page-intro"><span className="eyebrow">PRIVATE CONNECTIONS</span><h2>Messages are coming.</h2><p>Private conversations will be built with safety and abuse controls. Messaging is not enabled yet.</p></div></section>}
  <footer className="network-footer">VYRO <span>•</span> ORGANIC BY DESIGN <span>•</span> BUILDING WITH CARE</footer>{commentPost&&<div className="comment-overlay" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setCommentPost(null);}}><section className="comment-dialog" role="dialog" aria-modal="true" aria-label="Comments"><header><div><span className="eyebrow">CONVERSATION</span><h2>Comments</h2></div><button className="comment-close" onClick={()=>setCommentPost(null)} aria-label="Close comments">×</button></header><div className="comment-original"><b>{commentPost.display_name} <small>@{commentPost.username}</small></b><p>{commentPost.body}</p></div><div className="comment-list">{comments.length?comments.map(c=><article className="comment-item" key={c.id}><div className="avatar">{(c.display_name||c.username).slice(0,1).toUpperCase()}</div><div><b>{c.display_name} <small>@{c.username}</small></b><p>{c.body}</p><time>{new Date(c.created_at).toLocaleString()}</time></div></article>):<div className="comment-empty">No comments yet. Start the conversation.</div>}</div><form className="comment-form" onSubmit={sendComment}><input value={commentDraft} onChange={e=>setCommentDraft(e.target.value)} placeholder="Write a thoughtful reply…" maxLength={1200}/><button className="primary-button mini-primary" disabled={commentBusy||!commentDraft.trim()}>Reply ↗</button></form></section></div>}</main><nav className="mobile-nav">{navItems.map(n=><button key={n.label} className={active===n.label?"active":""} onClick={()=>setActive(n.label)}><span>{n.icon}</span>{n.label}</button>)}</nav></div>;
}
function SimpleDataList({endpoint,title}:{endpoint:string;title:string}){const [items,setItems]=useState<Record<string,unknown>[]>([]);useEffect(()=>{request(endpoint,undefined,sessionStorage.getItem("vyro_session")||undefined).then(d=>setItems(d.notifications||d.posts||[])).catch(()=>{});},[endpoint]);return <section className="section-page"><div className="page-intro"><span className="eyebrow">YOUR ACTIVITY</span><h2>{endpoint.includes("bookmark")?"Saved posts":"Recent activity"}</h2></div>{items.length?items.map((x,i)=><article className="post-card" key={String(x.id||i)}><b>{String(x.display_name||x.username||x.type||"VYRO activity")}</b><p>{String(x.body||x.type||"")}</p><small>{String(x.created_at||x.published_at||"")}</small></article>):<div className="empty-feed"><h3>{title}</h3><p>Activity will appear here as your network grows.</p></div>}</section>}
export default function App() {
  const [session,setSession]=useState(sessionStorage.getItem("vyro_session")); const [user,setUser]=useState<User|null>(null); const [checking,setChecking]=useState(Boolean(session));
  const logout=async()=>{const token=sessionStorage.getItem("vyro_session");try{if(token)await request("/v1/auth/logout",{},token);}catch{}sessionStorage.removeItem("vyro_session");setSession(null);setUser(null);};
  useEffect(()=>{const sync=()=>setSession(sessionStorage.getItem("vyro_session"));window.addEventListener("vyro-auth",sync);return()=>window.removeEventListener("vyro-auth",sync);},[]);
  useEffect(()=>{if(!session){setChecking(false);setUser(null);return;}let alive=true;setChecking(true);request("/v1/auth/me",undefined,session).then(data=>{if(alive)setUser(data.user as User);}).catch(()=>{if(alive){sessionStorage.removeItem("vyro_session");setSession(null);setUser(null);}}).finally(()=>{if(alive)setChecking(false);});return()=>{alive=false;};},[session]);
  if(checking)return <div className="loading-screen"><Brand/><div className="spinner large-spinner"/></div>;
  return user?<NetworkShell user={user} onLogout={logout}/>:<AuthScreen/>;
}
