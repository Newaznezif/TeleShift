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
      const text = post.find(".tgme_widget_message_text").text().trim();
      const datetime = post.find("time").attr("datetime");
      const publishedAt = datetime ? Date.parse(datetime) : NaN;
      const photos: string[] = [];

      post.find(".tgme_widget_message_photo_wrap").each((__, photoElement) => {
        const style = String($(photoElement).attr("style") || "");
        const match = style.match(/background-image\\s*:\\s*url\\((['"]?)(.*?)\\1\\)/i);
        const photoUrl = match?.[2];
        if (photoUrl && /^https:\\/\\//i.test(photoUrl) && !photos.includes(photoUrl)) photos.push(photoUrl);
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatPostText(value: string, source: string): string {
  const destinationUsername = TARGET.startsWith("@") ? TARGET.slice(1) : "";
  let formatted = escapeHtml(value);

  if (destinationUsername) {
    formatted = formatted.replace(new RegExp("@" + source, "gi"), "t.me/" + destinationUsername);
  }

  formatted = formatted.replace(/https?:\/\/[^\s]+/gi, (match) => {
    const trailing = match.match(/[),.!?;:]+$/)?.[0] || "";
    const url = trailing ? match.slice(0, -trailing.length) : match;
    return '<a href="' + url + '">' + url + "</a>" + trailing;
  });

  const reminder = "If this isn't for you, please share it with others who might be interested.";
  const escapedReminder = escapeHtml(reminder);
  formatted = formatted.split(escapedReminder).join("<b>" + escapedReminder + "</b>");
  return formatted;
}

async function forwardPost(token: string, source: string, post: ChannelPost) {
  const text = post.text ? formatPostText(post.text, source) : "";

  if (post.photos.length) {
    const chunks: string[][] = [];
    for (let i = 0; i < post.photos.length; i += 10) chunks.push(post.photos.slice(i, i + 10));

    for (let index = 0; index < chunks.length; index++) {
      const chunk = chunks[index];
      const caption = index === 0 && text.length <= 1024 ? text : undefined;

      if (chunk.length === 1) {
        await telegramCall(token, "sendPhoto", {
          chat_id: TARGET,
          photo: chunk[0],
          ...(caption ? { caption, parse_mode: "HTML" } : {}),
        });
      } else {
        await telegramCall(token, "sendMediaGroup", {
          chat_id: TARGET,
          media: chunk.map((photo, photoIndex) => ({
            type: "photo",
            media: photo,
            ...(index === 0 && photoIndex === 0 && caption ? { caption, parse_mode: "HTML" } : {}),
          })),
        });
      }
    }

    if (text.length > 1024) {
      await telegramCall(token, "sendMessage", {
        chat_id: TARGET,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: false,
      });
    }
    return;
  }

  if (post.text) {
    await telegramCall(token, "sendMessage", {
      chat_id: TARGET,
      text: text.length > 3900 ? text.slice(0, 3890) + "…" : text,
      parse_mode: "HTML",
      disable_web_page_preview: false,
    });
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
