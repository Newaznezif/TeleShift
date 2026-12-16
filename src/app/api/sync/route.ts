import { NextResponse } from "next/server";
import { Redis } from "@upstash/redis";
import * as cheerio from "cheerio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SOURCES = (process.env.SOURCE_CHANNEL_USERNAMES || process.env.SOURCE_CHANNEL_USERNAME || "opportunity_alerts")
  .split(",")
  .map((name) => name.trim().replace(/^@/, ""))
  .filter(Boolean);
const TARGET = process.env.TELEGRAM_TARGET_CHAT_ID || "@ETHIO_STUDENTS_PAGE";

type ChannelPost = { id: number; text: string; photos: string[]; publishedAt: number };

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

async function getLatestPosts(source: string): Promise<ChannelPost[]> {
  const posts = new Map<number, ChannelPost>();
  const windowStart = Date.now() - 24 * 60 * 60 * 1000;
  let before: number | undefined;

  // Telegram's public preview is paginated. Walk backwards until we reach
  // posts older than 24 hours, with a hard page cap to bound each cron run.
  for (let page = 0; page < 20; page++) {
    const url = new URL(`https://t.me/s/${encodeURIComponent(source)}`);
    if (before) url.searchParams.set("before", String(before));

    const response = await fetch(url.toString(), {
      headers: { "user-agent": "Mozilla/5.0 (compatible; TeleShift/1.0)" },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Source @${source} returned HTTP ${response.status}`);

    const $ = cheerio.load(await response.text());
    let oldestId = Number.POSITIVE_INFINITY;
    let oldestTimestamp = Number.POSITIVE_INFINITY;

    $(".tgme_widget_message[data-post]").each((_, element) => {
      const post = $(element);
      const raw = String(post.attr("data-post") || "");
      const id = Number(raw.split("/").pop());
      const text = post.find(".tgme_widget_message_text").html()?.trim() || "";
      const datetime = post.find("time").attr("datetime");
      const publishedAt = datetime ? Date.parse(datetime) : NaN;
      const photos: string[] = [];

      post.find(".tgme_widget_message_photo_wrap").each((__, photoElement) => {
        const style = String($(photoElement).attr("style") || "");
        const match = style.match(/background-image\s*:\s*url\((['"]?)(.*?)\1\)/i);
        const photoUrl = match?.[2];
        if (photoUrl && /^https:\/\//i.test(photoUrl) && !photos.includes(photoUrl)) photos.push(photoUrl);
      });

      if (Number.isSafeInteger(id) && id > 0 && Number.isFinite(publishedAt)) {
        posts.set(id, { id, text, photos, publishedAt });
        if (id < oldestId) oldestId = id;
        if (publishedAt < oldestTimestamp) oldestTimestamp = publishedAt;
      }
    });

    if (!Number.isFinite(oldestId) || oldestTimestamp < windowStart) break;
    before = oldestId;
  }

  return [...posts.values()].sort((a, b) => a.id - b.id);
}

async function telegramCall(token: string, method: string, payload: Record<string, unknown>) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(`Telegram ${method} failed: ${result.description || response.status}`);
  }
  return result;
}

function formatPostText(value: string, source: string): string {
  // Preserve Telegram's original inline formatting and links, while removing
  // preview-only markup and attributes that Telegram's Bot API does not accept.
  const $ = cheerio.load(`<div id="message-root">${value}</div>`, null, false);
  const root = $("#message-root");
  const allowed = new Set(["b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "code", "pre", "a", "blockquote", "br"]);

  root.find("div, p").each((_, element) => {
    const node = $(element);
    node.replaceWith($("<br>"), node.contents(), $("<br>"));
  });

  root.find("*").toArray().forEach((element) => {
    const node = $(element);
    const tag = (element as { tagName?: string }).tagName?.toLowerCase() || "";
    if (!allowed.has(tag)) {
      node.replaceWith(node.contents());
      return;
    }

    const href = tag === "a" ? String(node.attr("href") || "") : "";
    for (const attribute of Object.keys(element.attribs || {})) node.removeAttr(attribute);
    if (tag === "a" && /^https?:\/\//i.test(href)) node.attr("href", href);
  });

  let formatted = root.html() || "";
  formatted = formatted.replace(/(?:<br\s*\/?>(\s*)){3,}/gi, "<br><br>");
  formatted = formatted.replace(new RegExp("@" + source.replace(/[.*+?^${}()|[\]\\]/g, "\\function formatPostText(value: string, source: string): string {
  // Keep original inline formatting and hyperlinks, but strip preview-only markup.
  const $ = cheerio.load(`<div id="message-root">${value}</div>`, null, false);
  const root = $("#message-root");
  const allowed = new Set(["b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "code", "pre", "a", "blockquote", "br"]);

  root.find("div, p").each((_, element) => {
    const node = $(element);
    node.replaceWith($("<br>"), node.contents(), $("<br>"));
  });

  root.find("*").toArray().forEach((element) => {
    const node = $(element);
    const tag = (element as { tagName?: string }).tagName?.toLowerCase() || "";
    if (!allowed.has(tag)) {
      node.replaceWith(node.contents());
      return;
    }
    const href = tag === "a" ? String(node.attr("href") || "") : "";
    for (const attribute of Object.keys(element.attribs || {})) node.removeAttr(attribute);
    if (tag === "a" && /^https?:\\/\\//i.test(href)) node.attr("href", href);
  });

  let formatted = root.html() || "";
  formatted = formatted.replace(/(?:<br\\s*\\/?>(\\s*)){3,}/gi, "<br><br>");
  const targetUsername = TARGET.startsWith("@") ? TARGET.slice(1) : TARGET;
  const attribution = '<br><br><a href="https://t.me/' + targetUsername + '">📢 Follow @' + targetUsername + '</a>';
  return formatted + attribution;
}

async function sendPhotoByUpload"), "gi"), "@" + source);

  const targetUsername = TARGET.startsWith("@") ? TARGET.slice(1) : TARGET;
  const attribution = '<br><br><a href="https://t.me/' + targetUsername + '">📢 Follow @' + targetUsername + '</a>';
  return formatted + attribution;
}

async function sendPhotoByUpload(token: string, photoUrl: string, caption?: string) {
  const imageResponse = await fetch(photoUrl, {
    headers: {
      "user-agent": "Mozilla/5.0 (compatible; TeleShift/1.0)",
      referer: "https://t.me/",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(20000),
  });

  if (!imageResponse.ok) {
    throw new Error(`Source image returned HTTP ${imageResponse.status}`);
  }

  const contentType = imageResponse.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("image/")) {
    throw new Error(`Source URL did not return an image (${contentType || "unknown content type"})`);
  }

  const image = await imageResponse.blob();
  if (!image.size || image.size > 10 * 1024 * 1024) {
    throw new Error(`Image size is invalid or exceeds Telegram's 10 MB limit (${image.size} bytes)`);
  }

  const form = new FormData();
  form.append("chat_id", TARGET);
  form.append("photo", image, "teleshift-image.jpg");
  if (caption) {
    form.append("caption", caption);
    form.append("parse_mode", "HTML");
  }

  const response = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(`Telegram sendPhoto upload failed: ${result.description || response.status}`);
  }
}

async function forwardPost(token: string, source: string, post: ChannelPost) {
  const text = post.text ? formatPostText(post.text, source) : "";
  let deliveredPhotos = 0;
  let firstPhotoCaptionUsed = false;
  const photoErrors: string[] = [];

  for (const photo of post.photos) {
    const caption = !firstPhotoCaptionUsed && text.length <= 1024 ? text : undefined;
    try {
      await sendPhotoByUpload(token, photo, caption);
      deliveredPhotos++;
      if (caption) firstPhotoCaptionUsed = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown photo error";
      photoErrors.push(message);
      console.error(`TeleShift photo forwarding failed for @${source}/${post.id}:`, message);
    }
  }

  // If every image failed, preserve the announcement text rather than losing the post.
  if (text && (!deliveredPhotos || text.length > 1024)) {
    await telegramCall(token, "sendMessage", {
      chat_id: TARGET,
      text: text.length > 3900 ? text.slice(0, 3890) + "…" : text,
      parse_mode: "HTML",
      disable_web_page_preview: false,
    });
  }

  if (!text && !deliveredPhotos) {
    throw new Error(`All ${post.photos.length} photo uploads failed: ${photoErrors.join("; ")}`);
  }
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const token = required("TELEGRAM_BOT_TOKEN");
    const redis = Redis.fromEnv();
    const results: Array<{ source: string; checked?: number; inWindow?: number; forwarded?: number; alreadySent?: number; skippedUnsupported?: number; latestPostId?: number; message?: string }> = [];
    const windowStart = Date.now() - 24 * 60 * 60 * 1000;

    for (const source of SOURCES) {
      const cursorKey = `teleshift:${source}:last_post_id`;
      const posts = await getLatestPosts(source);

      if (!posts.length) {
        results.push({ source, message: "No timestamped posts found on the public preview." });
        continue;
      }

      const latestId = posts[posts.length - 1].id;
      const inWindow = posts.filter((post) => post.publishedAt >= windowStart && post.publishedAt <= Date.now());
      let forwarded = 0;
      let alreadySent = 0;
      let skippedUnsupported = 0;

      for (const post of inWindow) {
        const sentKey = `teleshift:${source}:sent:${post.id}`;
        const wasSent = await redis.get<string>(sentKey);

        if (wasSent) {
          alreadySent++;
          continue;
        }

        if (!post.text && !post.photos.length) {
          await redis.set(sentKey, "unsupported");
          skippedUnsupported++;
          continue;
        }

        await forwardPost(token, source, post);
        await redis.set(sentKey, "1");
        forwarded++;
      }

      await redis.set(cursorKey, latestId);
      results.push({ source, checked: posts.length, inWindow: inWindow.length, forwarded, alreadySent, skippedUnsupported, latestPostId: latestId });
    }

    return NextResponse.json({
      ok: true,
      sources: results,
      totals: {
        forwarded: results.reduce((sum, item) => sum + (item.forwarded || 0), 0),
        alreadySent: results.reduce((sum, item) => sum + (item.alreadySent || 0), 0),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected sync error";
    console.error("TeleShift sync error:", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
