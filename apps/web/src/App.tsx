import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";

const API = import.meta.env.VITE_VYRO_API_URL || "https://vyro-api.mahehassan69.workers.dev";
type Mode = "login" | "register" | "verify" | "forgot" | "reset";
type User = { id?: string; email: string; username?: string; display_name?: string };
type Notice = { kind: "error" | "success"; text: string } | null;
type Diagnostic = { time: string; method: string; path: string; status: string; durationMs: number; bodyFields: string[]; error: string; errorCode: string; cfRay: string };

function reportDiagnostic(detail: Diagnostic) {
  window.dispatchEvent(new CustomEvent<Diagnostic>("vyro-diagnostic", { detail }));
}

async function request(path: string, body?: unknown, token?: string, methodOverride?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE") {
  const method = methodOverride || (body === undefined ? "GET" : "POST");
  const bodyFields = body && typeof body === "object" ? Object.keys(body as Record<string, unknown>).sort() : [];
  const started = performance.now();
  let response: Response;
  try {
    response = await fetch(API + path, {
      method,
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: "Bearer " + token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Network request failed";
    reportDiagnostic({ time: new Date().toISOString(), method, path, status: "NETWORK / CORS ERROR", durationMs: Math.round(performance.now() - started), bodyFields, error: message, errorCode: "FETCH_FAILED", cfRay: "" });
    throw new Error("Could not reach VYRO API. Open Diagnostics below and copy the report.");
  }
  const data = await response.json().catch(() => ({}));
  const detail: Diagnostic = {
    time: new Date().toISOString(), method, path, status: String(response.status),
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

const navItems = [{icon:"⌂",label:"Home"},{icon:"⌕",label:"Explore"},{icon:"♡",label:"Notifications"},{icon:"✉",label:"Messages"},{icon:"▤",label:"Bookmarks"}];
type Post = {id:string;body:string;published_at:string;username:string;display_name:string;avatar_asset_id?:string|null;like_count:number;comment_count:number;view_count:number;liked:number;bookmarked:number};
type CommentItem = {id:string;parent_id:string|null;body:string;created_at:string;username:string;display_name:string};
type ActivityItem = {id:string;type:string;created_at:string;username:string;display_name:string;post_id:string|null};
type AnalyticsData = {posts:number;views:number;impressions:number;likes:number;comments:number;followers:number;engagementRate:number};
type PublicProfile = ProfileData & {following_me?:number;is_following?:number};
type Creator = {username:string;display_name:string;bio:string;avatar_asset_id?:string|null;followers:number;following:number};
type ProfileData = {username:string;display_name:string;bio:string;avatar_asset_id:string|null;discoverable:number;followers:number;following:number;posts:number};
function NetworkShell({user,onLogout}:{user:User;onLogout:()=>void}) {
  const [active,setActive]=useState("Home"),[tab,setTab]=useState("for-you"),[posts,setPosts]=useState<Post[]>([]),[draft,setDraft]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[query,setQuery]=useState(""),[creators,setCreators]=useState<Creator[]>([]);
  const [profile,setProfile]=useState<ProfileData|null>(null),[profilePosts,setProfilePosts]=useState<Post[]>([]),[profileLoading,setProfileLoading]=useState(false),[profileError,setProfileError]=useState(""),[editingProfile,setEditingProfile]=useState(false),[profileName,setProfileName]=useState(""),[profileBio,setProfileBio]=useState(""),[profileSaving,setProfileSaving]=useState(false),[avatarUploading,setAvatarUploading]=useState(false);
  const [commentTarget,setCommentTarget]=useState<Post|null>(null),[comments,setComments]=useState<CommentItem[]>([]),[commentDraft,setCommentDraft]=useState(""),[replyingTo,setReplyingTo]=useState<CommentItem|null>(null),[commentsLoading,setCommentsLoading]=useState(false),[commentSending,setCommentSending]=useState(false);
  const [editingPostId,setEditingPostId]=useState(""),[postDraft,setPostDraft]=useState(""),[notifications,setNotifications]=useState<ActivityItem[]>([]),[analytics,setAnalytics]=useState<AnalyticsData|null>(null),[analyticsPosts,setAnalyticsPosts]=useState<Record<string,unknown>[]>([]),[publicProfile,setPublicProfile]=useState<PublicProfile|null>(null),[publicPosts,setPublicPosts]=useState<Post[]>([]),[publicLoading,setPublicLoading]=useState(false),[publicError,setPublicError]=useState("");
  const viewedPosts=useRef(new Set<string>());
  const name=user.display_name||user.username||user.email.split("@")[0],initial=name.slice(0,1).toUpperCase(),token=sessionStorage.getItem("vyro_session")||undefined;
  const load=async()=>{setBusy(true);try{const d=await request("/v1/feed?tab="+tab+"&limit=20",undefined,token);setPosts(d.posts||[]);}catch(e){setNotice(e instanceof Error?e.message:"Feed unavailable.");}finally{setBusy(false);}};
  useEffect(()=>{if(active==="Home")void load();},[active,tab]);
  const loadNotifications=async()=>{try{const d=await request("/v1/notifications",undefined,token);setNotifications(d.notifications||[]);}catch(e){setNotice(e instanceof Error?e.message:"Could not load notifications.");}};
  const loadAnalytics=async()=>{try{const d=await request("/v1/creator/analytics",undefined,token);setAnalytics(d.summary||null);setAnalyticsPosts(d.posts||[]);}catch(e){setNotice(e instanceof Error?e.message:"Could not load creator analytics.");}};
  useEffect(()=>{if(active==="Profile")void loadAnalytics();if(active!=="Notifications")return;void loadNotifications();const timer=window.setInterval(()=>void loadNotifications(),30000);return()=>window.clearInterval(timer);},[active]);
  useEffect(()=>{if(active!=="Home"||!posts.length||!("IntersectionObserver" in window))return;const nodes=document.querySelectorAll<HTMLElement>("[data-vyro-post-id]");const observer=new IntersectionObserver(entries=>{for(const entry of entries){if(entry.isIntersecting&&entry.intersectionRatio>=0.5){const postId=(entry.target as HTMLElement).dataset.vyroPostId;if(postId&&!viewedPosts.current.has(postId)){viewedPosts.current.add(postId);void request("/v1/posts/"+postId+"/view",{},token).catch(()=>viewedPosts.current.delete(postId));}}}},{threshold:0.5});nodes.forEach(node=>observer.observe(node));return()=>observer.disconnect();},[active,posts]);
  const loadProfile=async()=>{setProfileLoading(true);setProfileError("");try{const d=await request("/v1/profile/me",undefined,token);if(!d.profile)throw new Error("Your profile record could not be found.");setProfile(d.profile as ProfileData);setProfileName(d.profile.display_name||"");setProfileBio(d.profile.bio||"");try{const mine=await request("/v1/posts/mine?limit=30",undefined,token);setProfilePosts(mine.posts||[]);}catch{setProfilePosts([]);}}catch(e){setProfileError(e instanceof Error?e.message:"Could not load your profile.");}finally{setProfileLoading(false);}};
  useEffect(()=>{void loadProfile();},[]);
  useEffect(()=>{if(active==="Profile")void loadProfile();},[active]);
  const uploadAvatar=async(e:ChangeEvent<HTMLInputElement>)=>{const input=e.currentTarget;const file=input.files?.[0];if(!file)return;if(file.size>5*1024*1024){setProfileError("Choose an image smaller than 5 MB.");input.value="";return;}setAvatarUploading(true);setProfileError("");try{const form=new FormData();form.append("avatar",file);const response=await fetch(API+"/v1/profile/avatar",{method:"POST",headers:{Authorization:"Bearer "+token},body:form});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data?.error?.message||"Could not upload your profile photo.");const assetId=String(data.avatar_asset_id||"");if(assetId){setPosts(current=>current.map(post=>post.username===user.username?{...post,avatar_asset_id:assetId}:post));setProfilePosts(current=>current.map(post=>({...post,avatar_asset_id:assetId})));setPublicPosts(current=>current.map(post=>post.username===user.username?{...post,avatar_asset_id:assetId}:post));setCreators(current=>current.map(creator=>creator.username===user.username?{...creator,avatar_asset_id:assetId}:creator));}await loadProfile();setNotice("Your profile photo has been updated.");}catch(error){setProfileError(error instanceof Error?error.message:"Could not upload your profile photo.");}finally{setAvatarUploading(false);input.value="";}};
  const saveProfile=async(e:FormEvent)=>{e.preventDefault();setProfileSaving(true);setProfileError("");try{await request("/v1/profile/me",{displayName:profileName,bio:profileBio},token,"PATCH");await loadProfile();setEditingProfile(false);setNotice("Profile updated successfully.");}catch(e){setProfileError(e instanceof Error?e.message:"Could not save your profile.");}finally{setProfileSaving(false);}};
  const openComments=async(p:Post)=>{setCommentTarget(p);setComments([]);setCommentDraft("");setReplyingTo(null);setCommentsLoading(true);try{const d=await request("/v1/posts/"+p.id+"/comments",undefined,token);setComments(d.comments||[]);}catch(e){setNotice(e instanceof Error?e.message:"Could not load comments.");}finally{setCommentsLoading(false);}};
  const addComment=async(e:FormEvent)=>{e.preventDefault();if(!commentTarget||!commentDraft.trim())return;setCommentSending(true);try{await request("/v1/posts/"+commentTarget.id+"/comments",{body:commentDraft.trim(),parentId:replyingTo?.id||null},token);setCommentDraft("");setReplyingTo(null);const d=await request("/v1/posts/"+commentTarget.id+"/comments",undefined,token);setComments(d.comments||[]);setPosts(a=>a.map(p=>p.id===commentTarget.id?{...p,comment_count:p.comment_count+1}:p));setProfilePosts(a=>a.map(p=>p.id===commentTarget.id?{...p,comment_count:p.comment_count+1}:p));}catch(e){setNotice(e instanceof Error?e.message:"Could not add comment.");}finally{setCommentSending(false);}};
  const savePost=async(p:Post)=>{try{await request("/v1/posts/"+p.id,{body:postDraft},token,"PATCH");const patch=(a:Post[])=>a.map(x=>x.id===p.id?{...x,body:postDraft}:x);setPosts(patch);setProfilePosts(patch);setEditingPostId("");setNotice("Post updated.");}catch(e){setNotice(e instanceof Error?e.message:"Could not update post.");}};
  const deletePost=async(p:Post)=>{if(!window.confirm("Delete this post? This cannot be undone."))return;try{await request("/v1/posts/"+p.id,undefined,token,"DELETE");setPosts(a=>a.filter(x=>x.id!==p.id));setProfilePosts(a=>a.filter(x=>x.id!==p.id));setProfile(x=>x?{...x,posts:Math.max(0,x.posts-1)}:x);void loadAnalytics();setNotice("Post deleted.");}catch(e){setNotice(e instanceof Error?e.message:"Could not delete post.");}};
  const openNotification=async(n:ActivityItem)=>{if(!n.post_id){await openCreatorProfile(n.username);return;}try{const d=await request("/v1/posts/"+n.post_id,undefined,token);const p=d.post as Post;if(!p?.id)throw new Error("That post is no longer available.");setPosts(current=>[p,...current.filter(item=>item.id!==p.id)]);setTab("for-you");setActive("Home");window.setTimeout(()=>{const target=Array.from(document.querySelectorAll<HTMLElement>("[data-vyro-post-id]")).find(node=>node.dataset.vyroPostId===p.id);target?.scrollIntoView({behavior:"smooth",block:"center"});if(target){target.classList.add("notification-post-focus");window.setTimeout(()=>target.classList.remove("notification-post-focus"),2200);}},300);}catch(e){setNotice(e instanceof Error?e.message:"That post is no longer available.");}};
  const publish=async(e:FormEvent)=>{e.preventDefault();if(!draft.trim())return;setBusy(true);try{await request("/v1/posts",{body:draft.trim(),visibility:"public"},token);setDraft("");await load();setNotice("Your post is live.");}catch(x){setNotice(x instanceof Error?x.message:"Could not publish.");}finally{setBusy(false);}};
  const like=async(p:Post)=>{try{await request("/v1/posts/"+p.id+"/like",p.liked?undefined:{} ,token,p.liked?"DELETE":"POST");const patch=(items:Post[])=>items.map(x=>x.id===p.id?{...x,liked:p.liked?0:1,like_count:Math.max(0,x.like_count+(p.liked?-1:1))}:x);setPosts(patch);setProfilePosts(patch);setPublicPosts(patch);}catch(e){setNotice(e instanceof Error?e.message:"Action failed.");}};
  const bookmark=async(p:Post)=>{try{await request("/v1/posts/"+p.id+"/bookmark",p.bookmarked?undefined:{} ,token,p.bookmarked?"DELETE":"POST");const patch=(items:Post[])=>items.map(x=>x.id===p.id?{...x,bookmarked:p.bookmarked?0:1}:x);setPosts(patch);setProfilePosts(patch);setPublicPosts(patch);}catch(e){setNotice(e instanceof Error?e.message:"Action failed.");}};
  const openCreatorProfile=async(username:string)=>{if(username===user.username){setActive("Profile");return;}setPublicLoading(true);setPublicError("");setPublicProfile(null);setPublicPosts([]);setActive("Public Profile");try{const d=await request("/v1/creators/"+encodeURIComponent(username),undefined,token);setPublicProfile(d.profile as PublicProfile);setPublicPosts(d.posts||[]);}catch(e){setPublicError(e instanceof Error?e.message:"Could not load this creator.");}finally{setPublicLoading(false);}};
  const toggleFollow=async(username:string,following:boolean)=>{try{if(following)await request("/v1/follows?username="+encodeURIComponent(username),undefined,token,"DELETE");else await request("/v1/follows",{username},token);setPublicProfile(p=>p?{...p,is_following:following?0:1,followers:Math.max(0,p.followers+(following?-1:1))}:p);setCreators(p=>p.map(c=>c.username===username?{...c,following:following?0:1,followers:Math.max(0,c.followers+(following?-1:1))}:c));}catch(e){setNotice(e instanceof Error?e.message:"Follow action failed.");}};
  const search=async(e:FormEvent)=>{e.preventDefault();try{const d=await request("/v1/creators?q="+encodeURIComponent(query),undefined,token);setCreators(d.creators||[]);}catch(x){setNotice(x instanceof Error?x.message:"Search failed.");}};
  const follow=async(username:string)=>{try{await request("/v1/follows",{username},token);setCreators(a=>a.map(x=>x.username===username?{...x,following:1}:x));}catch(e){setNotice(e instanceof Error?e.message:"Follow failed.");}};
  return <div className="network-app"><aside className="sidebar"><Brand/><div className="sidebar-label">YOUR SPACE</div><nav>{navItems.map(n=><button key={n.label} className={"nav-item "+(active===n.label?"active":"")} onClick={()=>setActive(n.label)}><span>{n.icon}</span>{n.label}</button>)}</nav><div className="sidebar-bottom"><div className="mini-user"><div className="avatar">{initial}</div><div><b>{name}</b><small>@{user.username||"creator"}</small></div><button onClick={onLogout}>↗</button></div></div></aside>
  <main className="network-main"><header className="network-header"><div><span className="eyebrow">YOUR NETWORK</span><h1>{active}</h1></div><div className="header-actions"><button type="button" className="header-profile-button" onClick={()=>setActive("Profile")} aria-label="Open your profile" title="Open your profile"><span className="avatar">{profile?.avatar_asset_id?<img className="avatar-image" src={API+"/v1/media/"+profile.avatar_asset_id} alt="Your profile"/>:initial}</span></button><button type="button" className="header-logout" onClick={onLogout}>Log out ↗</button></div></header>{notice&&<div className="app-notice">{notice}<button onClick={()=>setNotice("")}>×</button></div>}
  {active==="Home"&&<><section className="welcome-banner compact-welcome"><div><span className="eyebrow">YOUR SPACE, YOUR PERSPECTIVE</span><h2>Good to see you,<br/><em>{name.split(" ")[0]}.</em></h2><p>Share something worth discovering.</p></div><div className="banner-art"><div className="banner-ring ring-a"/><div className="banner-ring ring-b"/><span>V</span></div></section>
  <form className="composer" onSubmit={publish}><button type="button" className="avatar avatar-button" onClick={()=>setActive("Profile")} aria-label="Open your profile">{profile?.avatar_asset_id?<img className="avatar-image" src={API+"/v1/media/"+profile.avatar_asset_id} alt=""/>:initial}</button><div className="composer-main"><textarea value={draft} onChange={e=>setDraft(e.target.value)} placeholder="What’s on your mind? Share an idea or a moment…" maxLength={5000}/><div className="composer-bottom"><span>{draft.length}/5000</span><button className="primary-button mini-primary" disabled={busy||!draft.trim()}>Publish post ↗</button></div></div></form>
  <div className="feed-toolbar"><div><span className="eyebrow">THE COMMUNITY</span><h3>Your feed</h3></div><div className="feed-tabs"><button className={tab==="for-you"?"selected":""} onClick={()=>setTab("for-you")}>For you</button><button className={tab==="following"?"selected":""} onClick={()=>setTab("following")}>Following</button></div></div>
  {busy?<div className="feed-loading">Loading…</div>:posts.length===0?<div className="empty-feed"><div className="empty-icon">✳</div><h3>Your signal starts here.</h3><p>No posts yet. Publish the first post or discover creators to build your network.</p><button className="outline-button" onClick={()=>setActive("Explore")}>Discover creators ↗</button></div>:<div className="posts-list">{posts.map(p=><article className="post-card" key={p.id} data-vyro-post-id={p.id}><div className="post-head"><button type="button" className="avatar avatar-button" onClick={()=>void openCreatorProfile(p.username)} aria-label={"Open @"+p.username}>{p.avatar_asset_id?<img className="avatar-image" src={API+"/v1/media/"+p.avatar_asset_id} alt=""/>:p.display_name.slice(0,1).toUpperCase()}</button><button type="button" className="post-author post-author-button" onClick={()=>void openCreatorProfile(p.username)}><b>{p.display_name}</b><small>@{p.username} · {new Date(p.published_at).toLocaleString()}</small></button></div>{editingPostId===p.id?<form className="inline-post-editor" onSubmit={e=>{e.preventDefault();void savePost(p);}}><textarea value={postDraft} onChange={e=>setPostDraft(e.target.value)} maxLength={5000} rows={4}/><div><button type="button" className="outline-button" onClick={()=>setEditingPostId("")}>Cancel</button><button className="primary-button mini-primary" disabled={!postDraft.trim()}>Save edit</button></div></form>:<p className="post-body">{p.body}</p>}<div className="post-actions"><span className="post-metric">◉ {p.view_count||0} views</span><button className={p.liked?"action-on":""} onClick={()=>void like(p)}>♡ <span>{p.like_count} Likes</span></button><button onClick={()=>void openComments(p)}>◷ <span>{p.comment_count} Comments</span></button><button className={p.bookmarked?"action-on":""} onClick={()=>void bookmark(p)}>▤ <span>Save</span></button>{p.username===user.username&&<><button onClick={()=>{setEditingPostId(p.id);setPostDraft(p.body);}}>Edit</button><button className="danger-action" onClick={()=>void deletePost(p)}>Delete</button></>}</div></article>)}</div>}</>}
  {active==="Explore"&&<section className="section-page"><div className="page-intro"><span className="eyebrow">FIND YOUR PEOPLE</span><h2>Discover new voices.</h2><p>Search creators by username or display name. Discovery doesn't depend only on follower counts.</p></div><form className="search-form" onSubmit={search}><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search creators…" minLength={2}/><button className="primary-button mini-primary">Search ↗</button></form><div className="creator-results">{creators.map(c=><div className="creator-card" key={c.username}><button type="button" className="avatar large avatar-button" onClick={()=>void openCreatorProfile(c.username)}>{c.avatar_asset_id?<img className="avatar-image" src={API+"/v1/media/"+c.avatar_asset_id} alt=""/>:c.display_name.slice(0,1).toUpperCase()}</button><div className="creator-info"><button type="button" className="post-author-button" onClick={()=>void openCreatorProfile(c.username)}><b>{c.display_name}</b></button><small>@{c.username} · {c.followers} followers</small><p>{c.bio||"A new voice in VYRO."}</p></div><button className="outline-button" disabled={Boolean(c.following)} onClick={()=>void follow(c.username)}>{c.following?"Following":"Follow"}</button></div>)}</div></section>}
  {active==="Profile"&&<section className="section-page profile-page">
    {profileLoading?<div className="profile-loading"><div className="spinner"/><p>Loading your profile…</p></div>:profileError?<div className="profile-error" role="alert"><h2>We couldn't load your profile.</h2><p>{profileError}</p><button className="outline-button" type="button" onClick={()=>void loadProfile()}>Try again</button></div>:profile&&<>
      <section className="profile-hero">
        <div className="profile-cover"><div className="profile-cover-orbit orbit-one"/><div className="profile-cover-orbit orbit-two"/></div>
        <div className="profile-identity"><label className="profile-photo-control" title="Change profile picture"><span className="avatar profile-avatar">{profile.avatar_asset_id?<img src={API+"/v1/media/"+profile.avatar_asset_id} alt="Your profile"/>:(profile.display_name||profile.username||"V").slice(0,1).toUpperCase()}</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadAvatar} disabled={avatarUploading} aria-label="Upload profile picture"/><small>{avatarUploading?"Uploading…":"Change photo"}</small></label><div className="profile-identity-copy"><h2>{profile.display_name}</h2><p>@{profile.username}</p></div><button className="outline-button profile-edit-trigger" type="button" onClick={()=>setEditingProfile(v=>!v)}>{editingProfile?"Cancel":"Edit profile"}</button></div>
        <p className="profile-bio">{profile.bio||"You haven't added a bio yet. Tell the community a little about yourself."}</p>
        <div className="profile-stats"><div><b>{profile.posts}</b><span>Posts</span></div><div><b>{profile.followers}</b><span>Followers</span></div><div><b>{profile.following}</b><span>Following</span></div></div>
      </section>
      {editingProfile&&<form className="profile-edit-card" onSubmit={saveProfile}><div className="profile-section-heading"><div><span className="eyebrow">YOUR IDENTITY</span><h3>Edit your profile</h3></div></div><label>Display name<input value={profileName} onChange={e=>setProfileName(e.target.value)} maxLength={60} required/></label><label>Bio<textarea value={profileBio} onChange={e=>setProfileBio(e.target.value)} maxLength={280} rows={4} placeholder="A little about you…"/></label><div className="profile-form-footer"><span>{profileBio.length}/280</span><button className="primary-button mini-primary" disabled={profileSaving||!profileName.trim()}>{profileSaving?"Saving…":"Save changes ↗"}</button></div></form>}
<section className="creator-studio-entry"><div><span className="eyebrow">CREATOR TOOLS</span><h3>Understand your audience</h3><p>Track reach, impressions and engagement across your posts.</p></div><button type="button" className="primary-button mini-primary" onClick={()=>{void loadAnalytics();setActive("Creator Studio");}}>Open Creator Studio ↗</button></section>      <section className="profile-content-section"><div className="profile-section-heading"><div><span className="eyebrow">YOUR ACTIVITY</span><h3>Your posts</h3></div><span className="profile-count">{profile.posts} total</span></div>{profilePosts.length?<div className="posts-list profile-post-list">{profilePosts.map(p=><article className="post-card" key={p.id}><div className="post-head"><div className="avatar">{profile.avatar_asset_id?<img className="avatar-image" src={API+"/v1/media/"+profile.avatar_asset_id} alt=""/>:(profile.display_name||"V").slice(0,1).toUpperCase()}</div><div className="post-author"><b>{profile.display_name}</b><small>@{profile.username} · {new Date(p.published_at).toLocaleString()}</small></div></div>{editingPostId===p.id?<form className="inline-post-editor" onSubmit={e=>{e.preventDefault();void savePost(p);}}><textarea value={postDraft} onChange={e=>setPostDraft(e.target.value)} maxLength={5000} rows={4}/><div><button type="button" className="outline-button" onClick={()=>setEditingPostId("")}>Cancel</button><button className="primary-button mini-primary" disabled={!postDraft.trim()}>Save edit</button></div></form>:<p className="post-body">{p.body}</p>}<div className="post-actions"><span className="post-metric">◉ {p.view_count||0} views</span><span>♡ {p.like_count} Likes</span><button onClick={()=>void openComments(p)}>◷ {p.comment_count} Comments</button><button onClick={()=>{setEditingPostId(p.id);setPostDraft(p.body);}}>Edit</button><button className="danger-action" onClick={()=>void deletePost(p)}>Delete</button></div></article>)}</div>:<div className="profile-posts-empty"><div className="empty-icon">✳</div><h3>Your story starts here.</h3><p>Your published posts will appear here. Share an idea from Home to get started.</p><button type="button" className="outline-button" onClick={()=>setActive("Home")}>Create a post ↗</button></div>}</section>
    </>}
  </section>}
  {active==="Public Profile"&&<section className="section-page profile-page">
    {publicLoading?<div className="profile-loading"><div className="spinner"/><p>Loading creator profile…</p></div>:publicError?<div className="profile-error"><h2>Profile unavailable</h2><p>{publicError}</p><button className="outline-button" onClick={()=>setActive("Explore")}>Back to Explore</button></div>:publicProfile&&<><section className="profile-hero"><div className="profile-cover"><div className="profile-cover-orbit orbit-one"/><div className="profile-cover-orbit orbit-two"/></div><div className="profile-identity"><span className="avatar profile-avatar">{publicProfile.avatar_asset_id?<img src={API+"/v1/media/"+publicProfile.avatar_asset_id} alt=""/>:(publicProfile.display_name||"V").slice(0,1).toUpperCase()}</span><div className="profile-identity-copy"><h2>{publicProfile.display_name}</h2><p>@{publicProfile.username}</p></div><button type="button" className="primary-button mini-primary" onClick={()=>void toggleFollow(publicProfile.username,Boolean(publicProfile.is_following))}>{publicProfile.is_following?"Following · Unfollow":"Follow +"}</button></div><p className="profile-bio">{publicProfile.bio||"A creator on VYRO."}</p><div className="profile-stats"><div><b>{publicProfile.posts}</b><span>Posts</span></div><div><b>{publicProfile.followers}</b><span>Followers</span></div><div><b>{publicProfile.following}</b><span>Following</span></div></div></section><section className="profile-content-section"><div className="profile-section-heading"><div><span className="eyebrow">PUBLIC ACTIVITY</span><h3>Posts</h3></div></div>{publicPosts.length?<div className="posts-list">{publicPosts.map(p=><article className="post-card" key={p.id}><div className="post-head"><span className="avatar">{publicProfile.avatar_asset_id?<img className="avatar-image" src={API+"/v1/media/"+publicProfile.avatar_asset_id} alt=""/>:(publicProfile.display_name||"V").slice(0,1).toUpperCase()}</span><div className="post-author"><b>{publicProfile.display_name}</b><small>@{publicProfile.username} · {new Date(p.published_at).toLocaleString()}</small></div></div><p className="post-body">{p.body}</p><div className="post-actions"><span className="post-metric">◉ {p.view_count||0} views</span><span>♡ {p.like_count} Likes</span><button type="button" onClick={()=>void openComments(p)}>◷ {p.comment_count} Comments</button></div></article>)}</div>:<div className="profile-posts-empty"><h3>No public posts yet</h3></div>}</section></>}
  </section>}
  {active==="Creator Studio"&&<section className="section-page creator-dashboard"><div className="dashboard-heading"><div><span className="eyebrow">VYRO CREATOR STUDIO</span><h2>Performance overview</h2><p>Your content reach and community engagement.</p></div><button className="outline-button" onClick={()=>setActive("Profile")}>← Profile</button></div><div className="dashboard-kpis"><div><span>Impressions · 7 days</span><b>{analytics?.impressions??0}</b><small>Times your posts appeared in feeds</small></div><div><span>Unique viewers</span><b>{analytics?.views??0}</b><small>Signed-in viewers, deduplicated by post</small></div><div><span>Total likes</span><b>{analytics?.likes??0}</b><small>Reactions on your published posts</small></div><div><span>Comments</span><b>{analytics?.comments??0}</b><small>Visible comments on your posts</small></div><div><span>Followers</span><b>{analytics?.followers??0}</b><small>Your current audience size</small></div><div><span>Engagement rate</span><b>{(analytics?.engagementRate??0).toFixed(1)}%</b><small>(Likes + comments) ÷ impressions</small></div></div><section className="dashboard-table"><div className="profile-section-heading"><div><span className="eyebrow">CONTENT PERFORMANCE</span><h3>Post-by-post results</h3></div><button className="outline-button" onClick={()=>void loadAnalytics()}>Refresh ↻</button></div>{analyticsPosts.length?<div className="dashboard-post-list">{analyticsPosts.map((p,i)=><article key={String(p.id||i)}><div><b>{String(p.body||"").slice(0,90)||"Post"}</b><small>{String(p.published_at||"")}</small></div><span><b>{Number(p.impressions||0)}</b><small>Impressions</small></span><span><b>{Number(p.views||0)}</b><small>Views</small></span><span><b>{Number(p.likes||0)}</b><small>Likes</small></span><span><b>{Number(p.comments||0)}</b><small>Comments</small></span></article>)}</div>:<div className="profile-posts-empty"><h3>No performance data yet</h3><p>As your posts are shown to people, their reach and engagement will appear here.</p></div>}</section><p className="dashboard-footnote">Impressions count feed placements recorded by VYRO. Unique views count signed-in accounts per post, not anonymous visitors. Numbers may take a refresh to update.</p></section>}
  {active==="Notifications"&&<section className="section-page"><div className="page-intro"><span className="eyebrow">YOUR ACTIVITY</span><h2>Notifications</h2><p>Likes, comments and new followers.</p></div>{notifications.length?notifications.map(n=><button className="notification-card" key={n.id} onClick={()=>void openNotification(n)}><span className="notification-icon">{n.type==="like"?"♡":n.type==="comment"?"◷":"＋"}</span><span><b>{n.display_name}</b> {n.type==="like"?"liked your post":n.type==="comment"?"commented on your post":"started following you"}<small>{new Date(n.created_at).toLocaleString()}</small></span><span className="notification-arrow">↗</span></button>):<div className="empty-feed"><h3>You're all caught up.</h3><p>New likes, comments and follows will appear here.</p></div>}</section>}
  {active==="Bookmarks"&&<SimpleDataList endpoint="/v1/bookmarks" title="No bookmarks yet."/>}
  {active==="Messages"&&<section className="section-page"><div className="page-intro"><span className="eyebrow">PRIVATE CONNECTIONS</span><h2>Messages are coming.</h2><p>Private conversations will be built with safety and abuse controls. Messaging is not enabled yet.</p></div></section>}
  {commentTarget&&<div className="comment-overlay" onClick={e=>{if(e.target===e.currentTarget)setCommentTarget(null);}}><section className="comment-dialog conversation-sheet" role="dialog" aria-modal="true" aria-label="Post comments"><header className="conversation-header"><div><h2>Comments <span>{comments.length}</span></h2><p>Join the conversation</p></div><button type="button" className="comment-close" onClick={()=>setCommentTarget(null)} aria-label="Close comments">×</button></header><div className="comment-post-preview"><span>POST</span><p>{commentTarget.body}</p></div><div className="comment-list">{commentsLoading?<p className="comment-muted">Loading comments…</p>:comments.length?comments.filter(x=>!x.parent_id).map(x=><article className="comment-thread" key={x.id}><div className="comment-item"><div className="avatar">{(x.display_name||"V").slice(0,1).toUpperCase()}</div><div className="comment-content"><div className="comment-byline"><b>{x.display_name}</b><small>@{x.username} · {new Date(x.created_at).toLocaleDateString()}</small></div><p>{x.body}</p><button type="button" className="comment-reply" onClick={()=>{setReplyingTo(x);setCommentDraft("");}}>Reply</button></div></div>{comments.filter(r=>r.parent_id===x.id).map(r=><div className="comment-item comment-reply-item" key={r.id}><div className="avatar">{(r.display_name||"V").slice(0,1).toUpperCase()}</div><div className="comment-content"><div className="comment-byline"><b>{r.display_name}</b><small>@{r.username} · {new Date(r.created_at).toLocaleDateString()}</small></div><p>{r.body}</p><button type="button" className="comment-reply" onClick={()=>{setReplyingTo(x);setCommentDraft("");}}>Reply</button></div></div>)}</article>):<div className="conversation-empty"><h3>Be the first to comment</h3><p>Share a thought or start a conversation.</p></div>}</div><form className="comment-compose conversation-compose" onSubmit={addComment}>{replyingTo&&<div className="replying-context">Replying to <b>{replyingTo.display_name}</b><button type="button" onClick={()=>setReplyingTo(null)}>Cancel</button></div>}<div className="compose-row"><div className="avatar">{initial}</div><textarea value={commentDraft} onChange={e=>setCommentDraft(e.target.value)} maxLength={1200} placeholder={replyingTo?"Write a reply…":"Add a comment…"} rows={2}/><button className="conversation-send" disabled={commentSending||!commentDraft.trim()} aria-label={replyingTo?"Send reply":"Send comment"}>{commentSending?"…":"↑"}</button></div></form></section></div>}<footer className="network-footer">VYRO <span>•</span> ORGANIC BY DESIGN <span>•</span> BUILDING WITH CARE</footer></main><nav className="mobile-nav">{navItems.map(n=><button key={n.label} className={active===n.label?"active":""} onClick={()=>setActive(n.label)}><span>{n.icon}</span>{n.label}</button>)}</nav></div>;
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
