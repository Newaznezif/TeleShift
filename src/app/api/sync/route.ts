import { NextResponse } from "next/server";
import { Redis } from "@upstash/redis";
import * as cheerio from "cheerio";
import { captionForPhoto, formatContent, splitForwardContent, type Content } from "@/format";
import { randomUUID, timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SOURCES = [...new Set((process.env.SOURCE_CHANNEL_USERNAMES ||
  ((process.env.SOURCE_CHANNEL_USERNAME || "opportunity_alerts") + ",AUEUUNembasseyevnts"))
  .split(",").map(s => s.trim().replace(/^@/, "")).filter(Boolean))];
const TARGET = process.env.TELEGRAM_TARGET_CHAT_ID || "@ETHIO_STUDENTS_PAGE";
type Post = { id: number; html: string; photos: string[] };
class BudgetExceeded extends Error {}
function checkBudget(deadline: number) {
  if (Date.now() >= deadline - 1500) throw new BudgetExceeded("Sync time budget exhausted");
}
class TelegramRejected extends Error {
  constructor(message: string, public retryAfter?: number) { super(message); }
}

async function reserveSend(redis: Redis) {
  const cooldown = await redis.get<number>("teleshift:telegram:cooldown");
  if (cooldown) throw new Error("Telegram rate limit cooldown active; retry on next sync");
  const until = Date.now() + 5000;
  while (!(await redis.set("teleshift:telegram:pace", "1", { nx: true, px: 1200 }))) {
    if (Date.now() >= until) throw new Error("Telegram send pacing busy; retry on next sync");
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

async function componentSent(redis: Redis, key: string): Promise<boolean> {
  const value = await redis.get<string>(key);
  if (value === "pending") throw new Error("Delivery outcome requires reconciliation for " + key);
  return Boolean(value);
}

async function deliver(redis: Redis, key: string, send: () => Promise<void>, deadline: number, extra?: string) {
  checkBudget(deadline);
  await reserveSend(redis);
  checkBudget(deadline);
  await redis.set(key, "pending");
  try { await send(); }
  catch (error) {
    if (error instanceof TelegramRejected) {
      if (error.retryAfter) await redis.set("teleshift:telegram:cooldown", "1", { ex: error.retryAfter });
      await redis.del(key);
    }
    throw error;
  }
  await redis.mset(extra ? { [key]: "1", [extra]: "1" } : { [key]: "1" });
}

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const actual = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from("Bearer " + secret);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function getPosts(source: string, cursor: number | null, deadline: number): Promise<Post[]> {
  if (!/^[a-zA-Z0-9_]+$/.test(source)) throw new Error("Invalid source username");
  const posts = new Map<number, Post>();
  let before: number | undefined;
  for (let page = 0; page < 20; page++) {
    checkBudget(deadline);
    const url = new URL("https://t.me/s/" + source);
    if (before) url.searchParams.set("before", String(before));
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(Math.max(1, Math.min(12000, deadline - Date.now()))),
      headers: { "user-agent": "Mozilla/5.0 (compatible; TeleShift/1.0)" } });
    if (!response.ok) throw new Error("Source HTTP " + response.status);
    const $ = cheerio.load(await response.text());
    let oldest = Infinity;
    $(".tgme_widget_message[data-post]").each((_, element) => {
      const node = $(element);
      const match = String(node.attr("data-post") || "").match(/^([^/]+)\/(\d+)$/);
      if (!match || match[1].toLowerCase() !== source.toLowerCase()) return;
      const id = Number(match[2]);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      oldest = Math.min(oldest, id);
      if (cursor !== null && id <= cursor) return;
      const html = node.find(".tgme_widget_message_text").first().html() || "";
      const photos: string[] = [];
      node.find(".tgme_widget_message_photo_wrap").each((__, photo) => {
        const style = $(photo).attr("style") || "";
        const image = style.match(/background-image\s*:\s*url\((['"]?)(.*?)\1\)/i)?.[2];
        if (image && /^https:\/\/[^/]+/i.test(image) && !photos.includes(image)) photos.push(image);
      });
      posts.set(id, { id, html, photos });
    });
    if (!Number.isFinite(oldest)) throw new Error("No identifiable posts in public preview");
    if (cursor === null || oldest <= cursor) return [...posts.values()].sort((a,b) => a.id-b.id);
    if (before !== undefined && oldest >= before) throw new Error("Source pagination stalled");
    before = oldest;
  }
  throw new Error("Source pagination limit reached; cursor retained");
}

async function telegram(token: string, method: string, body: object | FormData, deadline: number) {
  let response: Response;
  try {
    response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
      method: "POST", ...(body instanceof FormData ? { body } : {
        headers: { "content-type": "application/json" }, body: JSON.stringify(body)
      }), signal: AbortSignal.timeout(Math.max(1, Math.min(20000, deadline - Date.now() - 500)))
    });
  } catch { throw new Error("Telegram " + method + " network failure; delivery outcome may be unknown"); }
  const result = await response.json() as { ok: boolean; description?: string; parameters?: { retry_after?: number } };
  if (!response.ok || !result.ok) throw new TelegramRejected("Telegram " + method + ": " + (result.description || response.status),
    response.status === 429 && Number.isSafeInteger(result.parameters?.retry_after) && (result.parameters?.retry_after || 0) > 0
      ? result.parameters?.retry_after : undefined);
}

async function preparePhoto(url: string, caption?: Content): Promise<FormData> {
  const response = await fetch(url, { cache: "no-store", headers: { referer: "https://t.me/" }, signal: AbortSignal.timeout(15000) });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) throw new Error("Source photo unavailable");
  const blob = await response.blob();
  if (!blob.size || blob.size > 10 * 1024 * 1024) throw new Error("Photo exceeds Telegram size limit or is empty");
  const form = new FormData();
  form.append("chat_id", TARGET);
  form.append("photo", blob, "photo.jpg");
  if (caption) {
    form.append("caption", caption.text);
    form.append("caption_entities", JSON.stringify(caption.entities));
  }
  return form;
}

async function forward(token: string, source: string, post: Post, redis: Redis, deadline: number) {
  const base = "teleshift:" + source + ":sent:" + post.id;
  const textKey = base + ":text";
  const content = formatContent(post.html, SOURCES);
  let textDone = await componentSent(redis, textKey);
  for (const [index, url] of post.photos.entries()) {
    checkBudget(deadline);
    const key = base + ":photo:" + index;
    if (await componentSent(redis, key)) continue;
    const caption = captionForPhoto(content, index, textDone);
    const form = await preparePhoto(url, caption);
    await deliver(redis, key, () => telegram(token, "sendPhoto", form, deadline), deadline, caption ? textKey : undefined);
    if (caption) textDone = true;
  }
  if (!textDone) {
    const chunks = splitForwardContent(post.html, SOURCES);
    for (const [index, chunk] of chunks.entries()) {
      const key = base + ":text:chunk:" + index;
      if (await componentSent(redis, key)) continue;
      if (!chunk.text.trim()) { await redis.set(key, "1"); continue; }
      await deliver(redis, key, () => telegram(token, "sendMessage", { chat_id: TARGET, text: chunk.text, entities: chunk.entities }, deadline), deadline);
    }
    await redis.set(textKey, "1");
  }
  await redis.set(base, "1");
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return NextResponse.json({ ok: false, error: "Missing bot token" }, { status: 500 });
  const redis = Redis.fromEnv();
  const runDeadline = Date.now() + 38000;
  const results: Array<Record<string, unknown>> = [];
  for (const source of SOURCES) {
    const deadline = Math.min(runDeadline, Date.now() + 18000);
    const lock = "teleshift:" + source + ":sync_lock";
    const owner = randomUUID();
    let acquired = false;
    let forwarded = 0;
    let alreadySent = 0;
    let unsupported = 0;
    try {
      acquired = Boolean(await redis.set(lock, owner, { nx: true, ex: 120 }));
      if (!acquired) { results.push({ source, busy: true }); continue; }
      const cursorKey = "teleshift:" + source + ":last_post_id";
      const raw = await redis.get<number | string>(cursorKey);
      const cursor = raw === null ? null : Number(raw);
      if (cursor !== null && (!Number.isSafeInteger(cursor) || cursor <= 0)) throw new Error("Invalid stored cursor");
      const posts = await getPosts(source, cursor, deadline);
      if (cursor === null) {
        const latest = posts[posts.length - 1].id;
        await redis.set(cursorKey, latest);
        results.push({ source, initialized: true, cursor: latest });
        continue;
      }
      for (const post of posts) {
        checkBudget(deadline);
        const base = "teleshift:" + source + ":sent:" + post.id;
        if (await redis.get(base)) alreadySent++;
        else if (!post.html && !post.photos.length) {
          await redis.set(base, "unsupported");
          unsupported++;
        } else {
          await forward(token, source, post, redis, deadline);
          forwarded++;
          console.info("TeleShift delivered", source, post.id);
        }
        await redis.set(cursorKey, post.id);
      }
      results.push({ source, forwarded, alreadySent, unsupported });
    } catch (error) {
      if (error instanceof BudgetExceeded) {
        results.push({ source, deferred: true, forwarded, alreadySent, unsupported });
        continue;
      }
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("TeleShift source failed", source, message);
      results.push({ source, error: message });
    } finally {
      if (acquired) {
        try {
          await redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", [lock], [owner]);
        } catch { console.error("TeleShift lock release failed", source); }
      }
    }
  }
  const ok = results.every(r => !r.error && !r.busy);
  return NextResponse.json({ ok, sources: results }, { status: ok ? 200 : 503 });
}
