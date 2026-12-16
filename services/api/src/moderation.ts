import type { Env } from "./index";

const enc = new TextEncoder();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const fail = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const id = () => crypto.randomUUID();
const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

async function currentUser(request: Request, env: Env) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(request.headers.get("Authorization") ?? "");
  const cookie = (request.headers.get("Cookie") ?? "").split(";").map(x => x.trim())
    .find(x => x.startsWith("__Host-vyro_session="))?.slice("__Host-vyro_session=".length) ?? "";
  const token = bearer?.[1] ?? (/^[A-Za-z0-9_-]{30,100}$/.test(cookie) ? cookie : "");
  if (!token) return null;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(token)));
  const tokenHash = btoa(String.fromCharCode(...hash)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return env.DB.prepare("SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='active' LIMIT 1")
    .bind(tokenHash).first<{id:string;email:string}>();
}

function reviewerEmails(env: Env) {
  return [...new Set([env.ADMIN_EMAIL || "", ...(env.CISS_REVIEWER_EMAILS || "").split(",")]
    .map(x => x.trim().toLowerCase()).filter(Boolean))];
}

async function recordEvent(env: Env, caseId: string, actorId: string | null, type: string, details: string) {
  await env.DB.prepare("INSERT INTO moderation_case_events(id,case_id,actor_id,event_type,details) VALUES(?,?,?,?,?)")
    .bind(id(), caseId, actorId, type, details.slice(0, 2000)).run();
}

export async function handleModeration(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/moderation/")) return null;
  const method = request.method;
  const user = await currentUser(request, env);
  if (!user) return fail("UNAUTHENTICATED", "Sign in to continue.", 401);
  const isReviewer = reviewerEmails(env).includes(user.email.toLowerCase());

  if (url.pathname === "/v1/moderation/me" && method === "GET") {
    return json({ ok: true, is_reviewer: isReviewer });
  }

  if (url.pathname === "/v1/moderation/queue" && method === "GET") {
    if (!isReviewer) return fail("FORBIDDEN", "You are not authorized to review reports.", 403);
    const rows = await env.DB.prepare(`SELECT c.id AS case_id,c.report_id,c.post_id,c.reported_user_id,c.priority,c.status AS case_status,
      c.ai_status,c.ai_category,c.ai_severity,c.ai_confidence,c.ai_summary,c.ai_recommendation,c.created_at,
      r.category AS report_category,r.details AS report_details,r.reporter_id,
      p.body AS post_body,p.status AS post_status,p.visibility,
      target.username AS reported_username,target.display_name AS reported_display_name,
      (SELECT COUNT(*) FROM moderation_user_warnings w WHERE w.user_id=c.reported_user_id AND w.status='active') AS active_warnings,
      (SELECT COUNT(*) FROM reports rr WHERE rr.reported_user_id=c.reported_user_id AND rr.status IN ('submitted','triaged','in_review')) AS open_reports,
      (SELECT e.action FROM account_enforcements e WHERE e.user_id=c.reported_user_id AND e.reversed_at IS NULL
        AND (e.expires_at IS NULL OR julianday(e.expires_at)>julianday('now')) ORDER BY e.created_at DESC LIMIT 1) AS active_enforcement
      FROM moderation_cases c LEFT JOIN reports r ON r.id=c.report_id
      LEFT JOIN posts p ON p.id=c.post_id
      LEFT JOIN profiles target ON target.user_id=COALESCE(p.author_id,c.reported_user_id,r.reported_user_id)
      WHERE c.status IN ('open','reviewing') AND (p.id IS NULL OR p.status NOT IN ('removed','deleted'))
      ORDER BY CASE c.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END,c.created_at ASC LIMIT 100`).all();
    return json({ ok: true, cases: rows.results });
  }

  if (url.pathname === "/v1/moderation/appeals" && method === "GET") {
    if (!isReviewer) return fail("FORBIDDEN", "You are not authorized to review appeals.", 403);
    const rows = await env.DB.prepare(`SELECT a.id AS appeal_id,a.explanation,a.created_at,a.status AS appeal_status,
      c.id AS case_id,c.decision,c.decision_reason,c.post_id,c.reported_user_id,
      p.body AS post_body,pr.username,pr.display_name
      FROM appeals a JOIN moderation_cases c ON c.id=a.case_id
      LEFT JOIN posts p ON p.id=c.post_id
      LEFT JOIN profiles pr ON pr.user_id=COALESCE(p.author_id,c.reported_user_id)
      WHERE a.status='pending' ORDER BY a.created_at ASC LIMIT 100`).all();
    return json({ ok: true, appeals: rows.results });
  }

  if (url.pathname === "/v1/moderation/my-cases" && method === "GET") {
    const rows = await env.DB.prepare(`SELECT c.id AS case_id,c.status,c.decision,c.decision_reason,c.created_at,
      c.post_id,p.body AS post_body,r.category AS report_category,
      a.id AS appeal_id,a.status AS appeal_status,a.outcome_reason,
      (SELECT COUNT(*) FROM moderation_user_warnings w WHERE w.case_id=c.id AND w.status='active') AS active_warning
      FROM moderation_cases c
      LEFT JOIN posts p ON p.id=c.post_id
      LEFT JOIN reports r ON r.id=c.report_id
      LEFT JOIN appeals a ON a.case_id=c.id AND a.appellant_id=?
      WHERE c.reported_user_id=? AND c.decision IS NOT NULL
      ORDER BY c.updated_at DESC LIMIT 50`).bind(user.id, user.id).all();
    return json({ ok: true, cases: rows.results });
  }

  const appealMatch = /^\/v1\/moderation\/cases\/([0-9a-f-]{36})\/appeal$/.exec(url.pathname);
  if (appealMatch && method === "POST") {
    const raw = await request.json().catch(() => ({})) as Record<string, unknown>;
    const explanation = text(raw.explanation, 2000);
    if (!explanation) return fail("INVALID_INPUT", "Explain why you believe this decision should be reviewed.", 400);
    const item = await env.DB.prepare(`SELECT c.id,c.status,c.decision,c.post_id,c.reported_user_id
      FROM moderation_cases c WHERE c.id=? AND c.reported_user_id=?`).bind(appealMatch[1], user.id)
      .first<{id:string;status:string;decision:string|null;post_id:string|null;reported_user_id:string|null}>();
    if (!item || item.status !== "closed" || !item.decision || ["approve","dismiss","overturned"].includes(item.decision)) {
      return fail("NOT_FOUND", "This moderation decision cannot be appealed.", 404);
    }
    const existing = await env.DB.prepare("SELECT id FROM appeals WHERE case_id=? AND appellant_id=? AND status='pending'")
      .bind(item.id, user.id).first();
    if (existing) return fail("CONFLICT", "An appeal is already pending for this decision.", 409);
    const appealId = id();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO appeals(id,case_id,appellant_id,explanation) VALUES(?,?,?,?)").bind(appealId,item.id,user.id,explanation),
      env.DB.prepare("UPDATE moderation_cases SET status='appealed',updated_at=datetime('now') WHERE id=?").bind(item.id),
      env.DB.prepare("INSERT INTO moderation_case_events(id,case_id,actor_id,event_type,details) VALUES(?,?,?,'appeal_submitted',?)").bind(id(),item.id,user.id,explanation)
    ]);
    return json({ ok: true, appeal_id: appealId }, 201);
  }

  const decisionMatch = /^\/v1\/moderation\/cases\/([0-9a-f-]{36})\/decision$/.exec(url.pathname);
  if (decisionMatch && method === "POST") {
    if (!isReviewer) return fail("FORBIDDEN", "You are not authorized to decide moderation cases.", 403);
    const raw = await request.json().catch(() => ({})) as Record<string, unknown>;
    const action = text(raw.action, 32);
    const reason = text(raw.reason, 1000);
    if (!reason || !["dismiss","warning","remove_content","temporary_suspension","permanent_suspension"].includes(action)) {
      return fail("INVALID_INPUT", "Choose a valid action and provide a clear policy-based reason.", 400);
    }
    const item = await env.DB.prepare(`SELECT c.id,c.report_id,c.post_id,c.reported_user_id,c.status,
      COALESCE(p.author_id,c.reported_user_id,r.reported_user_id) AS target_user_id,
      r.category AS report_category
      FROM moderation_cases c LEFT JOIN posts p ON p.id=c.post_id
      LEFT JOIN reports r ON r.id=c.report_id WHERE c.id=?`).bind(decisionMatch[1])
      .first<{id:string;report_id:string|null;post_id:string|null;reported_user_id:string|null;status:string;target_user_id:string|null;report_category:string|null}>();
    if (!item || !item.target_user_id || !["open","reviewing"].includes(item.status)) {
      return fail("NOT_FOUND", "This case is no longer available for a decision.", 404);
    }
    const targetId = item.target_user_id;
    const caseDecision = action === "dismiss" ? "approve" : action === "warning" ? "warning" :
      action === "remove_content" ? "remove" : action;
    const statements: D1PreparedStatement[] = [
      env.DB.prepare("UPDATE moderation_cases SET status='closed',decision=?,decision_reason=?,reviewed_at=datetime('now'),updated_at=datetime('now') WHERE id=?")
        .bind(caseDecision, reason, item.id),
      env.DB.prepare("UPDATE reports SET status=? WHERE id=? AND status IN ('submitted','triaged','in_review')")
        .bind(action === "dismiss" ? "dismissed" : "resolved", item.report_id),
      env.DB.prepare("INSERT INTO moderation_actions(id,case_id,actor_id,action,reason) VALUES(?,?,?,?,?)")
        .bind(id(), item.id, user.id, action === "warning" ? "warning" : action === "remove_content" ? "remove_content" : action === "dismiss" ? "no_action" : "suspend_account", reason),
      env.DB.prepare("INSERT INTO moderation_case_events(id,case_id,actor_id,event_type,details) VALUES(?,?,?,?,?)")
        .bind(id(), item.id, user.id, "decision_" + action, reason)
    ];
    if (action === "remove_content" && item.post_id) {
      statements.push(env.DB.prepare("UPDATE posts SET status='removed',updated_at=datetime('now') WHERE id=?").bind(item.post_id));
    }
    if (action === "warning" || action === "remove_content") {
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO moderation_user_warnings(id,user_id,case_id,policy_category,reason,issued_by) VALUES(?,?,?,?,?,?)")
        .bind(id(),targetId,item.id,item.report_category || "policy_violation",reason,user.id));
      statements.push(env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,post_id) VALUES(?,?,?,'moderation',?)")
        .bind(id(),targetId,user.id,item.post_id));
      const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM moderation_user_warnings WHERE user_id=? AND status='active'")
        .bind(targetId).first<{count:number}>();
      if ((count?.count || 0) + 1 >= 3) {
        statements.push(env.DB.prepare("INSERT INTO account_enforcements(id,user_id,case_id,action,reason,expires_at,created_by) VALUES(?,?,?,'temporary_suspension','Three confirmed policy warnings: '||?,datetime('now','+7 days'),?)")
          .bind(id(),targetId,item.id,reason,user.id));
        statements.push(env.DB.prepare("INSERT INTO moderation_case_events(id,case_id,actor_id,event_type,details) VALUES(?,?,?,'three_strike_suspension','Seven-day temporary account suspension applied after three confirmed warnings.')")
          .bind(id(),item.id,user.id));
      }
    } else if (["temporary_suspension","permanent_suspension"].includes(action)) {
      const expiry = action === "temporary_suspension" ? "datetime('now','+7 days')" : "NULL";
      statements.push(env.DB.prepare(`INSERT INTO account_enforcements(id,user_id,case_id,action,reason,expires_at,created_by)
        VALUES(?,?,?, ?, ?, ${expiry},?)`).bind(id(),targetId,item.id,action,reason,user.id));
      statements.push(env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,post_id) VALUES(?,?,?,'moderation',?)")
        .bind(id(),targetId,user.id,item.post_id));
    } else if (action === "remove_content") {
      statements.push(env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,post_id) VALUES(?,?,?,'moderation',?)")
        .bind(id(),targetId,user.id,item.post_id));
    }
    await env.DB.batch(statements);
    return json({ ok: true, action, account_suspension: action === "warning" ? "checked" : action.includes("suspension") || false });
  }

  const appealDecisionMatch = /^\/v1\/moderation\/appeals\/([0-9a-f-]{36})\/decision$/.exec(url.pathname);
  if (appealDecisionMatch && method === "POST") {
    if (!isReviewer) return fail("FORBIDDEN", "You are not authorized to review appeals.", 403);
    const raw = await request.json().catch(() => ({})) as Record<string, unknown>;
    const decision = text(raw.decision, 20);
    const reason = text(raw.reason, 1000);
    if (!["upheld","overturned"].includes(decision) || !reason) return fail("INVALID_INPUT", "Choose upheld or overturned and provide a reason.", 400);
    const item = await env.DB.prepare(`SELECT a.id,a.case_id,a.appellant_id,c.post_id,c.reported_user_id
      FROM appeals a JOIN moderation_cases c ON c.id=a.case_id WHERE a.id=? AND a.status='pending'`)
      .bind(appealDecisionMatch[1]).first<{id:string;case_id:string;appellant_id:string;post_id:string|null;reported_user_id:string|null}>();
    if (!item) return fail("NOT_FOUND", "Pending appeal not found.", 404);
    const statements: D1PreparedStatement[] = [
      env.DB.prepare("UPDATE appeals SET status=?,reviewer_id=?,outcome_reason=?,resolved_at=datetime('now') WHERE id=?")
        .bind(decision, user.id, reason, item.id),
      env.DB.prepare("UPDATE moderation_cases SET status='closed',decision=?,decision_reason=?,reviewed_at=datetime('now'),updated_at=datetime('now') WHERE id=?")
        .bind(decision === "overturned" ? "overturned" : "upheld", reason, item.case_id),
      env.DB.prepare("INSERT INTO moderation_case_events(id,case_id,actor_id,event_type,details) VALUES(?,?,?,?,?)")
        .bind(id(), item.case_id, user.id, "appeal_" + decision, reason),
      env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,post_id) VALUES(?,?,?,'moderation',?)")
        .bind(id(), item.appellant_id, user.id, item.post_id)
    ];
    if (decision === "overturned") {
      if (item.post_id) statements.push(env.DB.prepare("UPDATE posts SET status='published',published_at=COALESCE(published_at,datetime('now')),updated_at=datetime('now') WHERE id=? AND status='removed'").bind(item.post_id));
      statements.push(env.DB.prepare("UPDATE moderation_user_warnings SET status='revoked',revoked_at=datetime('now') WHERE case_id=? AND status='active'").bind(item.case_id));
      statements.push(env.DB.prepare("UPDATE account_enforcements SET reversed_at=datetime('now'),reversed_by=? WHERE case_id=? AND reversed_at IS NULL").bind(user.id,item.case_id));
    }
    await env.DB.batch(statements);
    if (decision === "overturned" && item.reported_user_id) {
      const remaining = await env.DB.prepare("SELECT COUNT(*) AS count FROM moderation_user_warnings WHERE user_id=? AND status='active'")
        .bind(item.reported_user_id).first<{count:number}>();
      if ((remaining?.count || 0) < 3) {
        await env.DB.prepare("UPDATE account_enforcements SET reversed_at=datetime('now'),reversed_by=? WHERE user_id=? AND action='temporary_suspension' AND reason LIKE 'Three confirmed policy warnings:%' AND reversed_at IS NULL")
          .bind(user.id,item.reported_user_id).run();
      }
    }
    return json({ ok: true, decision });
  }

  return null;
}
