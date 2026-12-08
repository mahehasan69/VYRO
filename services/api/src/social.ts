import type { Env } from "./index";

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
  const match = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(req.headers.get("Authorization") ?? "");
  if (!match) return null;
  return env.DB.prepare("SELECT u.id,u.email,p.username,p.display_name,p.bio,p.avatar_asset_id,p.discoverable FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN profiles p ON p.user_id=u.id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active'")
    .bind(await digest(match[1])).first<{id:string;email:string;username:string;display_name:string;bio:string;avatar_asset_id:string|null;discoverable:number}>();
}

async function readLimited(req: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > maxBytes) { await reader.cancel(); return null; }
    chunks.push(part.value);
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}
function sniffImage(bytes: Uint8Array): { mime: string; ext: string } | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return { mime: "image/png", ext: "png" };
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0,4)) === "RIFF" && String.fromCharCode(...bytes.slice(8,12)) === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}

async function body(req: Request) {
  const raw = await req.text();
  if (raw.length > 20000) return null;
  try { const v = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}
function params(url: URL) { return Math.max(1, Math.min(30, Number(url.searchParams.get("limit")) || 20)); }
const blockedSql = "NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=?))";

export async function handleSocial(req: Request, env: Env, url: URL): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/") || url.pathname.startsWith("/v1/auth/") || url.pathname === "/v1/health" || url.pathname === "/v1/ready") return null;
  const method = req.method;
  const me = await viewer(req, env);
  if (!me) return fail("UNAUTHENTICATED", "Sign in to continue.", 401);


  if (url.pathname === "/v1/media/upload" && method === "POST") {
    if (!env.MEDIA) return fail("MEDIA_NOT_CONFIGURED", "Private media storage is not configured.", 503);
    const declared = Number(req.headers.get("content-length") ?? "0");
    if (declared > 8 * 1024 * 1024) return fail("FILE_TOO_LARGE", "Images must be 8 MB or smaller.", 413);
    const contentType = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) return fail("UNSUPPORTED_MEDIA", "Upload a JPEG, PNG or WebP image.", 415);
    const quota = await env.DB.prepare("SELECT COUNT(*) AS total FROM media_assets WHERE owner_id=? AND julianday(created_at)>julianday('now','-1 hour')").bind(me.id).first<{total:number}>();
    if ((quota?.total ?? 0) >= 20) return fail("UPLOAD_RATE_LIMIT", "You can upload up to 20 images per hour.", 429);
    const bytes = await readLimited(req, 8 * 1024 * 1024);
    if (!bytes || bytes.byteLength === 0) return fail("FILE_TOO_LARGE_OR_EMPTY", "The image is empty or exceeds the 8 MB limit.", 413);
    const detected = sniffImage(bytes);
    if (!detected || detected.mime !== contentType) return fail("INVALID_IMAGE", "The file contents do not match a supported image type.", 415);
    const assetId = id(), objectKey = `quarantine/${me.id}/${assetId}.${detected.ext}`;
    await env.MEDIA.put(objectKey, bytes, {
      httpMetadata: { contentType: detected.mime, cacheControl: "private, no-store" },
      customMetadata: { ownerId: me.id, assetId, state: "pending-review" },
    });
    try {
      await env.DB.prepare("INSERT INTO media_assets(id,owner_id,object_key,media_type,mime_type,byte_size,status) VALUES(?,?,?,'image',?,?,'pending')").bind(assetId, me.id, objectKey, detected.mime, bytes.byteLength).run();
    } catch (error) {
      await env.MEDIA.delete(objectKey);
      throw error;
    }
    return json({ ok: true, asset: { id: assetId, mediaType: "image", mimeType: detected.mime, byteSize: bytes.byteLength, status: "pending" }, message: "Image stored privately and held for safety review. It is not publicly accessible." }, 202);
  }

  if (url.pathname === "/v1/profile/me" && method === "GET") {
    const profile = await env.DB.prepare(`SELECT p.username,p.display_name,p.bio,p.avatar_asset_id,p.discoverable,
      (SELECT COUNT(*) FROM follows f WHERE f.creator_id=p.user_id) AS followers,
      (SELECT COUNT(*) FROM follows f WHERE f.follower_id=p.user_id) AS following,
      (SELECT COUNT(*) FROM posts x WHERE x.author_id=p.user_id AND x.status='published') AS posts
      FROM profiles p WHERE p.user_id=?`).bind(me.id).first();
    const interests = await env.DB.prepare("SELECT i.slug,i.label,ui.weight FROM user_interests ui JOIN interests i ON i.id=ui.interest_id WHERE ui.user_id=? ORDER BY i.label").bind(me.id).all();
    return json({ ok: true, profile, interests: interests.results });
  }

  if (url.pathname === "/v1/profile/me" && method === "PATCH") {
    const b = await body(req); if (!b) return fail("INVALID_BODY", "Send a valid JSON object.", 400);
    const display = text(b.displayName, 60), bio = text(b.bio, 280);
    if (!display) return fail("INVALID_INPUT", "Display name is required.", 400);
    await env.DB.prepare("UPDATE profiles SET display_name=?,bio=?,updated_at=datetime('now') WHERE user_id=?").bind(display, bio, me.id).run();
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

  if (url.pathname === "/v1/posts" && method === "POST") {
    const b = await body(req); if (!b) return fail("INVALID_BODY", "Send a valid JSON object.", 400);
    const content = text(b.body, 5000), visibility = text(b.visibility, 12) || "public";
    if (!content) return fail("INVALID_INPUT", "Write something before submitting.", 400);
    if (!["public", "followers", "private"].includes(visibility)) return fail("INVALID_INPUT", "Invalid post visibility.", 400);
    const postId = id(), caseId = id(), analysisId = id();
    // Fail closed: no user-generated post is public until a real CISS review decision exists.
    await env.DB.batch([
      env.DB.prepare("INSERT INTO posts(id,author_id,body,post_type,visibility,status,published_at) VALUES(?,?,?,'text',?,'processing',NULL)").bind(postId, me.id, content, visibility),
      env.DB.prepare("INSERT INTO moderation_analysis(id,post_id,model_name,model_version,category,severity,confidence,context,graphic_level,policy_status,explanation) VALUES(?,?,'ciss-gate','v1','awaiting_review','medium',0,'unknown','none','review','Awaiting human review; no automated classification has been performed.')").bind(analysisId, postId),
      env.DB.prepare("INSERT INTO moderation_cases(id,post_id,priority,status) VALUES(?,?,'normal','open')").bind(caseId, postId),
    ]);
    return json({ ok: true, reviewStatus: "pending", message: "Your post was submitted for safety review. It is not public yet.", post: { id: postId, body: content, visibility, status: "processing", createdAt: new Date().toISOString() } }, 202);
  }

  if (url.pathname === "/v1/posts/mine" && method === "GET") {
    const posts = await env.DB.prepare(`SELECT p.id,p.body,p.visibility,p.status,p.created_at,
      (SELECT c.status FROM moderation_cases c WHERE c.post_id=p.id ORDER BY c.created_at DESC LIMIT 1) AS review_status,
      (SELECT c.decision_reason FROM moderation_cases c WHERE c.post_id=p.id ORDER BY c.created_at DESC LIMIT 1) AS review_note
      FROM posts p WHERE p.author_id=? AND p.status<>'deleted'
      ORDER BY p.created_at DESC LIMIT 50`).bind(me.id).all();
    return json({ ok: true, posts: posts.results });
  }

  if (url.pathname === "/v1/feed" && method === "GET") {
    const limit = params(url), tab = url.searchParams.get("tab") === "following" ? "following" : "for-you";
    const before = text(url.searchParams.get("before"), 64);
    const followClause = tab === "following" ? "AND EXISTS (SELECT 1 FROM follows f WHERE f.follower_id=? AND f.creator_id=p.author_id)" : "";
    const rows = await env.DB.prepare(`SELECT p.id,p.body,p.post_type,p.visibility,p.published_at,p.author_id,
      pr.username,pr.display_name,pr.avatar_asset_id,
      (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='visible') AS comment_count,
      EXISTS(SELECT 1 FROM reactions r WHERE r.post_id=p.id AND r.user_id=?) AS liked,
      EXISTS(SELECT 1 FROM bookmarks bm WHERE bm.post_id=p.id AND bm.user_id=?) AS bookmarked,
      EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.creator_id=p.author_id) AS following_author,
      (SELECT COUNT(*) FROM ranking_events re WHERE re.post_id=p.id AND re.event_type='impression' AND julianday(re.created_at)>julianday('now','-7 days')) AS recent_impressions,
      (SELECT COUNT(*) FROM follows f2 WHERE f2.creator_id=p.author_id) AS creator_followers
      FROM posts p JOIN profiles pr ON pr.user_id=p.author_id
      WHERE p.status='published' AND ${blockedSql}
      AND (p.visibility='public' OR (p.visibility='followers' AND EXISTS(SELECT 1 FROM follows f3 WHERE f3.follower_id=? AND f3.creator_id=p.author_id)))
      AND NOT EXISTS(SELECT 1 FROM user_feedback uf WHERE uf.user_id=? AND uf.post_id=p.id AND uf.feedback_type IN ('hide','not_interested'))
      ${followClause} ${before ? "AND p.published_at < ?" : ""}
      ORDER BY ${tab === "following" ? "p.published_at DESC" : "(CASE WHEN EXISTS(SELECT 1 FROM follows fx WHERE fx.follower_id=? AND fx.creator_id=p.author_id) THEN 100 ELSE 0 END) + (1.0/(1+recent_impressions)) DESC, p.published_at DESC"}
      LIMIT ?`).bind(
        me.id, me.id, me.id, me.id, me.id, me.id, me.id,
        ...(tab === "following" ? [me.id] : [me.id]),
        ...(before ? [before] : []), limit
      ).all();
    const feedItems = rows.results as Record<string, unknown>[];
    const eventStmts = feedItems.map(post => env.DB.prepare("INSERT INTO ranking_events(id,user_id,post_id,event_type) VALUES(?,?,?,'impression')").bind(id(), me.id, post.id));
    if (eventStmts.length) await env.DB.batch(eventStmts);
    return json({ ok: true, tab, posts: feedItems, nextCursor: feedItems.length === limit ? feedItems[feedItems.length - 1].published_at : null });
  }

  const postMatch = /^\/v1\/posts\/([0-9a-f-]{36})(?:\/(like|comments|bookmark|feedback|report))?$/.exec(url.pathname);
  if (postMatch) {
    const postId = postMatch[1], action = postMatch[2] ?? "";
    const post = await env.DB.prepare("SELECT p.id,p.author_id,p.visibility,p.status FROM posts p WHERE p.id=?").bind(postId).first<{id:string;author_id:string;visibility:string;status:string}>();
    if (!post || post.status !== "published") return fail("NOT_FOUND", "Post not found.", 404);
    if (post.author_id !== me.id) {
      const access = await env.DB.prepare("SELECT EXISTS(SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)) AS blocked, EXISTS(SELECT 1 FROM follows WHERE follower_id=? AND creator_id=?) AS follows").bind(me.id,post.author_id,post.author_id,me.id,me.id,post.author_id).first<{blocked:number;follows:number}>();
      if (access?.blocked || post.visibility === "private" || (post.visibility === "followers" && !access?.follows)) return fail("NOT_FOUND", "Post not found.", 404);
    }
    if (action === "like" && method === "POST") {
      await env.DB.prepare("INSERT OR IGNORE INTO reactions(user_id,post_id,reaction_type) VALUES(?,?,'like')").bind(me.id, postId).run();
      return json({ ok: true, liked: true });
    }
    if (action === "like" && method === "DELETE") {
      await env.DB.prepare("DELETE FROM reactions WHERE user_id=? AND post_id=?").bind(me.id, postId).run();
      return json({ ok: true, liked: false });
    }
    if (action === "bookmark" && method === "POST") {
      await env.DB.prepare("INSERT OR IGNORE INTO bookmarks(user_id,post_id) VALUES(?,?)").bind(me.id, postId).run();
      return json({ ok: true, bookmarked: true });
    }
    if (action === "bookmark" && method === "DELETE") {
      await env.DB.prepare("DELETE FROM bookmarks WHERE user_id=? AND post_id=?").bind(me.id, postId).run();
      return json({ ok: true, bookmarked: false });
    }
    if (action === "comments" && method === "GET") {
      const comments = await env.DB.prepare("SELECT c.id,c.body,c.created_at,p.username,p.display_name FROM comments c JOIN profiles p ON p.user_id=c.author_id WHERE c.post_id=? AND c.status='visible' ORDER BY c.created_at ASC LIMIT 100").bind(postId).all();
      return json({ ok: true, comments: comments.results });
    }
    if (action === "comments" && method === "POST") {
      const b = await body(req), comment = text(b?.body, 1200);
      if (!comment) return fail("INVALID_INPUT", "Comment cannot be empty.", 400);
      const commentId = id();
      await env.DB.prepare("INSERT INTO comments(id,post_id,author_id,body) VALUES(?,?,?,?)").bind(commentId, postId, me.id, comment).run();
      return json({ ok: true, comment: { id: commentId, body: comment } }, 201);
    }
    if (action === "feedback" && method === "POST") {
      const b = await body(req), kind = text(b?.type, 24);
      if (!["hide","not_interested","show_less","show_more"].includes(kind)) return fail("INVALID_INPUT", "Unsupported feed feedback.", 400);
      await env.DB.prepare("INSERT INTO user_feedback(id,user_id,post_id,feedback_type) VALUES(?,?,?,?)").bind(id(), me.id, postId, kind).run();
      return json({ ok: true });
    }
    if (action === "report" && method === "POST") {
      const b = await body(req), category = text(b?.category, 40), details = text(b?.details, 1000);
      if (!["spam","harassment","hate","violence","sexual_content","self_harm","misinformation","copyright","other"].includes(category)) return fail("INVALID_INPUT", "Choose a valid report category.", 400);
      const reportId = id();
      await env.DB.prepare("INSERT INTO reports(id,reporter_id,post_id,reported_user_id,category,details) VALUES(?,?,?,?,?,?)").bind(reportId, me.id, postId, post.author_id, category, details).run();
      return json({ ok: true, reportId, message: "Report submitted for review." }, 201);
    }
  }

  if (url.pathname === "/v1/follows" && method === "POST") {
    const b = await body(req), username = text(b?.username, 24).replace(/^@/, "").toLowerCase();
    if (!username) return fail("INVALID_INPUT", "Enter a username.", 400);
    const target = await env.DB.prepare("SELECT user_id FROM profiles WHERE username=? COLLATE NOCASE AND discoverable=1").bind(username).first<{user_id:string}>();
    if (!target) return fail("NOT_FOUND", "Creator not found.", 404);
    if (target.user_id === me.id) return fail("INVALID_INPUT", "You cannot follow yourself.", 400);
    const blocked = await env.DB.prepare("SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)").bind(me.id,target.user_id,target.user_id,me.id).first();
    if (blocked) return fail("NOT_FOUND", "Creator not found.", 404);
    await env.DB.prepare("INSERT OR IGNORE INTO follows(follower_id,creator_id) VALUES(?,?)").bind(me.id,target.user_id).run();
    return json({ ok: true, following: true });
  }
  if (url.pathname === "/v1/follows" && method === "DELETE") {
    const username = text(url.searchParams.get("username"), 24).replace(/^@/, "");
    await env.DB.prepare("DELETE FROM follows WHERE follower_id=? AND creator_id=(SELECT user_id FROM profiles WHERE username=? COLLATE NOCASE)").bind(me.id,username).run();
    return json({ ok: true, following: false });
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
    const posts = await env.DB.prepare(`SELECT p.id,p.body,p.published_at,p.author_id,pr.username,pr.display_name,
      (SELECT COUNT(*) FROM reactions r WHERE r.post_id=p.id) AS like_count
      FROM bookmarks b JOIN posts p ON p.id=b.post_id JOIN profiles pr ON pr.user_id=p.author_id
      WHERE b.user_id=? AND p.status='published' AND (p.visibility='public' OR p.author_id=?)
      AND NOT EXISTS(SELECT 1 FROM blocks x WHERE (x.blocker_id=? AND x.blocked_id=p.author_id) OR (x.blocker_id=p.author_id AND x.blocked_id=?))
      ORDER BY b.created_at DESC LIMIT 50`).bind(me.id,me.id,me.id,me.id).all();
    return json({ ok: true, posts: posts.results });
  }

  if (url.pathname === "/v1/notifications" && method === "GET") {
    const rows = await env.DB.prepare(`SELECT 'follow' AS type,f.created_at,p.username,p.display_name,NULL AS post_id
      FROM follows f JOIN profiles p ON p.user_id=f.follower_id WHERE f.creator_id=?
      UNION ALL
      SELECT 'like' AS type,r.created_at,p.username,p.display_name,r.post_id
      FROM reactions r JOIN posts x ON x.id=r.post_id JOIN profiles p ON p.user_id=r.user_id WHERE x.author_id=? AND r.user_id<>?
      ORDER BY created_at DESC LIMIT 50`).bind(me.id,me.id,me.id).all();
    return json({ ok: true, notifications: rows.results });
  }

  return null;
}
