import { NextResponse } from "next/server";
import { Redis } from "@upstash/redis";
import * as cheerio from "cheerio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SOURCE = process.env.SOURCE_CHANNEL_USERNAME || "opportunity_alerts";
const TARGET = process.env.TELEGRAM_TARGET_CHAT_ID || "@ETHIO_STUDENTS_PAGE";
const CURSOR_KEY = `teleshift:${SOURCE}:last_post_id`;

type ChannelPost = { id: number; text: string; photos: string[] };

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

async function getLatestPosts(): Promise<ChannelPost[]> {
  const response = await fetch(`https://t.me/s/${encodeURIComponent(SOURCE)}`, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; TeleShift/1.0)" },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Source channel returned HTTP ${response.status}`);

  const $ = cheerio.load(await response.text());
  const posts: ChannelPost[] = [];

  $(".tgme_widget_message[data-post]").each((_, element) => {
    const post = $(element);
    const raw = String(post.attr("data-post") || "");
    const id = Number(raw.split("/").pop());
    const text = post.find(".tgme_widget_message_text").text().trim();
    const photos: string[] = [];

    post.find(".tgme_widget_message_photo_wrap").each((__, photoElement) => {
      const style = String($(photoElement).attr("style") || "");
      const match = style.match(/background-image\s*:\s*url\((['"]?)(.*?)\1\)/i);
      const url = match?.[2];
      if (url && /^https:\/\//i.test(url) && !photos.includes(url)) photos.push(url);
    });

    if (Number.isSafeInteger(id) && id > 0) posts.push({ id, text, photos });
  });

  return posts.sort((a, b) => a.id - b.id);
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

async function forwardPost(token: string, post: ChannelPost) {
  const sourceLink = `https://t.me/${SOURCE}/${post.id}`;
  const text = post.text ? `${post.text}\n\nSource: ${sourceLink}` : `Source: ${sourceLink}`;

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
          ...(caption ? { caption } : {}),
        });
      } else {
        await telegramCall(token, "sendMediaGroup", {
          chat_id: TARGET,
          media: chunk.map((photo, photoIndex) => ({
            type: "photo",
            media: photo,
            ...(index === 0 && photoIndex === 0 && caption ? { caption } : {}),
          })),
        });
      }
    }

    if (text.length > 1024) {
      await telegramCall(token, "sendMessage", {
        chat_id: TARGET,
        text,
        disable_web_page_preview: false,
      });
    }
    return;
  }

  if (post.text) {
    await telegramCall(token, "sendMessage", {
      chat_id: TARGET,
      text: text.length > 3900 ? `${text.slice(0, 3890)}…\n\nSource: ${sourceLink}` : text,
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
    const posts = await getLatestPosts();

    if (!posts.length) {
      return NextResponse.json({ ok: true, message: "No posts found on the source preview." });
    }

    const latestId = posts[posts.length - 1].id;
    const savedCursor = await redis.get<number>(CURSOR_KEY);

    if (savedCursor === null) {
      await redis.set(CURSOR_KEY, latestId);
      return NextResponse.json({
        ok: true,
        initialized: true,
        latestPostId: latestId,
        forwarded: 0,
        message: "Cursor initialized; existing posts were not copied.",
      });
    }

    const pending = posts.filter((post) => post.id > Number(savedCursor));
    let forwarded = 0;
    let skippedUnsupported = 0;

    for (const post of pending) {
      if (!post.text && !post.photos.length) {
        await redis.set(CURSOR_KEY, post.id);
        skippedUnsupported++;
        continue;
      }
      await forwardPost(token, post);
      await redis.set(CURSOR_KEY, post.id);
      forwarded++;
    }

    return NextResponse.json({
      ok: true,
      checked: posts.length,
      forwarded,
      skippedUnsupported,
      latestPostId: latestId,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected sync error";
    console.error("TeleShift sync error:", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
