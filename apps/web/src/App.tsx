import "./storage-manager.css";
import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
// Call audio cues are unlocked by the first user gesture before outgoing/incoming tones play.
import { CallingPanel, IncomingCallBanner, fetchIncomingCalls, unlockCallAudio } from "./Calling";
import type { CallConfig, CallRecord } from "./Calling";

const API = import.meta.env.VITE_TiazenTalk_API_URL || import.meta.env.VITE_VYRO_API_URL || "";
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
      credentials: "include",
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: "Bearer " + token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Network request failed";
    reportDiagnostic({ time: new Date().toISOString(), method, path, status: "NETWORK / CORS ERROR", durationMs: Math.round(performance.now() - started), bodyFields, error: message, errorCode: "FETCH_FAILED", cfRay: "" });
    throw new Error("Could not reach TiazenTalk API. Open Diagnostics below and copy the report.");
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
  const [history, setHistory] = useState<Diagnostic[]>([]);
  const [check, setCheck] = useState("Not run");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const receive = (event: Event) => setHistory((items) => [((event as CustomEvent<Diagnostic>).detail), ...items].slice(0, 12));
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
    "TiazenTalk diagnostic report (no passwords, OTPs, tokens or form values)",
    "Page URL: " + window.location.href,
    "Page origin: " + window.location.origin,
    "API base: " + API,
    "Build mode: " + import.meta.env.MODE,
    "Build ID: " + (import.meta.env.VITE_TiazenTalk_BUILD_ID || "not set"),
    "Browser: " + navigator.userAgent,
    "Connection check: " + check,
    "Recent requests (newest first): " + (history.length ? JSON.stringify(history, null, 2) : "No API request recorded"),
  ].join("\n");
  return <details open className="diagnostics-panel">
    <summary><span>Connection diagnostics</span><small>Inspect API requests and copy a safe diagnostic report</small></summary>
    <div className="diagnostics-content">
      <div className="diagnostics-actions">
        <button type="button" className="outline-button" onClick={()=>void runChecks()} disabled={busy}>{busy ? "Checking…" : "Run connection checks"}</button>
        <button type="button" className="text-button" onClick={()=>void navigator.clipboard.writeText(report)}>Copy diagnostic report</button>
      </div>
      <div className="diagnostic-status"><span>Check result</span><b>{check}</b></div>
      <div className="diagnostic-status"><span>Page origin</span><b>{window.location.origin}</b></div>
      <div className="diagnostic-status"><span>API endpoint</span><b>{API}</b></div>
      {history.length ? <div className="diagnostic-last">
        <div className="diagnostic-status"><span>Recent API requests</span><b>{history.length} captured · newest first</b></div>
        {history.map((item,index)=><article key={item.time+item.path+index} className="diagnostic-request">
          <div className="diagnostic-status"><span>{index===0?"Latest request":"Previous request"}</span><b>{item.method} {item.path} · HTTP {item.status}</b></div>
          <div className="diagnostic-status"><span>Duration</span><b>{item.durationMs} ms</b></div>
          {item.bodyFields.length>0&&<div className="diagnostic-status"><span>Submitted field names only</span><b>{item.bodyFields.join(", ")}</b></div>}
          {item.errorCode&&<div className="diagnostic-status"><span>API error code</span><b>{item.errorCode}</b></div>}
          {item.error&&<p className="diagnostic-error">{item.error}</p>}
          {item.cfRay&&<div className="diagnostic-status"><span>Cloudflare Ray ID</span><b>{item.cfRay}</b></div>}
          <small>Captured: {item.time}</small>
        </article>)}
      </div> : <p className="diagnostic-hint">No request recorded yet. Run the checks or test a storage connection to capture the exact result.</p>}
      <p className="diagnostic-hint">This report deliberately excludes passwords, verification codes, session tokens and the actual values entered in the form.</p>
    </div>
  </details>;
}

async function createVideoThumbnail(file:File):Promise<File|null>{
  const video=document.createElement("video"),url=URL.createObjectURL(file);
  video.preload="metadata";video.muted=true;video.playsInline=true;
  return new Promise(resolve=>{
    let finished=false;
    const timeout=window.setTimeout(()=>finish(null),8000);
    const finish=(result:File|null)=>{if(finished)return;finished=true;window.clearTimeout(timeout);video.removeAttribute("src");video.load();URL.revokeObjectURL(url);resolve(result);};
    const capture=()=>{try{
      const scale=Math.min(1,480/Math.max(video.videoWidth,video.videoHeight)),canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
      const context=canvas.getContext("2d");if(!context){finish(null);return;}
      context.drawImage(video,0,0,canvas.width,canvas.height);
      canvas.toBlob(blob=>finish(blob?new File([blob],"video-thumbnail.jpg",{type:"image/jpeg"}):null),"image/jpeg",0.7);
    }catch{finish(null);}};
    video.onerror=()=>finish(null);
    video.onloadeddata=()=>{if(Number.isFinite(video.duration)&&video.duration>0){try{video.currentTime=Math.min(1,video.duration/4);}catch{capture();}}else capture();};
    video.onseeked=capture;
    video.src=url;
  });
}
async function uploadMediaFile(file:File,token:string|undefined,onProgress:(fraction:number)=>void):Promise<{media:{id:string}}>{
  const form=new FormData();form.append("file",file);
  if(file.type==="video/mp4"){const thumbnail=await createVideoThumbnail(file);if(thumbnail)form.append("thumbnail",thumbnail);}
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest();xhr.open("POST",API+"/v1/media/upload");
    xhr.withCredentials=true;
    if(token)xhr.setRequestHeader("Authorization","Bearer "+token);
    xhr.upload.onprogress=event=>{if(event.lengthComputable)onProgress(event.loaded/event.total);};
    xhr.onload=()=>{
      let data:{media?:{id?:string};error?:{message?:string}}={};try{data=JSON.parse(xhr.responseText);}catch{}
      if(xhr.status<200||xhr.status>=300){reject(new Error(data.error?.message||"Media upload failed."));return;}
      if(!data.media?.id){reject(new Error("The server returned an invalid media response."));return;}
      onProgress(1);resolve(data as {media:{id:string}});
    };
    xhr.onerror=()=>reject(new Error("Network error during upload. Your selected files are still available to retry."));
    xhr.ontimeout=()=>reject(new Error("Upload timed out. Your selected files are still available to retry."));
    xhr.timeout=120000;xhr.send(form);
  });
}
function ProtectedVideo({assetId,token,className,onPlay,autoPlay=false,muted=true}:{assetId:string;token?:string;className?:string;onPlay?:()=>void;autoPlay?:boolean;muted?:boolean}) {
  const [src,setSrc]=useState(""),[poster,setPoster]=useState(""),[error,setError]=useState(""),[playing,setPlaying]=useState(false);
  const videoRef=useRef<HTMLVideoElement|null>(null);
  useEffect(()=>{
    let active=true,posterUrl="";
    const controller=new AbortController();setSrc("");setPoster("");setError("");
    if(!assetId){setError("Video unavailable.");return()=>controller.abort();}
    fetch(API+"/v1/media/"+encodeURIComponent(assetId)+"/stream-url",{credentials:"include",headers:token?{Authorization:"Bearer "+token}:{},signal:controller.signal})
      .then(async response=>{if(!response.ok)throw new Error(response.status===403?"Your video access expired. Refresh and try again.":response.status===404?"This video is no longer available.":"Could not load this video.");const data=await response.json() as {url:string};if(!data.url||!data.url.startsWith("/v1/media/"))throw new Error("The video stream URL is invalid.");if(active)setSrc(API+data.url);})
      .catch(error=>{if(active&&!controller.signal.aborted)setError(error instanceof Error?error.message:"Video could not be loaded.");});
    fetch(API+"/v1/media/"+encodeURIComponent(assetId)+"/thumbnail",{credentials:"include",headers:token?{Authorization:"Bearer "+token}:{},signal:controller.signal})
      .then(response=>{if(!response.ok)throw new Error("Thumbnail unavailable");return response.blob();})
      .then(blob=>{if(!active)return;posterUrl=URL.createObjectURL(blob);setPoster(posterUrl);})
      .catch(()=>{});
    return()=>{active=false;controller.abort();if(posterUrl)URL.revokeObjectURL(posterUrl);};
  },[assetId,token]);
  useEffect(()=>{const video=videoRef.current;if(!video)return;if(autoPlay){video.muted=muted;void video.play().catch(()=>{if(!muted){video.muted=true;void video.play().catch(()=>{});}});}else{video.pause();}},[autoPlay,src,muted]);
  if(error)return <div className="video-load-error" role="status"><span>▶</span><b>Video unavailable</b><small>{error}</small></div>;
  if(!src)return <div className="video-loading-state" role="status">{poster?<img src={poster} alt="Video preview"/>:null}<span className="spinner"/><small>Loading video…</small></div>;
  return <div className="vyro-protected-player" style={{position:"relative",width:"100%",height:className==="short-video-player"?"100%":"auto",minHeight:className==="short-video-player"?0:undefined,overflow:"hidden"}}>
    <video ref={videoRef} className={className} src={src} poster={poster||undefined} controls={false} controlsList="nodownload" disablePictureInPicture disableRemotePlayback onContextMenu={e=>e.preventDefault()} onClick={event=>{event.stopPropagation();const video=videoRef.current;if(!video)return;if(video.paused)void video.play();else video.pause();}} playsInline muted={muted} loop preload="metadata" onPlay={()=>{setPlaying(true);onPlay?.();}} onPause={()=>setPlaying(false)} onError={()=>setError("Playback failed. The video format or stream may be unavailable.")}/>
    {!playing&&<button type="button" aria-label="Play video" onClick={event=>{event.stopPropagation();const video=videoRef.current;if(video)void video.play();}} style={{position:"absolute",left:"50%",top:"50%",transform:"translate(-50%,-50%)",width:58,height:58,borderRadius:"50%",border:"1px solid rgba(255,255,255,.7)",background:"rgba(0,0,0,.62)",color:"#fff",fontSize:25,display:"grid",placeItems:"center",zIndex:2}}>▶</button>}
  </div>;
}
function ProtectedMedia({media,token,alt}:{media:PostMedia;token?:string;alt:string}) {
  return media.type==="video"
    ? <ProtectedVideo assetId={media.id} token={token} className="post-media-image"/>
    : <ProtectedImage assetId={media.id} token={token} alt={alt} className="post-media-image"/>;
}
function PostImageButton({media,token,alt,onOpen}:{media:PostMedia;token?:string;alt:string;onOpen:()=>void}) {
  return media.type==="video"
    ? <ProtectedMedia media={media} token={token} alt={alt}/>
    : <button type="button" className="post-image-open" onClick={onOpen} aria-label="Open image full screen"><ProtectedImage assetId={media.id} token={token} alt={alt} className="post-media-image"/><span>⤢</span></button>;
}
function ImageLightbox({items,index,token,onClose,onIndex}:{items:PostMedia[];index:number;token?:string;onClose:()=>void;onIndex:(next:number)=>void}) {
  const [zoom,setZoom]=useState(1);
  const touchStart=useRef<number|null>(null);
  useEffect(()=>{setZoom(1);},[index]);
  useEffect(()=>{
    const previous=document.body.style.overflow;
    document.body.style.overflow="hidden";
    const key=(event:KeyboardEvent)=>{if(event.key==="Escape")onClose();if(event.key==="ArrowRight"&&index<items.length-1)onIndex(index+1);if(event.key==="ArrowLeft"&&index>0)onIndex(index-1);};
    window.addEventListener("keydown",key);
    return()=>{document.body.style.overflow=previous;window.removeEventListener("keydown",key);};
  },[index,items.length,onClose,onIndex]);
  const current=items[index];
  if(!current)return null;
  return <div className="image-lightbox" role="dialog" aria-modal="true" aria-label="Image viewer" onClick={onClose}>
    <header className="image-lightbox-header" onClick={e=>e.stopPropagation()}><span>{index+1} / {items.length}</span><div><button type="button" onClick={()=>setZoom(z=>Math.max(1,z-.25))} aria-label="Zoom out" disabled={zoom<=1}>−</button><button type="button" onClick={()=>setZoom(z=>Math.min(3,z+.25))} aria-label="Zoom in" disabled={zoom>=3}>＋</button><button type="button" onClick={()=>setZoom(1)} aria-label="Reset zoom">Reset</button><button type="button" className="image-lightbox-close" onClick={onClose} aria-label="Close image">×</button></div></header>
    {items.length>1&&index>0&&<button type="button" className="image-lightbox-arrow image-lightbox-prev" onClick={e=>{e.stopPropagation();onIndex(index-1);}} aria-label="Previous image">‹</button>}
    <div className="image-lightbox-stage" onClick={e=>e.stopPropagation()} onTouchStart={e=>{touchStart.current=e.touches[0]?.clientX??null;}} onTouchEnd={e=>{if(touchStart.current===null||zoom>1)return;const delta=e.changedTouches[0].clientX-touchStart.current;if(Math.abs(delta)>55){if(delta<0&&index<items.length-1)onIndex(index+1);if(delta>0&&index>0)onIndex(index-1);}touchStart.current=null;}}>
      <ProtectedImage assetId={current.id} token={token} alt="Full-size post image" className="image-lightbox-image" />
      <style>{".image-lightbox-image{transform:scale("+zoom+");}"}</style>
    </div>
    {items.length>1&&index<items.length-1&&<button type="button" className="image-lightbox-arrow image-lightbox-next" onClick={e=>{e.stopPropagation();onIndex(index+1);}} aria-label="Next image">›</button>}
  </div>;
}
function LocalMediaPreview({file,onRemove}:{file:File;onRemove:()=>void}) {
  const [src,setSrc]=useState("");
  useEffect(()=>{const url=URL.createObjectURL(file);setSrc(url);return()=>URL.revokeObjectURL(url);},[file]);
  return <div>{file.type==="video/mp4"?<video src={src} controls controlsList="nodownload" disablePictureInPicture disableRemotePlayback onContextMenu={e=>e.preventDefault()} muted playsInline preload="metadata"/>:<img src={src} alt={file.name}/>}<button type="button" onClick={onRemove} aria-label="Remove attachment">×</button></div>;
}

function ProtectedImage({assetId,token,alt,className}:{assetId:string;token?:string;alt:string;className?:string}) {
  const [src,setSrc]=useState("");
  useEffect(()=>{
    let active=true;
    let objectUrl="";
    const controller=new AbortController();
    setSrc("");
    if(!assetId) return ()=>controller.abort();
    fetch(API+"/v1/media/"+encodeURIComponent(assetId),{credentials:"include",headers:token?{Authorization:"Bearer "+token}:{},signal:controller.signal})
      .then(response=>{if(!response.ok)throw new Error("Media unavailable");return response.blob();})
      .then(blob=>{if(!active)return;objectUrl=URL.createObjectURL(blob);setSrc(objectUrl);})
      .catch(()=>{if(active)setSrc("");});
    return ()=>{active=false;controller.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[assetId,token]);
  return src?<img className={className} src={src} alt={alt}/>:<span className={className||""} aria-hidden="true"/>;
}

function Brand() { return <img className="brand-logo" src="/tiazentalk-logo-v2.svg" alt="TiazenTalk" loading="eager" decoding="async" fetchPriority="high" />; }

function AuthScreen({initialMode="login"}:{initialMode?:Mode}) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [usernameStatus, setUsernameStatus] = useState<"idle"|"checking"|"available"|"taken"|"invalid"|"error">("idle");
  const [displayName, setDisplayName] = useState("");
  const [code, setCode] = useState("");
  const [resetCodeVerified, setResetCodeVerified] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if(mode!=="register"){setUsernameStatus("idle");return;}
    if(!/^[A-Za-z0-9_]{3,24}$/.test(username)){setUsernameStatus(username.length?"invalid":"idle");return;}
    setUsernameStatus("checking");
    const timer=window.setTimeout(()=>{void request("/v1/auth/username-availability?username="+encodeURIComponent(username))
      .then(data=>setUsernameStatus(data.available?"available":"taken"))
      .catch(()=>setUsernameStatus("error"));},350);
    return()=>window.clearTimeout(timer);
  },[mode,username]);
  const switchMode = (next: Mode) => { setNotice(null); setResetCodeVerified(false); setCode(""); setPassword(""); setMode(next); };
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
        await request("/v1/auth/login", { email, password });
        window.dispatchEvent(new CustomEvent("vyro-auth",{detail:"login"}));
        try { localStorage.setItem("vyro_auth_sync","login:"+Date.now()); } catch {}
      } else if (mode === "forgot") {
        await request("/v1/auth/forgot-password", { email }); setMode("reset");
        setNotice({ kind: "success", text: "If your account is eligible, a reset code has been sent." });
      } else if (!resetCodeVerified) {
        await request("/v1/auth/verify-reset-code", { email, code });
        setResetCodeVerified(true); setNotice({ kind: "success", text: "Email code verified. You can now choose a new password." });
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
  const title = mode === "register" ? "Create your account" : mode === "verify" ? "Verify your email" : mode === "forgot" ? "Reset your password" : mode === "reset" ? (resetCodeVerified ? "Choose a new password" : "Verify your reset code") : "Welcome back";
  const subtitle = mode === "register" ? "Join TiazenTalk and start sharing what matters." : mode === "verify" ? "Enter the six-digit code we sent to your inbox." : mode === "forgot" ? "We'll send a reset code if your account is eligible." : mode === "reset" ? "Enter your email code and choose a new password." : "Sign in to see what's happening in your community.";
  return <main className="auth-layout tiazen-auth">
    <section className="auth-visual">
      <div className="tiazen-brand-lockup"><Brand/><span className="tiazen-kicker">A PLACE TO CONNECT</span></div>
      <div className="tiazen-hero-copy">
        <span className="tiazen-overline"><i/> YOUR PEOPLE. YOUR PERSPECTIVE.</span>
        <h1>Good things<br/>happen when<br/><em>we connect.</em></h1>
        <p>Share your moments, discover new perspectives, and find the people who make your world bigger.</p>
        <div className="tiazen-proof"><span><b>01</b> Discover beyond your circle</span><span><b>02</b> Give every voice room</span><span><b>03</b> Keep the conversation moving</span></div>
      </div>
      <div className="tiazen-visual-footer"><span>TIAZENTALK</span><span>CONNECT · SHARE · DISCOVER</span></div>
      <div className="tiazen-orb tiazen-orb-one"/><div className="tiazen-orb tiazen-orb-two"/>
    </section>
    <section className="auth-panel tiazen-auth-panel">
      <div className="mobile-brand"><Brand/></div>
      <div className="auth-card tiazen-auth-card">
        <div className="auth-heading"><div className="tiazen-welcome">WELCOME TO TIAZENTALK</div><h2>{title}</h2><p>{subtitle}</p></div>
        <form onSubmit={submit}>
          {mode === "register" && <><label>Display name<input value={displayName} onChange={e=>setDisplayName(e.target.value)} placeholder="How people will know you" maxLength={60} required/></label><label>Choose your username<div className="username-field"><input aria-label="Username" value={"@"+username} onChange={e=>setUsername(e.target.value.replace(/^@/,"").replace(/[^A-Za-z0-9_]/g,"").slice(0,24))} placeholder="@yourname" minLength={4} maxLength={25} autoCapitalize="none" autoCorrect="off" spellCheck={false} required/></div><small className={"username-feedback "+usernameStatus}>{usernameStatus==="checking"?"Checking username…":usernameStatus==="available"?"@"+username+" is available":usernameStatus==="taken"?"That username is already taken":usernameStatus==="invalid"?"Use 3–24 letters, numbers or underscores":usernameStatus==="error"?"Could not check right now. Try again.":"Your unique TiazenTalk address"}</small></label></>}
          <label>Email address<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required/></label>
          {(mode === "login" || mode === "register" || (mode === "reset" && resetCodeVerified)) && <label>{mode === "reset" ? "New password" : "Password"}<input type="password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="At least 12 characters" minLength={12} maxLength={128} autoComplete={mode === "login" ? "current-password" : "new-password"} required/></label>}
          {(mode === "verify" || (mode === "reset" && !resetCodeVerified)) && <label>Six-digit code<input className="code-input" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,"").slice(0,6))} placeholder="000000" pattern="[0-9]{6}" minLength={6} maxLength={6} required/></label>}
          {notice && <div className={"notice " + notice.kind} role="status">{notice.text}</div>}
          <button className="primary-button" type="submit" disabled={busy||(mode==="register"&&usernameStatus!=="available")||(mode==="reset"&&!resetCodeVerified&&code.length!==6)}>{busy ? <span className="spinner"/> : null}{busy ? "Please wait…" : mode === "register" ? "Create account" : mode === "verify" ? "Verify email" : mode === "forgot" ? "Send reset code" : mode === "reset" ? (resetCodeVerified ? "Update password" : "Verify code") : "Log in"} <span>→</span></button>
        </form>
        {mode === "verify" && <button className="text-button resend" onClick={async()=>{setBusy(true);setNotice(null);try{await request("/v1/auth/resend-verification",{email});setNotice({kind:"success",text:"If your account needs verification, a new code has been sent."});}catch(e){setNotice({kind:"error",text:e instanceof Error?e.message:"Could not resend code."});}finally{setBusy(false);}}} disabled={busy}>Resend verification code</button>}
        {mode === "login" && <div className="auth-links tiazen-login-links"><button className="text-button" onClick={()=>switchMode("forgot")}>Forgot password?</button></div>}
        {mode === "login" && <div className="tiazen-create-wrap"><button className="tiazen-create-button" onClick={()=>switchMode("register")}>Create new account</button></div>}
        {mode === "register" && <div className="auth-links centered">Already have an account? <button className="inline-link" onClick={()=>switchMode("login")}>Log in</button></div>}
        {(mode === "verify" || mode === "forgot" || mode === "reset") && <div className="auth-links centered"><button className="inline-link" onClick={()=>switchMode("login")}>← Back to log in</button></div>}
        <div className="auth-legal">By continuing, you agree to use TiazenTalk responsibly and respect the people in your network.</div>
        {new URLSearchParams(window.location.search).get("debug") === "1" && <DiagnosticsPanel/>}
      </div>
      <div className="panel-bottom"><span>© 2026 TiazenTalk</span><span>CONNECT · SHARE · DISCOVER</span></div>
    </section>
  </main>;
}


function AdminStoragePage({user,onLogout}:{user:User;onLogout:()=>void}) {
  const [authorized,setAuthorized]=useState<"checking"|"allowed"|"denied"|"error">("checking");
  const [accounts,setAccounts]=useState<any[]>([]);
  const [label,setLabel]=useState("My Hugging Face");
  const [namespace,setNamespace]=useState("");
  const [endpoint,setEndpoint]=useState("");
  const [bucket,setBucket]=useState("");
  const [accessKey,setAccessKey]=useState("");
  const [secretKey,setSecretKey]=useState("");
  const [busy,setBusy]=useState(false);
  const [testingId,setTestingId]=useState("");
  const [message,setMessage]=useState("");
  const [error,setError]=useState("");
  const [testFeedback,setTestFeedback]=useState<{id:string;kind:"running"|"success"|"error";text:string}|null>(null);
  const [editingAccount,setEditingAccount]=useState<any|null>(null);
  const [editLabel,setEditLabel]=useState("");
  const [editNamespace,setEditNamespace]=useState("");
  const [editEndpoint,setEditEndpoint]=useState("");
  const [editBucket,setEditBucket]=useState("");
  const [editAccessKey,setEditAccessKey]=useState("");
  const [editSecretKey,setEditSecretKey]=useState("");
  const load=async()=>{const data=await request("/v1/storage/accounts");setAccounts(data.accounts||[]);};
  useEffect(()=>{
    let alive=true;
    request("/v1/admin/access").then(async()=>{
      if(!alive)return;
      setAuthorized("allowed");
      try{await load();}catch(e){if(alive)setError(e instanceof Error?e.message:"Could not load storage accounts.");}
    }).catch(e=>{
      if(!alive)return;
      const text=e instanceof Error?e.message:"Admin verification failed.";
      setError(text);setAuthorized(text.toLowerCase().includes("permission")||text.includes("403")?"denied":"error");
    });
    return()=>{alive=false;};
  },[]);
  const add=async(e:FormEvent)=>{e.preventDefault();setBusy(true);setError("");setMessage("");try{
    await request("/v1/storage/accounts",{label,namespace,endpointUrl:endpoint,bucket,accessKeyId:accessKey,secretAccessKey:secretKey},undefined,"POST");
    setAccessKey("");setSecretKey("");setNamespace("");setEndpoint("");setBucket("");await load();setMessage("Storage account saved. Credentials are not shown again.");
  }catch(e){setError(e instanceof Error?e.message:"Could not save storage account.");}finally{setBusy(false);}};
  const beginEdit=(account:any)=>{setEditingAccount(account);setEditLabel(account.label||"");setEditNamespace(account.namespace||"");setEditEndpoint(account.endpoint_url||"https://"+String(account.namespace||"").trim().toLowerCase()+".s3.hf.co");setEditBucket(account.bucket||"");setEditAccessKey("");setEditSecretKey("");setError("");setMessage("");};
  const saveEdit=async(e:FormEvent)=>{e.preventDefault();if(!editingAccount)return;setBusy(true);setError("");setMessage("");try{await request("/v1/storage/accounts/"+editingAccount.id,{label:editLabel,namespace:editNamespace,endpointUrl:editEndpoint,bucket:editBucket,...(editAccessKey||editSecretKey?{accessKeyId:editAccessKey,secretAccessKey:editSecretKey}:{})},undefined,"PATCH");setEditingAccount(null);setEditAccessKey("");setEditSecretKey("");await load();setMessage("Storage connection updated. Test it again to verify the changes.");}catch(e){setError(e instanceof Error?e.message:"Could not update storage connection.");}finally{setBusy(false);}};
  const testConnection=async(id:string)=>{setTestingId(id);setError("");setMessage("");setTestFeedback({id,kind:"running",text:"Testing bucket upload, download and cleanup…"});try{await request("/v1/storage/accounts/"+id+"/test",{},undefined,"POST");await load();setTestFeedback({id,kind:"success",text:"Verified: temporary upload, download and cleanup all succeeded."});setMessage("Hugging Face storage connection verified.");}catch(e){const detail=e instanceof Error?e.message:"Hugging Face connection test failed.";setTestFeedback({id,kind:"error",text:detail});setError(detail);}finally{setTestingId("");}};
  const makeDefault=async(id:string)=>{setBusy(true);setError("");try{await request("/v1/storage/accounts/"+id+"/default",{} ,undefined,"POST");await load();setMessage("Default storage updated.");}catch(e){setError(e instanceof Error?e.message:"Could not update default storage.");}finally{setBusy(false);}};
  const disconnect=async(id:string)=>{if(!window.confirm("Disconnect this storage account? Existing media must be moved first."))return;setBusy(true);setError("");try{await request("/v1/storage/accounts/"+id,undefined,undefined,"DELETE");await load();setMessage("Storage account disconnected.");}catch(e){setError(e instanceof Error?e.message:"Could not disconnect storage account.");}finally{setBusy(false);}};
  return <main className="admin-storage-page"><header className="admin-storage-header"><a href="/admin" className="admin-back-link">← Admin panel</a><div className="admin-lock-mark">⌑</div><span className="eyebrow">PRIVATE CONTROL ROOM</span><h1>Storage management</h1><p>Manage your private media-storage connections. Secret keys are write-only and never displayed.</p></header>
    {authorized==="checking"?<section className="admin-storage-panel"><div className="spinner"/><p>Verifying administrator access…</p></section>:authorized!=="allowed"?<section className="admin-storage-panel admin-denied"><h2>{authorized==="denied"?"Access denied":"Admin access unavailable"}</h2><p>{error||"This account is not authorized to open the private admin page."}</p><button className="outline-button" onClick={()=>window.location.assign("/feed")}>Return to TiazenTalk</button></section>:<>
      <section className="admin-storage-panel"><div className="admin-panel-heading"><div><span className="eyebrow">ACCOUNT</span><h2>Storage connections</h2><p>Signed in as @{user.username||user.email}</p></div><span className="admin-secure-pill">● Admin verified</span></div>
        {accounts.length===0?<p className="admin-empty">No storage accounts connected yet.</p>:accounts.map((account:any)=><article className="storage-account-row" key={account.id}><div><b>{account.label}</b><small>{account.namespace}/{account.bucket}</small><small>Endpoint: {account.endpoint_url||("https://"+String(account.namespace||"").trim().toLowerCase()+".s3.hf.co")}</small><small>{account.connection_verified_at?"Connection verified · "+new Date(account.connection_verified_at).toLocaleString():"Credentials saved · connection not yet verified"}</small></div><div className="storage-account-actions"><button type="button" className="outline-button" disabled={busy||!!testingId} onClick={()=>beginEdit(account)}>Edit</button><button type="button" className="outline-button" disabled={busy||testingId===account.id} onClick={(event)=>{event.preventDefault();event.stopPropagation();void testConnection(account.id);}}>{testingId===account.id?"Testing bucket…":"Test connection"}</button>{account.is_default?<span className="community-member-state">Default</span>:<button type="button" className="outline-button" disabled={busy||!!testingId} onClick={()=>void makeDefault(account.id)}>Make default</button>}<button type="button" className="danger-action" disabled={busy||!!testingId} onClick={()=>void disconnect(account.id)}>Disconnect</button></div>{testFeedback&&testFeedback.id===account.id&&<p className={"storage-test-feedback "+testFeedback.kind} role="status" aria-live="polite">{testFeedback.text}</p>}</article>)}
      </section>
      {editingAccount&&<section className="admin-storage-panel" aria-label="Edit storage connection"><div className="admin-panel-heading"><div><span className="eyebrow">EDIT CONNECTION</span><h2>Update storage settings</h2><p>Leave both credential fields blank to keep the existing keys.</p></div></div><form className="storage-connect-form admin-storage-form" onSubmit={saveEdit}><label>Connection name<input value={editLabel} onChange={e=>setEditLabel(e.target.value)} maxLength={48} required/></label><label>Hugging Face namespace<input value={editNamespace} onChange={e=>setEditNamespace(e.target.value)} autoComplete="off" required/></label><label>Endpoint URL<input type="url" inputMode="url" value={editEndpoint} onChange={e=>setEditEndpoint(e.target.value)} placeholder="https://your-endpoint.example.com" autoComplete="url" required/></label><label>Bucket name<input value={editBucket} onChange={e=>setEditBucket(e.target.value)} required/></label><label>New AWS_ACCESS_KEY_ID<input value={editAccessKey} onChange={e=>setEditAccessKey(e.target.value)} autoComplete="off" placeholder="Leave blank to keep current key"/></label><label>New AWS_SECRET_ACCESS_KEY<input type="password" value={editSecretKey} onChange={e=>setEditSecretKey(e.target.value)} autoComplete="new-password" placeholder="Leave blank to keep current secret"/></label><div className="admin-security-note">Credentials are encrypted before storage and are never displayed. Changing settings resets verification until you test the connection.</div><div className="storage-account-actions"><button className="primary-button" disabled={busy||!editLabel.trim()||!editNamespace.trim()||!editBucket.trim()||!!(editAccessKey&&!editSecretKey)||!!(!editAccessKey&&editSecretKey)}>{busy?"Saving…":"Save changes"}</button><button type="button" className="outline-button" disabled={busy} onClick={()=>setEditingAccount(null)}>Cancel</button></div></form></section>}
      <section className="admin-storage-panel"><div className="admin-panel-heading"><div><span className="eyebrow">NEW CONNECTION</span><h2>Add Hugging Face bucket</h2><p>Use S3 credentials from a bucket you own or are authorized to use.</p></div></div>
        <form className="storage-connect-form admin-storage-form" onSubmit={add}><label>Connection name<input value={label} onChange={e=>setLabel(e.target.value)} maxLength={48} required/></label><label>Hugging Face namespace<input value={namespace} onChange={e=>setNamespace(e.target.value)} placeholder="username or organization" autoComplete="off" required/></label><label>Endpoint URL<input type="url" inputMode="url" value={endpoint} onChange={e=>setEndpoint(e.target.value)} placeholder="https://your-endpoint.example.com" autoComplete="url" required/></label><label>Bucket name<input value={bucket} onChange={e=>setBucket(e.target.value)} placeholder="tiazentalk-media" autoComplete="off" required/></label><label>AWS_ACCESS_KEY_ID<input value={accessKey} onChange={e=>setAccessKey(e.target.value)} autoComplete="off" required/></label><label>AWS_SECRET_ACCESS_KEY<input type="password" value={secretKey} onChange={e=>setSecretKey(e.target.value)} autoComplete="new-password" required/></label><div className="admin-security-note">🔒 Keys are sent over HTTPS and encrypted by the API before database storage. They are never returned to this page.</div><button className="primary-button" disabled={busy||!namespace||!bucket||!accessKey||!secretKey}>{busy?"Saving securely…":"Save storage connection →"}</button></form>
      </section>
      {message&&<p className="admin-success" role="status">{message}</p>}
      {error&&<p className="profile-error-text" role="alert">{error}</p>}
      <section className="admin-storage-panel" aria-label="Storage diagnostics">
        <div className="admin-panel-heading"><div><span className="eyebrow">TROUBLESHOOTING</span><h2>Connection diagnostics</h2><p>After testing a storage account, copy the report to inspect the exact API response. Secret values are excluded.</p></div></div>
        <DiagnosticsPanel/>
      </section>
      <footer className="admin-storage-footer"><span>Private admin area · TiazenTalk</span><button type="button" className="danger-action" onClick={onLogout}>Log out</button></footer>
    </>}
  </main>;
}


function ConnectedAccountsPanel(){
 const [accounts,setAccounts]=useState<Record<string,unknown>[]>([]),[busy,setBusy]=useState(true),[error,setError]=useState(""),[message,setMessage]=useState("");
 const load=async()=>{setBusy(true);try{const d=await request("/v1/admin/discovery/accounts/list");setAccounts(d.accounts||[]);setError("");}catch(e){setError(e instanceof Error?e.message:"Could not load connected accounts.");}finally{setBusy(false);}};
 useEffect(()=>{void load();const params=new URLSearchParams(window.location.search);if(params.has("connection")){setMessage("Connection result: "+params.get("connection"));window.history.replaceState({},"",window.location.pathname);}},[]);
 const connect=async(provider:string)=>{setError("");try{const d=await request("/v1/admin/discovery/accounts/connect",{provider});if(typeof d.authorization_url!=="string")throw new Error("The provider did not return an authorization URL.");window.location.assign(d.authorization_url);}catch(e){setError(e instanceof Error?e.message:"Could not start account authorization.");}};
 const disconnect=async(id:string)=>{if(!window.confirm("Disconnect this platform account?"))return;try{await request("/v1/admin/discovery/accounts/disconnect",{id});setMessage("Account disconnected. Also revoke TiazenTalk from the platform's connected-app settings.");await load();}catch(e){setError(e instanceof Error?e.message:"Could not disconnect account.");}};
 const providers=[["instagram","Instagram"],["facebook","Facebook"],["tiktok","TikTok"],["x","X"],["youtube","YouTube"]];
 return <section className="admin-storage-panel">
  <div className="admin-panel-heading"><div><span className="eyebrow">AUTHORIZED SOURCES</span><h2>Connected accounts</h2><p>Authorize accounts using the platform's own consent screen. Passwords and browser cookies are never collected.</p></div></div>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12}}>
   {providers.map(([id,name])=><div key={id} className="admin-discovery-item" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12}}><b>{name}</b><button className="outline-button" type="button" onClick={()=>void connect(id)}>Connect ↗</button></div>)}
  </div>
  {message&&<p className="admin-security-note" role="status">{message}</p>}
  {error&&<p className="profile-error-text" role="alert">{error}</p>}
  <div className="admin-panel-heading"><div><span className="eyebrow">YOUR AUTHORIZATIONS</span><h3>Active connections</h3></div><button className="outline-button" type="button" onClick={()=>void load()} disabled={busy}>{busy?"Loading…":"Refresh"}</button></div>
  {busy?<p className="diagnostic-hint">Loading accounts…</p>:accounts.length===0?<p className="diagnostic-hint">No platform accounts connected yet.</p>:accounts.map(a=><article className="admin-discovery-item" key={String(a.id)} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}><div><b>{String(a.account_label||a.provider)}</b><p>{String(a.provider)} · {String(a.status)} · scopes: {String(a.scopes||"not reported")}</p></div><button className="outline-button" type="button" onClick={()=>void disconnect(String(a.id))}>Disconnect</button></article>)}
  <p className="admin-security-note">Connections only authorize the scopes shown by each platform. A login does not grant unrestricted scraping or media-reuse rights. Provider credentials and the token-encryption key must be configured as Cloudflare Worker secrets before connecting.</p>
 </section>;
}

function DiscoveryAdminPage(){
 const [query,setQuery]=useState(""),[category,setCategory]=useState("All categories"),[platforms,setPlatforms]=useState(["instagram","facebook","tiktok","x","youtube"]),[results,setResults]=useState<Record<string,unknown>[]>([]),[status,setStatus]=useState<Record<string,string>>({}),[scanner,setScanner]=useState<Record<string,string>>({}),[notice,setNotice]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const [queue,setQueue]=useState<Record<string,unknown>[]>([]),[queueStatus,setQueueStatus]=useState("manual_review"),[queueBusy,setQueueBusy]=useState(false),[rights,setRights]=useState<Record<string,{basis:string;evidence:string}>>({});
 const categories=["All categories","Technology","Gaming","Entertainment","Memes","Sports","News","Music","Fashion","Food","Travel","Education","Lifestyle","Science","Business","Art"];
 useEffect(()=>{request("/v1/admin/discovery/status").then(d=>{setStatus(Object.fromEntries((d.platforms||[]).map((p:Record<string,string>)=>[p.id,p.status])));setScanner(d.scanner||{});}).catch(e=>setError(e instanceof Error?e.message:"Could not load provider status."));void loadQueue();},[]);
 const toggle=(id:string)=>setPlatforms(old=>old.includes(id)?old.filter(x=>x!==id):[...old,id]);
 const loadQueue=async()=>{setQueueBusy(true);try{const d=await request("/v1/admin/discovery/queue?status="+encodeURIComponent(queueStatus));setQueue(d.items||[]);}catch(e){setError(e instanceof Error?e.message:"Could not load review queue.");}finally{setQueueBusy(false);}};
 useEffect(()=>{void loadQueue();},[queueStatus]);
 const search=async(e:FormEvent)=>{e.preventDefault();setBusy(true);setError("");setNotice("");setResults([]);try{const searchTerm=category==="All categories"?query:category+" "+query;const q=new URLSearchParams({q:searchTerm,platforms:platforms.join(","),limit:"10"});const d=await request("/v1/admin/discovery/search?"+q.toString());setResults(d.results||[]);const p=d.pipeline||{};setNotice("Added "+(p.added||0)+" new · skipped "+(p.duplicates||0)+" duplicates · "+(p.manual||0)+" sent to review. "+(d.notice||""));setStatus(old=>({...old,...d.providers}));void loadQueue();}catch(e){setError(e instanceof Error?e.message:"Discovery search failed.");}finally{setBusy(false);}};
 const review=async(item:Record<string,unknown>,decision:"approve"|"reject")=>{const id=String(item.id||"");const proof=rights[id]||{basis:"creator_permission",evidence:""};if(decision==="approve"&&!proof.evidence.trim()){setError("Add an HTTPS link proving the reuse permission before approving.");return;}try{await request("/v1/admin/discovery/review",{id,decision,rights_basis:proof.basis,rights_evidence_url:proof.evidence,reason:"Rejected during admin review"});setNotice(decision==="approve"?"Rights evidence saved. Item is approved for the publishing stage; it has not been published yet.":"Item rejected.");void loadQueue();}catch(e){setError(e instanceof Error?e.message:"Could not update this item.");}};
 return <section className="admin-storage-panel">
  <div className="admin-panel-heading"><div><span className="eyebrow">CONTENT INTELLIGENCE</span><h2>Cross-platform discovery</h2><p>New source records are deduplicated, AI-triaged and routed to review when uncertain.</p></div></div>
  <form onSubmit={search} className="admin-discovery-form">
   <label>Search keywords or hashtags<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="e.g. technology, #gaming, football" minLength={2} required/></label>
   <label>Category<select value={category} onChange={e=>setCategory(e.target.value)}>{categories.map(x=><option key={x}>{x}</option>)}</select></label>
   <div className="admin-discovery-platforms"><b>Platforms</b><div>{[["instagram","Instagram"],["facebook","Facebook"],["tiktok","TikTok"],["x","X"],["youtube","YouTube"]].map(([id,name])=><label key={id}><input type="checkbox" checked={platforms.includes(id)} onChange={()=>toggle(id)}/>{name}<small>{status[id]||"checking"}</small></label>)}</div></div>
   <button className="primary-button" disabled={busy||query.trim().length<2||!platforms.length}>{busy?"Searching…":"Discover content →"}</button>
  </form>
  <p className="admin-security-note">Scheduled scanner: every minute, one of 16 categories rotates. Last run: {scanner.last_run_at||"waiting for first cron tick"}.{scanner.last_error?" Last error: "+scanner.last_error:""} Credentials marked as set are not verified until a real API request succeeds.</p>
  {error&&<p className="profile-error-text" role="alert">{error}</p>}
  {notice&&<p className="admin-security-note" role="status">{notice}</p>}
  <div className="admin-discovery-results"><div className="admin-panel-heading"><div><span className="eyebrow">LATEST SOURCE RESULTS</span><h3>{results.length} source results</h3></div></div>
   {results.map((item,i)=><article className="admin-discovery-item" key={String(item.platform)+String(item.id||i)}><div><b>{String(item.platform||"").toUpperCase()} · {String(item.author||"")}</b><p>{String(item.text||"").slice(0,420)}</p><small>{String(item.created_at||"")} · {String(item.media_type||"text")}</small></div><a href={String(item.url)} target="_blank" rel="noreferrer">Open source ↗</a></article>)}
   {!results.length&&!busy&&<p className="diagnostic-hint">Search to find available public posts. Platform results depend on permitted API access and rate limits.</p>}
  </div>
  <div className="admin-discovery-results">
   <div className="admin-panel-heading"><div><span className="eyebrow">MODERATION</span><h3>Content review queue</h3></div><button type="button" className="outline-button" onClick={()=>void loadQueue()} disabled={queueBusy}>{queueBusy?"Refreshing…":"Refresh queue"}</button></div>
   <label>Queue filter<select value={queueStatus} onChange={e=>setQueueStatus(e.target.value)}><option value="manual_review">Needs manual review</option><option value="approved">Approved for publishing</option><option value="rejected">Rejected</option><option value="all">All records</option></select></label>
   {queue.map((item,i)=>{const id=String(item.id||i);const proof=rights[id]||{basis:"creator_permission",evidence:""};return <article className="admin-discovery-item" key={id}><div><b>{String(item.platform||"").toUpperCase()} · {String(item.author||"unknown")} · {String(item.status||"")}</b><p>{String(item.content_text||"").slice(0,420)}</p><small>AI: {String(item.ai_status||"pending")} · {String(item.ai_safety||"unknown")} · confidence {item.ai_confidence==null?"—":String(item.ai_confidence)} · {String(item.category||"Uncategorized")}</small>{Boolean(item.ai_summary)&&<p>{String(item.ai_summary)}</p>}<a href={String(item.source_url||"#")} target="_blank" rel="noreferrer">Open original source ↗</a>{String(item.status)==="manual_review"&&<div className="admin-discovery-form"><label>Reuse rights basis<select value={proof.basis} onChange={e=>setRights(old=>({...old,[id]:{...proof,basis:e.target.value}}))}><option value="creator_permission">Creator permission</option><option value="cc_license">Creative Commons licence</option><option value="public_domain">Public domain</option><option value="own_content">Our own content</option><option value="other_valid_basis">Other valid basis</option></select></label><label>Evidence URL (HTTPS)<input value={proof.evidence} onChange={e=>setRights(old=>({...old,[id]:{...proof,evidence:e.target.value}}))} placeholder="Link to permission or licence evidence"/></label><div><button type="button" className="primary-button" onClick={()=>void review(item,"approve")}>Approve for publishing</button> <button type="button" className="outline-button" onClick={()=>void review(item,"reject")}>Reject</button></div></div>}</div></article>;})}
   {!queue.length&&!queueBusy&&<p className="diagnostic-hint">No records in this queue.</p>}
  </div>
  <p className="admin-security-note">AI checks content safety and classification only; it cannot grant copyright permission. Approval requires a reuse basis and evidence link. Approved records are queued for the publishing stage; media upload and publishing are not enabled yet.</p>
 </section>;
}


function AdminPanelPage({user,onLogout,initialSection="overview"}:{user:User;onLogout:()=>void;initialSection?:"overview"|"storage"|"discovery"}) {
  const [section,setSection]=useState<"overview"|"storage"|"discovery">(initialSection);
  const [authorized,setAuthorized]=useState<"checking"|"allowed"|"denied"|"error">("checking");
  const [error,setError]=useState("");
  const [refreshing,setRefreshing]=useState(false);
  const [stats,setStats]=useState({storage:"—",connected:"—",review:"—",providers:"—"});
  const [health,setHealth]=useState<Record<string,string>>({});
  const [updatedAt,setUpdatedAt]=useState("");
  const [overviewError,setOverviewError]=useState("");
  const nav=[{id:"overview" as const,icon:"▦",label:"Overview",hint:"Platform snapshot"},{id:"discovery" as const,icon:"⌕",label:"Discovery",hint:"Sources & review"},{id:"storage" as const,icon:"▣",label:"Storage",hint:"Media infrastructure"}];
  const refreshOverview=async()=>{
    setRefreshing(true);setOverviewError("");
    const [storage,connected,queue,status]=await Promise.allSettled([
      request("/v1/storage/accounts"),
      request("/v1/admin/discovery/accounts/list"),
      request("/v1/admin/discovery/queue?status=manual_review"),
      request("/v1/admin/discovery/status")
    ]);
    const count=(result:PromiseSettledResult<any>,key:string)=>result.status==="fulfilled"&&Array.isArray(result.value?.[key])?result.value[key].length:null;
    setStats({
      storage:count(storage,"accounts")===null?"Unavailable":String(count(storage,"accounts")),
      connected:count(connected,"accounts")===null?"Unavailable":String(count(connected,"accounts")),
      review:count(queue,"items")===null?"Unavailable":String(count(queue,"items")),
      providers:status.status==="fulfilled"&&Array.isArray(status.value?.platforms)?String(status.value.platforms.length):"Unavailable"
    });
    if(status.status==="fulfilled")setHealth(Object.fromEntries((status.value.platforms||[]).map((p:Record<string,string>)=>[p.id,p.status])));
    const failures=[storage,connected,queue,status].filter(x=>x.status==="rejected").length;
    if(failures)setOverviewError(failures+" admin data source"+(failures===1?"":"s")+" could not be reached. Open the relevant section for details.");
    setUpdatedAt(new Date().toLocaleTimeString());
    setRefreshing(false);
  };
  useEffect(()=>{
    let alive=true;
    request("/v1/admin/access").then(()=>{if(alive){setAuthorized("allowed");void refreshOverview();}}).catch(e=>{
      if(!alive)return;
      const message=e instanceof Error?e.message:"Admin verification failed.";
      setError(message);setAuthorized(message.toLowerCase().includes("permission")||message.includes("403")?"denied":"error");
    });
    return()=>{alive=false;};
  },[]);
  useEffect(()=>{
    const path=section==="storage"?"/admin/storage":section==="discovery"?"/admin/discovery":"/admin";
    if(window.location.pathname!==path)window.history.pushState({adminSection:section},"",path);
  },[section]);
  useEffect(()=>{
    const onPop=()=>setSection(window.location.pathname==="/admin/storage"?"storage":window.location.pathname==="/admin/discovery"?"discovery":"overview");
    window.addEventListener("popstate",onPop);return()=>window.removeEventListener("popstate",onPop);
  },[]);
  if(authorized==="checking")return <main className="admin-shell-loading"><section className="admin-storage-panel"><div className="spinner"/><p>Verifying administrator access…</p></section></main>;
  if(authorized!=="allowed")return <main className="admin-shell-loading"><section className="admin-storage-panel admin-denied"><h1>{authorized==="denied"?"Access denied":"Admin access unavailable"}</h1><p>{error||"This account is not authorized to open the private admin panel."}</p><button className="outline-button" onClick={()=>window.location.assign("/feed")}>Return to TiazenTalk</button></section></main>;
  return <main className="admin-shell">
    <aside className="admin-sidebar">
      <a className="admin-brand" href="/admin"><span className="admin-brand-mark">t.</span><span><b>TiazenTalk</b><small>CONTROL CENTER</small></span></a>
      <div className="admin-side-label">WORKSPACE</div>
      <nav className="admin-side-nav" aria-label="Admin navigation">
        {nav.map(item=><button type="button" key={item.id} className={section===item.id?"active":""} onClick={()=>setSection(item.id)}><span className="admin-side-icon">{item.icon}</span><span><b>{item.label}</b><small>{item.hint}</small></span>{section===item.id&&<i/>}</button>)}
      </nav>
      <div className="admin-sidebar-bottom"><div className="admin-identity"><span className="admin-identity-avatar">{(user.display_name||user.username||"A").slice(0,1).toUpperCase()}</span><span><b>{user.display_name||user.username||"Administrator"}</b><small>{user.email}</small></span></div><button type="button" className="admin-sidebar-logout" onClick={onLogout}>↗ Sign out</button><a className="admin-back-link" href="/feed">← Return to TiazenTalk</a></div>
    </aside>
    <section className="admin-main">
      <header className="admin-topbar"><div><span className="admin-breadcrumb">ADMINISTRATION <i>/</i> {section.toUpperCase()}</span><h1>{section==="overview"?"Overview":section==="storage"?"Storage management":"Discovery & moderation"}</h1></div><div className="admin-top-actions"><span className="admin-secure-pill">● ADMIN VERIFIED</span><button type="button" className="outline-button" onClick={()=>void refreshOverview()} disabled={refreshing}>{refreshing?"Refreshing…":"↻ Refresh"}</button></div></header>
      {section==="overview"&&<div className="admin-overview">
        <section className="admin-welcome-card"><div><span className="admin-overline">PRIVATE CONTROL CENTER</span><h2>Good to see you, {user.display_name||user.username||"Admin"}.</h2><p>Monitor the platform's connected infrastructure and keep your operations organized from one place.</p><div className="admin-welcome-actions"><button type="button" className="primary-button" onClick={()=>setSection("discovery")}>Review discovery queue <span>→</span></button><button type="button" className="outline-button" onClick={()=>setSection("storage")}>Manage storage</button></div></div><div className="admin-welcome-symbol">t<span>.</span></div></section>
        <div className="admin-overview-heading"><div><span className="admin-overline">LIVE SNAPSHOT</span><h2>Platform operations</h2><p>Counts are loaded from the admin APIs, not estimated.</p></div><small>{updatedAt?"Updated "+updatedAt:"Waiting for data"}</small></div>
        <div className="admin-stat-grid">
          <article className="admin-stat-card"><span className="admin-stat-icon">▣</span><small>Storage connections</small><strong>{stats.storage}</strong><button type="button" onClick={()=>setSection("storage")}>Manage storage →</button></article>
          <article className="admin-stat-card"><span className="admin-stat-icon">◎</span><small>Connected source accounts</small><strong>{stats.connected}</strong><button type="button" onClick={()=>setSection("discovery")}>View connections →</button></article>
          <article className="admin-stat-card admin-stat-highlight"><span className="admin-stat-icon">◷</span><small>Items awaiting review</small><strong>{stats.review}</strong><button type="button" onClick={()=>setSection("discovery")}>Open review queue →</button></article>
          <article className="admin-stat-card"><span className="admin-stat-icon">⌁</span><small>Configured source providers</small><strong>{stats.providers}</strong><button type="button" onClick={()=>setSection("discovery")}>Provider status →</button></article>
        </div>
        <section className="admin-overview-bottom"><div className="admin-overview-panel"><div className="admin-panel-heading"><div><span className="admin-overline">QUICK ACCESS</span><h3>Administration tools</h3></div></div><button type="button" onClick={()=>setSection("discovery")}><span>⌕</span><b>Discovery & moderation</b><small>Connect sources, search content and review submissions</small><i>→</i></button><button type="button" onClick={()=>setSection("storage")}><span>▣</span><b>Media storage</b><small>Manage buckets, verify connections and choose default storage</small><i>→</i></button></div>
        <div className="admin-overview-panel"><div className="admin-panel-heading"><div><span className="admin-overline">SOURCE STATUS</span><h3>Provider availability</h3></div></div>{["instagram","facebook","tiktok","x","youtube"].map(id=><div className="admin-provider-row" key={id}><span>{id==="x"?"X":id.charAt(0).toUpperCase()+id.slice(1)}</span><small>{health[id]||"Not reported"}</small><i className={health[id]==="ready"||health[id]==="connected"?"online":""}/></div>)}</div></section>
        {overviewError&&<p className="admin-overview-warning" role="status">{overviewError}</p>}
      </div>}
      {section==="storage"&&<AdminStoragePage user={user} onLogout={onLogout}/>}
      {section==="discovery"&&<div className="admin-discovery-workspace"><ConnectedAccountsPanel/><DiscoveryAdminPage/></div>}
      <footer className="admin-main-footer"><span>TiazenTalk · Private administration</span><span>Access is restricted to authorized administrators.</span></footer>
    </section>
  </main>;
}

export default function App() {
  const [session,setSession]=useState<string|null>("cookie"); const [user,setUser]=useState<User|null>(null); const [checking,setChecking]=useState(true); const [callToken,setCallToken]=useState<string|null>(null);
  const logout=async()=>{try{await request("/v1/auth/logout",{});}catch{}setSession(null);setUser(null);setCallToken(null);try{localStorage.setItem("vyro_auth_sync","logout:"+Date.now());}catch{}};
  useEffect(()=>{
    const sync=(event:Event)=>{const value=(event as CustomEvent<string>).detail;setSession(value==="logout"?null:"cookie");};
    const storage=(event:StorageEvent)=>{if(event.key==="vyro_auth_sync"&&event.newValue?.startsWith("logout:"))setSession(null);else if(event.key==="vyro_auth_sync"&&event.newValue?.startsWith("login:"))setSession("cookie");};
    window.addEventListener("vyro-auth",sync);window.addEventListener("storage",storage);
    return()=>{window.removeEventListener("vyro-auth",sync);window.removeEventListener("storage",storage);};
  },[]);
  useEffect(()=>{if(!session){setChecking(false);setUser(null);setCallToken(null);return;}let alive=true;setChecking(true);const timeout=window.setTimeout(()=>{if(alive){setSession(null);setUser(null);setCallToken(null);setChecking(false);}},10000);request("/v1/auth/me",undefined).then(data=>{if(alive){setUser(data.user as User);}}).catch(()=>{if(alive){setSession(null);setUser(null);setCallToken(null);}}).finally(()=>{window.clearTimeout(timeout);if(alive)setChecking(false);});return()=>{alive=false;window.clearTimeout(timeout);};},[session]);
  useEffect(()=>{
    if(user && (window.location.pathname==="/login" || window.location.pathname==="/register")){
      window.history.replaceState(window.history.state,"","/");
    }
  },[user]);
  useEffect(()=>{
    if(!user){setCallToken(null);return;}
    let alive=true;
    const refresh=async()=>{try{const result=await request("/v1/auth/call-token",{});if(alive&&typeof result.token==="string")setCallToken(result.token);}catch{if(alive)setCallToken(null);}};
    void refresh();
    const timer=window.setInterval(()=>void refresh(),4*60*1000);
    return()=>{alive=false;window.clearInterval(timer);};
  },[user?.id]);
  const sharedPostMatch=/^\/post\/([0-9a-f-]{36})\/?$/.exec(window.location.pathname);
  if(sharedPostMatch)return <SharedPostPage postId={sharedPostMatch[1]}/>;
  const route=window.location.pathname;
  // Public entry and auth routes render immediately; session detection must never blank the first visit.
  if(user && (route==="/admin" || route==="/admin/" || route==="/admin/storage" || route==="/admin/discovery"))return <AdminPanelPage user={user} onLogout={logout} initialSection={route==="/admin/storage"?"storage":route==="/admin/discovery"?"discovery":"overview"}/>;
  if(!user && (route==="/admin" || route==="/admin/" || route==="/admin/storage" || route==="/admin/discovery"))return <AuthScreen initialMode="login"/>;
  if(user)return <NetworkShell user={user} onLogout={logout} callToken={callToken}/>;
  // Keep the public/auth UI hidden until an existing cookie session has been restored.
  if(checking)return null;
  if(route==="/login")return <AuthScreen initialMode="login"/>;
  if(route==="/register")return <AuthScreen initialMode="register"/>;
  return <WelcomePage/>;
}
