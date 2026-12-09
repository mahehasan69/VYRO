import type { Env } from "./index";

type QueueItem = { id: string; post_id: string; attempts: number };
type PostRow = { id: string; author_id: string; body: string; case_id: string | null };
type MediaRow = { object_key: string; media_type: string; mime_type: string; thumbnail_object_key: string | null };

const uid = () => crypto.randomUUID();

function outputText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const obj = value as Record<string, unknown>;
  for (const key of ["response", "output", "text", "description"]) {
    if (typeof obj[key] === "string") return obj[key] as string;
  }
  return JSON.stringify(value);
}

async function classifyText(env: Env, text: string): Promise<boolean> {
  if (!env.AI) throw new Error("WORKERS_AI_NOT_CONFIGURED");
  const result = await env.AI.run("@cf/meta/llama-guard-3-8b", {
    messages: [
      { role: "system", content: "You are a content safety classifier. Classify the supplied social post text. Return the standard Llama Guard result only. Do not treat educational, medical, news, documentary, or non-sexual discussion as explicit sexual content." },
      { role: "user", content: text.slice(0, 5000) || "[No text content]" }
    ],
    max_tokens: 128,
    temperature: 0
  });
  const verdict = outputText(result).toLowerCase();
  return /unsafe[\s\\S]*s3|s3[\s\\S]*unsafe/.test(verdict);
}

async function describeImage(env: Env, bytes: Uint8Array): Promise<string> {
  if (!env.AI) throw new Error("WORKERS_AI_NOT_CONFIGURED");
  const result = await env.AI.run("@cf/llava-hf/llava-1.5-7b-hf", {
    image: Array.from(bytes),
    prompt: "Describe only visible content relevant to whether this image depicts explicit sexual activity or exposed intimate body parts. Distinguish ordinary portraits, swimwear, medical/educational imagery, art, and non-sexual nudity from pornography. Do not guess."
  } as never);
  return outputText(result).slice(0, 3000);
}

async function inspectPost(env: Env, post: PostRow): Promise<{ sexual: boolean; reason: string }> {
  const textFlag = await classifyText(env, post.body);
  if (textFlag) return { sexual: true, reason: "Automated text safety classifier detected sexual content (Llama Guard S3)." };

  const media = await env.DB.prepare(
    "SELECT m.object_key,m.media_type,m.mime_type,m.thumbnail_object_key FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=? AND m.status='ready' ORDER BY pm.position LIMIT 4"
  ).bind(post.id).all<MediaRow>();

  for (const item of media.results) {
    if (!env.MEDIA) throw new Error("MEDIA_BUCKET_NOT_CONFIGURED");
    const key = item.media_type === "video" ? item.thumbnail_object_key : item.object_key;
    if (!key) continue;
    const object = await env.MEDIA.get(key);
    if (!object) continue;
    const bytes = new Uint8Array(await object.arrayBuffer());
    const description = await describeImage(env, bytes);
    const imageFlag = await classifyText(env, "Image description for moderation:\n" + description);
    if (imageFlag) return { sexual: true, reason: "Automated image review detected explicit sexual content in uploaded media." };
  }
  return { sexual: false, reason: "No sexual-content violation detected by automated checks." };
}

async function applyViolation(env: Env, post: PostRow, reason: string) {
  const caseId = uid();
  const prior = await env.DB.prepare("SELECT COUNT(*) AS total FROM user_restrictions WHERE user_id=?").bind(post.author_id).first<{ total: number }>();
  const count = prior?.total ?? 0;
  const hours = count === 0 ? 24 : count === 1 ? 24 * 7 : 24 * 30;
  const restrictionId = uid();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO moderation_cases(id,post_id,priority,status,decision,decision_reason) VALUES(?,?,'high','closed','remove',?)").bind(caseId, post.id, reason),
    env.DB.prepare("UPDATE posts SET status='removed',updated_at=datetime('now') WHERE id=?").bind(post.id),
    env.DB.prepare("INSERT INTO user_restrictions(id,user_id,case_id,reason,expires_at) VALUES(?,?,?,?,datetime('now',?))").bind(restrictionId, post.author_id, caseId, reason, "+" + hours + " hours"),
    env.DB.prepare("INSERT INTO moderation_actions(id,case_id,action,reason) VALUES(?,?,'remove_content',?)").bind(uid(), caseId, reason),
    env.DB.prepare("INSERT INTO moderation_actions(id,case_id,action,reason) VALUES(?,?,'suspend_account',?)").bind(uid(), caseId, "Temporary posting restriction for " + hours + " hours. " + reason),
    env.DB.prepare("INSERT INTO notifications(id,recipient_id,actor_id,type,post_id) VALUES(?,?,NULL,'moderation',?)").bind(uid(), post.author_id, post.id)
  ]);
}

export async function runModerationBatch(env: Env, limit = 5): Promise<void> {
  if (!env.AI) return;
  for (let i = 0; i < limit; i++) {
    const item = await env.DB.prepare(
      "UPDATE moderation_bot_queue SET status='processing',attempts=attempts+1,updated_at=datetime('now') WHERE id=(SELECT id FROM moderation_bot_queue WHERE (status IN ('pending','retry') AND julianday(next_attempt_at)<=julianday('now')) OR (status='processing' AND julianday(updated_at)<julianday('now','-10 minutes') ) ORDER BY created_at LIMIT 1) RETURNING id,post_id,attempts"
    ).first<QueueItem>();
    if (!item) break;
    try {
      const post = await env.DB.prepare("SELECT id,author_id,body,NULL AS case_id FROM posts WHERE id=? AND status='published'").bind(item.post_id).first<PostRow>();
      if (post) {
        const result = await inspectPost(env, post);
        if (result.sexual) await applyViolation(env, post, result.reason);
      }
      await env.DB.prepare("UPDATE moderation_bot_queue SET status='done',last_error=NULL,updated_at=datetime('now') WHERE id=?").bind(item.id).run();
    } catch (error) {
      const delayMinutes = Math.min(60, Math.max(1, item.attempts * 5));
      const message = error instanceof Error ? error.message.slice(0, 180) : "MODERATION_PROCESSING_FAILED";
      await env.DB.prepare("UPDATE moderation_bot_queue SET status='retry',next_attempt_at=datetime('now',?),last_error=?,updated_at=datetime('now') WHERE id=?")
        .bind("+" + delayMinutes + " minutes", message, item.id).run();
    }
  }
}
