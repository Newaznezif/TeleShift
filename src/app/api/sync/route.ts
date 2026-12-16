import { NextResponse } from "next/server";
import { Redis } from "@upstash/redis";
import * as cheerio from "cheerio";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const SOURCE = process.env.SOURCE_CHANNEL_USERNAME || "opportunity_alerts";
const TARGET = process.env.TELEGRAM_TARGET_CHAT_ID || "@ETHIO_STUDENTS_PAGE";
const CURSOR_KEY = `teleshift:${SOURCE}:last_post_id`;
type ChannelPost = { id: number; text: string };
function required(name: string): string { const value = process.env[name]; if (!value) throw new Error(`Missing environment variable: ${name}`); return value; }
async function getLatestPosts(): Promise<ChannelPost[]> {
 const response = await fetch(`https://t.me/s/${encodeURIComponent(SOURCE)}`, { headers: { "user-agent": "Mozilla/5.0 (compatible; TeleShift/1.0)" }, cache: "no-store", signal: AbortSignal.timeout(15000) });
 if (!response.ok) throw new Error(`Source channel returned HTTP ${response.status}`);
 const $ = cheerio.load(await response.text()); const posts: ChannelPost[] = [];
 $(".tgme_widget_message[data-post]").each((_, element) => { const post = $(element); const raw = String(post.attr("data-post") || ""); const id = Number(raw.split("/").pop()); const text = post.find(".tgme_widget_message_text").text().trim(); if (Number.isSafeInteger(id) && id > 0) posts.push({ id, text }); });
 return posts.sort((a,b) => a.id-b.id);
}
async function sendTelegramMessage(token: string, text: string, postId: number) {
 const safeText = text.length > 3900 ? `${text.slice(0,3890)}…` : text;
 const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({chat_id:TARGET,text:`${safeText}\n\nSource: https://t.me/${SOURCE}/${postId}`,disable_web_page_preview:false}), signal:AbortSignal.timeout(15000) });
 const result = await response.json(); if (!response.ok || !result.ok) throw new Error(`Telegram send failed: ${result.description || response.status}`);
}
export async function GET(request: Request) {
 const secret = process.env.CRON_SECRET; if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ok:false,error:"Unauthorized"},{status:401});
 try {
  const token = required("TELEGRAM_BOT_TOKEN"); const redis = Redis.fromEnv(); const posts = await getLatestPosts();
  if (!posts.length) return NextResponse.json({ok:true,message:"No posts found on the source preview."});
  const latestId = posts[posts.length-1].id; const savedCursor = await redis.get<number>(CURSOR_KEY);
  if (savedCursor === null) { await redis.set(CURSOR_KEY,latestId); return NextResponse.json({ok:true,initialized:true,latestPostId:latestId,forwarded:0,message:"Cursor initialized; existing posts were not copied."}); }
  const pending = posts.filter(post => post.id > Number(savedCursor)); let forwarded=0; let skipped=0;
  for (const post of pending) { if (!post.text) { await redis.set(CURSOR_KEY,post.id); skipped++; continue; } await sendTelegramMessage(token,post.text,post.id); await redis.set(CURSOR_KEY,post.id); forwarded++; }
  return NextResponse.json({ok:true,checked:posts.length,forwarded,skippedWithoutText:skipped,latestPostId:latestId});
 } catch(error) { const message=error instanceof Error?error.message:"Unexpected sync error"; console.error("TeleShift sync error:",message); return NextResponse.json({ok:false,error:message},{status:500}); }
}
