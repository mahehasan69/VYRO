import { FormEvent, useEffect, useState } from "react";

const API = import.meta.env.VITE_VYRO_API_URL || "https://vyro-api.mahehasan69.workers.dev";
type Mode = "login" | "register" | "verify" | "forgot" | "reset";
type User = { id?: string; email: string; username?: string; display_name?: string };
type Notice = { kind: "error" | "success"; text: string } | null;

async function request(path: string, body?: unknown, token?: string) {
  const response = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: "Bearer " + token } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || data?.message || "Request failed (" + response.status + ")");
  return data;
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
        {(mode === "verify" || mode === "reset") && <label>Six-digit code<input className="code-input" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value.replace(/\\D/g,"").slice(0,6))} placeholder="000000" pattern="[0-9]{6}" minLength={6} maxLength={6} required/></label>}
        {notice && <div className={"notice " + notice.kind} role="status">{notice.text}</div>}
        <button className="primary-button" type="submit" disabled={busy}>{busy ? <span className="spinner"/> : null}{busy ? "Please wait…" : mode === "register" ? "Create account" : mode === "verify" ? "Verify email" : mode === "forgot" ? "Send reset code" : mode === "reset" ? "Update password" : "Sign in"} <span>↗</span></button>
      </form>
      {mode === "verify" && <button className="text-button resend" onClick={async()=>{setBusy(true);setNotice(null);try{await request("/v1/auth/resend-verification",{email});setNotice({kind:"success",text:"If your account needs verification, a new code has been sent."});}catch(e){setNotice({kind:"error",text:e instanceof Error?e.message:"Could not resend code."});}finally{setBusy(false);}}} disabled={busy}>Resend verification code</button>}
      {mode === "login" && <div className="auth-links"><button className="text-button" onClick={()=>switchMode("forgot")}>Forgot password?</button><span>New to VYRO? <button className="inline-link" onClick={()=>switchMode("register")}>Create account</button></span></div>}
      {mode === "register" && <div className="auth-links centered">Already have an account? <button className="inline-link" onClick={()=>switchMode("login")}>Sign in</button></div>}
      {(mode === "verify" || mode === "forgot" || mode === "reset") && <div className="auth-links centered"><button className="inline-link" onClick={()=>switchMode("login")}>← Back to sign in</button></div>}
      <div className="auth-legal">By continuing, you agree to use VYRO responsibly and respect the people in your network.</div>
    </div><div className="panel-bottom"><span>© 2026 VYRO</span><span>MADE FOR CONNECTION</span></div></section>
  </main>;
}

const navItems = [{icon:"⌂",label:"Home"},{icon:"⌕",label:"Explore"},{icon:"♡",label:"Notifications"},{icon:"✉",label:"Messages"},{icon:"▤",label:"Bookmarks"}];
function NetworkShell({user,onLogout}:{user:User;onLogout:()=>void}) {
  const [active,setActive]=useState("Home"); const name=user.display_name||user.username||user.email.split("@")[0]; const initial=name.slice(0,1).toUpperCase();
  return <div className="network-app"><aside className="sidebar"><Brand/><div className="sidebar-label">YOUR SPACE</div><nav>{navItems.map(item=><button key={item.label} className={"nav-item "+(active===item.label?"active":"")} onClick={()=>setActive(item.label)}><span>{item.icon}</span>{item.label}</button>)}</nav><div className="sidebar-bottom"><div className="mini-user"><div className="avatar">{initial}</div><div><b>{name}</b><small>@{user.username||"creator"}</small></div><button onClick={onLogout} title="Sign out">↗</button></div></div></aside>
    <main className="network-main"><header className="network-header"><div><span className="eyebrow">YOUR NETWORK</span><h1>{active}</h1></div><div className="header-actions"><span className="live-pill"><i/> ALL SYSTEMS READY</span><div className="avatar">{initial}</div></div></header>
      <section className="welcome-banner"><div><span className="eyebrow">YOU'RE IN</span><h2>Welcome to your<br/><em>next chapter, {name.split(" ")[0]}.</em></h2><p>Your account is active. Your network starts here.</p></div><div className="banner-art"><div className="banner-ring ring-a"/><div className="banner-ring ring-b"/><span>V</span></div></section>
      <div className="network-grid"><section className="feed-column"><div className="section-heading"><div><span className="eyebrow">THE LATEST</span><h3>Your feed is warming up</h3></div><span className="soft-tag">EARLY ACCESS</span></div><div className="empty-feed"><div className="empty-icon">✳</div><h3>Your signal starts here.</h3><p>Follow creators and choose your interests to shape a feed that feels like yours. Publishing and discovery services are the next build milestone.</p><button className="outline-button" onClick={()=>setActive("Explore")}>Explore the network <span>↗</span></button></div></section>
      <aside className="right-rail"><div className="rail-card"><span className="eyebrow">YOUR PROFILE</span><div className="profile-row"><div className="avatar large">{initial}</div><div><b>{name}</b><small>@{user.username||"creator"}</small></div></div><div className="profile-status"><i/> Email verified</div><div className="rail-divider"/><p>Your profile is ready. Add a bio and profile photo when profile editing ships.</p></div><div className="rail-card principles"><span className="eyebrow">WHAT MAKES VYRO</span><div><b>Reach without paywalls</b><p>Discovery is earned, never bought.</p></div><div><b>Room for new voices</b><p>Small creators deserve a fair chance.</p></div><div><b>Safety with context</b><p>People and stories deserve nuance.</p></div></div></aside></div>
      <footer className="network-footer">VYRO <span>•</span> ORGANIC BY DESIGN <span>•</span> BUILDING WITH CARE</footer>
    </main><nav className="mobile-nav">{navItems.slice(0,4).map(item=><button key={item.label} className={active===item.label?"active":""} onClick={()=>setActive(item.label)}><span>{item.icon}</span>{item.label}</button>)}</nav></div>;
}

export default function App() {
  const [session,setSession]=useState(sessionStorage.getItem("vyro_session")); const [user,setUser]=useState<User|null>(null); const [checking,setChecking]=useState(Boolean(session));
  const logout=async()=>{const token=sessionStorage.getItem("vyro_session");try{if(token)await request("/v1/auth/logout",{},token);}catch{}sessionStorage.removeItem("vyro_session");setSession(null);setUser(null);};
  useEffect(()=>{const sync=()=>setSession(sessionStorage.getItem("vyro_session"));window.addEventListener("vyro-auth",sync);return()=>window.removeEventListener("vyro-auth",sync);},[]);
  useEffect(()=>{if(!session){setChecking(false);setUser(null);return;}let alive=true;setChecking(true);request("/v1/auth/me",undefined,session).then(data=>{if(alive)setUser(data.user as User);}).catch(()=>{if(alive){sessionStorage.removeItem("vyro_session");setSession(null);setUser(null);}}).finally(()=>{if(alive)setChecking(false);});return()=>{alive=false;};},[session]);
  if(checking)return <div className="loading-screen"><Brand/><div className="spinner large-spinner"/></div>;
  return user?<NetworkShell user={user} onLogout={logout}/>:<AuthScreen/>;
}
