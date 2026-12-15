import type { Env } from "./index";
import { getMedia, hasMediaStorage } from "./media-storage";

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

function probability(result: unknown): number | null {
  if (!result || typeof result !== "object") return null;
  const answers = (result as Record<string, unknown>).answers;
  if (!answers || typeof answers !== "object") return null;
  const answer = (answers as Record<string, unknown>).sexual_content;
  if (!answer || typeof answer !== "object") return null;
  const value = (answer as Record<string, unknown>).noul;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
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
  const score = probability(result);
  if (score === null) throw new Error("INVALID_CISS_MODEL_RESPONSE");
  return score;
}

async function inspectPost(env: Env, post: PostRow): Promise<{ sexual: boolean; reason: string; confidence: number; reviewRequired: boolean }> {
  const media = await env.DB.prepare(
    "SELECT m.object_key,m.media_type,m.mime_type,m.thumbnail_object_key,m.thumbnail_mime_type,m.byte_size,m.duration_ms FROM post_media pm JOIN media_assets m ON m.id=pm.media_id WHERE pm.post_id=? AND m.status='ready' ORDER BY pm.position LIMIT 4"
  ).bind(post.id).all<MediaRow>();

  if (media.results.length && !hasMediaStorage(env)) throw new Error("MEDIA_BUCKET_NOT_CONFIGURED");
  const images: string[] = [];
  const videos: string[] = [];
  const videoThumbnails: string[] = [];
  let skippedLargeImage = false;

  for (const item of media.results) {
    if (!hasMediaStorage(env)) break;
    if (item.media_type === "video") {
      if (item.byte_size <= VIDEO_LIMIT && videos.length < 2 && (!item.duration_ms || item.duration_ms <= 60000)) {
        const object = await getMedia(env,item.object_key);
        if (object) {
          const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
          videos.push("data:video/mp4;base64," + base64(bytes));
          if (item.thumbnail_object_key && item.thumbnail_mime_type) {
            const thumb = await getMedia(env,item.thumbnail_object_key);
            if (thumb) {
              const thumbBytes = new Uint8Array(await new Response(thumb.body).arrayBuffer());
              if (thumbBytes.length <= IMAGE_LIMIT && videoThumbnails.length < 4) {
                videoThumbnails.push("data:" + item.thumbnail_mime_type + ";base64," + base64(thumbBytes));
              }
            }
          }
          continue;
        }
      }
      // A thumbnail is only a partial inspection of a video; record the uncertainty without blocking publication.
      skippedLargeImage = true;
      if (item.thumbnail_object_key && item.thumbnail_mime_type) {
        const thumb = await getMedia(env,item.thumbnail_object_key);
        if (thumb) {
          const bytes = new Uint8Array(await new Response(thumb.body).arrayBuffer());
          if (bytes.length <= IMAGE_LIMIT && images.length < 4) images.push("data:" + item.thumbnail_mime_type + ";base64," + base64(bytes));
        }
      }
      continue;
    }
    if (item.byte_size > IMAGE_LIMIT || images.length >= 4) {
      skippedLargeImage = true;
      continue;
    }
    const object = await getMedia(env,item.object_key);
    if (!object) {
      skippedLargeImage = true;
      continue;
    }
    const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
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

async function createHumanReviewCase(env: Env, post: PostRow, reason: string, priority: "normal" | "high") {
  // Temporarily disabled: VYRO has no staffed human-review operation yet.
  // Keep CISS analysis as an internal signal, but never create an unattended review case.
  void env;
  void post;
  void reason;
  void priority;
}

export async function runModerationBatch(env: Env, limit = 5): Promise<void> {
  // Even without an AI binding, drain the queue into the human-review queue.
  for (let i = 0; i < limit; i++) {
    const item = await env.DB.prepare(
      "UPDATE moderation_bot_queue SET status='processing',attempts=attempts+1,updated_at=datetime('now') WHERE id=(SELECT id FROM moderation_bot_queue WHERE (status IN ('pending','retry') AND julianday(next_attempt_at)<=julianday('now')) OR (status='processing' AND julianday(updated_at)<julianday('now','-10 minutes')) ORDER BY created_at LIMIT 1) RETURNING id,post_id,attempts"
    ).first<QueueItem>();
    if (!item) break;
    try {
      const post = await env.DB.prepare("SELECT id,author_id,body,NULL AS case_id FROM posts WHERE id=? AND status='published'").bind(item.post_id).first<PostRow>();
      if (post) {
        if (!env.AI) {
          const reason = "Automated CISS analysis is unavailable in this environment. No human-review workflow is currently enabled.";
          await createHumanReviewCase(env, post, reason, "normal");
          await env.DB.prepare(`INSERT INTO moderation_analysis(id,post_id,model_name,model_version,category,severity,confidence,context,graphic_level,policy_status,explanation)
            VALUES(?,?,'unavailable',NULL,'analysis_unavailable','medium',0,'unknown','none','review',?)`)
            .bind(uid(),post.id,reason).run();
        } else {
          const result = await inspectPost(env, post);
          // Model output is a review signal, never an enforcement decision.
          // Content removal and account restrictions must be decided by a human reviewer.
          if (result.sexual || result.reviewRequired) {
            const reviewReason = result.sexual
              ? result.reason + " Human review is required before enforcement."
              : result.reason;
            await createHumanReviewCase(env, post, reviewReason, result.sexual ? "high" : "normal");
          }
          await env.DB.prepare(`INSERT INTO moderation_analysis(id,post_id,model_name,model_version,category,severity,confidence,context,graphic_level,policy_status,explanation)
            VALUES(?,?,'@cf/cloudflare/clef-omni','clef-omni','sexual_content',? ,?,'unknown','none',?,?)`)
            .bind(uid(),post.id,result.sexual?'high':'low',result.confidence,(result.sexual || result.reviewRequired)?'review':'allowed',result.reason).run();
        }
      }
      await env.DB.prepare("UPDATE moderation_bot_queue SET status='done',last_error=NULL,updated_at=datetime('now') WHERE id=?").bind(item.id).run();
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 180) : "MODERATION_PROCESSING_FAILED";
      if (item.attempts >= 3) {
        try {
          const post = await env.DB.prepare("SELECT id,author_id,body,NULL AS case_id FROM posts WHERE id=? AND status='published'").bind(item.post_id).first<PostRow>();
          if (post) {
            const reason = "Automated CISS analysis failed after repeated attempts. No human-review workflow is currently enabled.";
            await createHumanReviewCase(env, post, reason, "normal");
            await env.DB.prepare(`INSERT INTO moderation_analysis(id,post_id,model_name,model_version,category,severity,confidence,context,graphic_level,policy_status,explanation)
              VALUES(?,?,'unavailable',NULL,'analysis_unavailable','medium',0,'unknown','none','review',?)`)
              .bind(uid(), post.id, reason).run();
          }
          await env.DB.prepare("UPDATE moderation_bot_queue SET status='done',last_error=?,updated_at=datetime('now') WHERE id=?")
            .bind(message, item.id).run();
          continue;
        } catch {
          // If even the human-review fallback cannot be recorded, keep retrying safely.
        }
      }
      const delayMinutes = Math.min(60, Math.max(1, item.attempts * 5));
      await env.DB.prepare("UPDATE moderation_bot_queue SET status='retry',next_attempt_at=datetime('now',?),last_error=?,updated_at=datetime('now') WHERE id=?")
        .bind("+" + delayMinutes + " minutes", message, item.id).run();
    }
  }
}
