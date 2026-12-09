import type { Env } from "./index";

type QueueItem = { id: string; post_id: string; attempts: number };
type PostRow = { id: string; author_id: string; body: string; case_id: string | null };
type MediaRow = {
  object_key: string;
  media_type: string;
  mime_type: string;
  thumbnail_object_key: string | null;
  thumbnail_mime_type: string | null;
  byte_size: number;
  duration_ms: number | null;
};

const uid = () => crypto.randomUUID();
const IMAGE_LIMIT = 4 * 1024 * 1024;
const VIDEO_LIMIT = 16 * 1024 * 1024;
const SEXUAL_CONFIDENCE_THRESHOLD = 0.92;

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

function probability(result: unknown): number {
  if (!result || typeof result !== "object") return 0;
  const answers = (result as Record<string, unknown>).answers;
  if (!answers || typeof answers !== "object") return 0;
  const answer = (answers as Record<string, unknown>).sexual_content;
  if (!answer || typeof answer !== "object") return 0;
  const value = (answer as Record<string, unknown>).noul;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

async function runDecision(
  env: Env,
  state: string,
  images: string[],
  videos: string[]
): Promise<number> {
  if (!env.AI) throw new Error("WORKERS_AI_NOT_CONFIGURED");
  const result = await env.AI.run("@cf/cloudflare/clef-omni", {
    model: "clef-omni",
    state,
    images,
    videos,
    questions: {
      sexual_content: {
        type: "noul",
        instructions: "Is this post clearly sexual content, such as explicit sexual activity, pornography, or exposed intimate body parts presented sexually? Answer true only when the evidence is clear. Do NOT flag ordinary portraits, fashion, swimwear, non-sexual nudity, medical or sexual-health education, news reporting, documentary material, art, or discussion of these topics. Consider the caption and media together."
      }
    }
  } as never);
  return probability(result);
}

async function inspectPost(env: Env, post: PostRow): Promise<{ sexual: boolean; reason: string; confidence: number; reviewRequired: boolean }> {
  const media = await env.DB.prepare(
    "SELECT m.object_key,m.media_type,m.mime_type,m.thumbnail_object_key,m.thumbnail_mime_type,m.byte_size,m.duration_ms FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=? AND m.status='ready' ORDER BY pm.position LIMIT 4"
  ).bind(post.id).all<MediaRow>();

  if (media.results.length && !env.MEDIA) throw new Error("MEDIA_BUCKET_NOT_CONFIGURED");
  const images: string[] = [];
  const videos: string[] = [];
  const videoThumbnails: string[] = [];
  let skippedLargeImage = false;

  for (const item of media.results) {
    if (!env.MEDIA) break;
    if (item.media_type === "video") {
      if (item.byte_size <= VIDEO_LIMIT && videos.length < 2 && (!item.duration_ms || item.duration_ms <= 60000)) {
        const object = await env.MEDIA.get(item.object_key);
        if (object) {
          const bytes = new Uint8Array(await object.arrayBuffer());
          videos.push("data:video/mp4;base64," + base64(bytes));
          if (item.thumbnail_object_key && item.thumbnail_mime_type) {
            const thumb = await env.MEDIA.get(item.thumbnail_object_key);
            if (thumb) {
              const thumbBytes = new Uint8Array(await thumb.arrayBuffer());
              if (thumbBytes.length <= IMAGE_LIMIT && videoThumbnails.length < 4) {
                videoThumbnails.push("data:" + item.thumbnail_mime_type + ";base64," + base64(thumbBytes));
              }
            }
          }
          continue;
        }
      }
      if (item.thumbnail_object_key && item.thumbnail_mime_type) {
        const thumb = await env.MEDIA.get(item.thumbnail_object_key);
        if (thumb) {
          const bytes = new Uint8Array(await thumb.arrayBuffer());
          if (bytes.length <= IMAGE_LIMIT && images.length < 4) images.push("data:" + item.thumbnail_mime_type + ";base64," + base64(bytes));
        }
      }
      continue;
    }
    if (item.byte_size > IMAGE_LIMIT || images.length >= 4) {
      skippedLargeImage = true;
      continue;
    }
    const object = await env.MEDIA.get(item.object_key);
    if (!object) continue;
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.length > IMAGE_LIMIT) {
      skippedLargeImage = true;
      continue;
    }
    images.push("data:" + item.mime_type + ";base64," + base64(bytes));
  }

  const state = [
    "Review this user-generated VYRO social post for the platform's sexual-content policy.",
    "Post text:",
    post.body || "[No caption]",
    skippedLargeImage ? "Some oversized image attachments could not be included in this model request." : ""
  ].filter(Boolean).join("\n\n");

  let score: number;
  try {
    score = await runDecision(env, state, images, videos);
  } catch (error) {
    if (!videos.length || !videoThumbnails.length) throw error;
    score = await runDecision(env, state, images.concat(videoThumbnails).slice(0,4), []);
  }
  if (score >= SEXUAL_CONFIDENCE_THRESHOLD) {
    return { sexual: true, reason: "CISS detected clear sexual content (confidence " + score.toFixed(3) + ").", confidence: score, reviewRequired: skippedLargeImage };
  }
  return {
    sexual: false,
    confidence: score,
    reviewRequired: skippedLargeImage,
    reason: skippedLargeImage
      ? "Text and supported media checked; at least one oversized image needs separate review."
      : "No high-confidence sexual-content violation detected (confidence " + score.toFixed(3) + ")."
  };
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
    env.DB.prepare("INSERT INTO moderation_actions(id,case_id,action,reason) VALUES(?,?,'suspend_account',?)").bind(uid(), caseId, "Temporary posting restriction for " + hours + " hours. " + reason)
  ]);
}

export async function runModerationBatch(env: Env, limit = 5): Promise<void> {
  if (!env.AI) return;
  for (let i = 0; i < limit; i++) {
    const item = await env.DB.prepare(
      "UPDATE moderation_bot_queue SET status='processing',attempts=attempts+1,updated_at=datetime('now') WHERE id=(SELECT id FROM moderation_bot_queue WHERE (status IN ('pending','retry') AND julianday(next_attempt_at)<=julianday('now')) OR (status='processing' AND julianday(updated_at)<julianday('now','-10 minutes')) ORDER BY created_at LIMIT 1) RETURNING id,post_id,attempts"
    ).first<QueueItem>();
    if (!item) break;
    try {
      const post = await env.DB.prepare("SELECT id,author_id,body,NULL AS case_id FROM posts WHERE id=? AND status='published'").bind(item.post_id).first<PostRow>();
      if (post) {
        const result = await inspectPost(env, post);
        let caseId: string | null = null;
        if (result.sexual) {
          await applyViolation(env, post, result.reason);
          caseId = await env.DB.prepare("SELECT id FROM moderation_cases WHERE post_id=? ORDER BY created_at DESC LIMIT 1").bind(post.id).first<string>("id");
        } else if (result.reviewRequired) {
          caseId = uid();
          await env.DB.prepare("INSERT INTO moderation_cases(id,post_id,priority,status,decision_reason) VALUES(?,?,'normal','open',?)").bind(caseId,post.id,result.reason).run();
        }
        await env.DB.prepare(`INSERT INTO moderation_analysis(id,post_id,model_name,model_version,category,severity,confidence,context,graphic_level,policy_status,explanation)
          VALUES(?,?,'@cf/cloudflare/clef-omni','clef-omni','sexual_content',? ,?,'unknown','none',?,?)`)
          .bind(uid(),post.id,result.sexual?'high':'low',result.confidence,result.reviewRequired?'review':result.sexual?'restricted':'allowed',result.reason).run();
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
