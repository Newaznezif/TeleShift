import * as cheerio from "cheerio";

export type Entity = { type: string; offset: number; length: number; url?: string };
export type Content = { text: string; entities: Entity[] };
type HtmlNode = { type: string; name?: string; data?: string; attribs?: Record<string, string>; children?: HtmlNode[] };

export function cleanUnicode(value: string): string {
  return value.toWellFormed();
}

function safeUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : undefined;
  } catch { return undefined; }
}

function isSourceUrl(value: string, sources: readonly string[]): boolean {
  try {
    const url = new URL(value);
    const names = sources.map(s => s.replace(/^@/, "").toLowerCase());
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (url.protocol === "tg:" && host === "resolve") {
      return names.includes((url.searchParams.get("domain") || "").toLowerCase());
    }
    if (!["t.me", "telegram.me", "telegram.dog"].includes(host)) return false;
    const parts = url.pathname.split("/").filter(Boolean);
    const name = parts[0]?.toLowerCase() === "s" ? parts[1] : parts[0];
    return names.includes((name || "").toLowerCase());
  } catch { return false; }
}

// Remove source references after rendering so entity offsets stay aligned with the text.
function removeSourceReferences(text: string, entities: Entity[], sources: readonly string[]): Content & { offsets?: Uint32Array } {
  const names = sources.map(s => s.replace(/^@/, "")).filter(s => /^[a-zA-Z0-9_]+$/.test(s));
  if (!names.length) return { text, entities };
  const removed = new Uint8Array(text.length);
  const protectedUrls: Array<[number, number]> = [];
  const sourceRefs: Array<[number, number]> = [];
  const markSource = (start: number, end: number) => {
    removed.fill(1, start, end);
    sourceRefs.push([start, end]);
  };
  // An email address can contain a source username as its local part.
  for (const match of text.matchAll(/[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/g)) {
    protectedUrls.push([match.index, match.index + match[0].length]);
  }
  const urls = /(?:https?:\/\/|tg:\/\/|(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/)[^\s<>"']+/gi;
  for (const match of text.matchAll(urls)) {
    let raw = match[0].replace(/[.,!?;:)\]}]+$/, "");
    if (/^(?:tg:|(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/)/i.test(raw)) {
      raw = raw.split(/[\p{Extended_Pictographic}\uFE0F]/u)[0];
    }
    const start = match.index;
    const url = /^(?:https?:|tg:)/i.test(raw) ? raw : "https://" + raw;
    if (isSourceUrl(url, names)) markSource(start, start + raw.length);
    else protectedUrls.push([start, start + raw.length]);
  }
  const normalized = new Set(names.map(s => s.toLowerCase().replace(/_/g, "")));
  if (normalized.has("aueuunembasseyevnts")) normalized.add("aueuunembassyevents");
  for (const match of text.matchAll(/#([a-zA-Z0-9_]+)(?:📣|📢|🔔)\uFE0F?|#([a-zA-Z0-9_]+)/gu)) {
    const name = (match[1] || match[2]).toLowerCase().replace(/_/g, "");
    if (normalized.has(name) && !protectedUrls.some(([a, b]) => match.index >= a && match.index < b)) {
      markSource(match.index, match.index + match[0].length);
    }
  }
  const refs = new RegExp("(?:@|(?<![a-zA-Z0-9_]))(?:" + names.join("|") + ")(?![a-zA-Z0-9_])(?:/\\d+)?", "gi");
  for (const match of text.matchAll(refs)) {
    const start = match.index;
    if (!protectedUrls.some(([a, b]) => start >= a && start < b)) markSource(start, start + match[0].length);
  }
  // Only remove promotional wording tied to a source reference, or the explicit
  // source slogan. Nearby application instructions and other hashtags remain.
  const slogan = /(?:🙏\uFE0F?\s*)?\bfollow\s+us[\s\p{Extended_Pictographic}\uFE0F]*for\s+more\s+opportunities\b[!:.]?/giu;
  for (const match of text.matchAll(slogan)) removed.fill(1, match.index, match.index + match[0].length);
  const promo = /^(?:follow(?:\s+us)?(?:\s+for\s+more\s+opportunities)?|more\s+opportunities|join\s+us(?:\s+today\s+and\s+never\s+miss\s+an\s+opportunity)?)$/iu;
  for (const e of entities) {
    if (!e.url || !isSourceUrl(e.url, names)) continue;
    const label = text.slice(e.offset, e.offset + e.length).trim().replace(/[:!.\s]+$/, "");
    if (promo.test(label)) removed.fill(1, e.offset, e.offset + e.length);
    sourceRefs.push([e.offset, e.offset + e.length]);
  }
  for (const [start, end] of sourceRefs) {
    const before = text.slice(Math.max(0, start - 120), start);
    const prefix = before.match(/(?:[👉📢📣🙏👇🔔💫]\uFE0F?\s*)?\b(?:follow(?:\s+us)?(?:[\s\p{Extended_Pictographic}\uFE0F]*for\s+more\s+opportunities)?|more\s+opportunities|join\s+us(?:\s+today\s+and\s+never\s+miss\s+an\s+opportunity)?)\s*[:：]?\s*[\s\p{Extended_Pictographic}\uFE0F]*$/iu);
    if (prefix?.index !== undefined) removed.fill(1, start - before.length + prefix.index, start);
    // A source hashtag or username can be followed immediately by a promo slogan.
    const after = text.slice(end, end + 100).match(/^[\s\p{Extended_Pictographic}\uFE0F]*\bfollow\s+us[\s\p{Extended_Pictographic}\uFE0F]*for\s+more\s+opportunities\b[!:.]?/iu);
    if (after) removed.fill(1, end, end + after[0].length);
  }
  // Discard empty promotion-only lines, without removing adjacent content.
  for (const line of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const start = line.index;
    const end = start + line[0].length;
    if (!removed.subarray(start, end).some(Boolean)) continue;
    let visible = "";
    for (let i = start; i < end; i++) if (!removed[i]) visible += text[i];
    if (/^[\s:：,.;!|·•–—\-👉📢📣🙏👇🔔💫\uFE0F]*$/u.test(visible)) removed.fill(1, start, end);
  }
  const offsets = new Uint32Array(text.length + 1);
  let result = "";
  for (let i = 0; i < text.length; i++) {
    offsets[i] = result.length;
    if (!removed[i]) result += text[i];
  }
  offsets[text.length] = result.length;
  const adjusted = entities.flatMap(e => {
    if (e.url && isSourceUrl(e.url, names)) return [];
    const offset = offsets[e.offset];
    const length = offsets[e.offset + e.length] - offset;
    return length ? [{ ...e, offset, length }] : [];
  });
  return { text: result, entities: adjusted, offsets };
}

export function formatContent(html: string, sources: readonly string[] = []): Content {
  const $ = cheerio.load(html, null, false);
  let text = "";
  const entities: Entity[] = [];
  const append = (value: string) => { text += cleanUnicode(value); };
  const newline = () => { if (text && !text.endsWith("\n")) append("\n"); };
  const styles: Record<string, string> = {
    b: "bold", strong: "bold", i: "italic", em: "italic", u: "underline",
    ins: "underline", s: "strikethrough", strike: "strikethrough", del: "strikethrough",
    code: "code", pre: "pre", blockquote: "blockquote"
  };
  function visit(node: HtmlNode) {
    if (node.type === "text") { append(node.data || ""); return; }
    const tag = (node.name || "").toLowerCase();
    if (["script", "style"].includes(tag)) return;
    if (tag === "br") { append("\n"); return; }
    const block = ["p", "div"].includes(tag);
    if (block) newline();
    const start = text.length;
    for (const child of node.children || []) visit(child);
    const length = text.length - start;
    const spoiler = tag === "tg-spoiler" ||
      (tag === "span" && (node.attribs?.class || "").split(/\s+/).includes("tg-spoiler"));
    const type = spoiler ? "spoiler" : styles[tag];
    const href = node.attribs?.href || "";
    const url = tag === "a" ? safeUrl(href) || (isSourceUrl(href, sources) ? href : undefined) : undefined;
    if (length && type) entities.push({ type, offset: start, length });
    if (length && url) entities.push({ type: "text_link", offset: start, length, url });
    if (block) newline();
  }
  for (const node of $.root().contents().toArray()) visit(node as unknown as HtmlNode);
  const cleaned = removeSourceReferences(text, entities, sources);
  text = cleaned.text.trimEnd();
  const end = text.length;
  const bounded = cleaned.entities.filter(e => e.offset < end).map(e => ({ ...e, length: Math.min(e.length, end - e.offset) }));
  if (text) text += "\n\n";
  const offset = text.length;
  text += "📢 Follow @ETHIO_STUDENTS_PAGE";
  bounded.push({ type: "text_link", offset, length: text.length - offset, url: "https://t.me/ETHIO_STUDENTS_PAGE" });
  return { text, entities: bounded.sort((a, b) => a.offset - b.offset || b.length - a.length) };
}

export function captionForPhoto(content: Content, index: number, textDelivered: boolean): Content | undefined {
  return !textDelivered && index === 0 && Array.from(content.text).length <= 1024 ? content : undefined;
}

// Keep the original chunk boundaries when resuming a partially delivered text.
// Removing source references before splitting would shift existing Redis chunk indices.
export function splitForwardContent(html: string, sources: readonly string[]): Content[] {
  const original = formatContent(html);
  const cleaned = removeSourceReferences(original.text, original.entities, sources);
  let position = 0;
  return splitContent(original).map(chunk => {
    const start = cleaned.offsets?.[position] ?? position;
    position += chunk.text.length;
    const end = cleaned.offsets?.[position] ?? position;
    return {
      text: cleaned.text.slice(start, end),
      entities: cleaned.entities.flatMap(e => {
        const left = Math.max(start, e.offset);
        const right = Math.min(end, e.offset + e.length);
        return right > left ? [{ ...e, offset: left - start, length: right - left }] : [];
      })
    };
  });
}

// Telegram entity offsets and limits use UTF-16 units. Keep surrogate pairs intact.
export function splitContent(content: Content, limit = 4096): Content[] {
  const chunks: Content[] = [];
  for (let start = 0; start < content.text.length;) {
    let end = Math.min(start + limit, content.text.length);
    if (end < content.text.length && /[\uD800-\uDBFF]/.test(content.text[end - 1])) end--;
    const entities = content.entities.flatMap(e => {
      const left = Math.max(start, e.offset);
      const right = Math.min(end, e.offset + e.length);
      return right > left ? [{ ...e, offset: left - start, length: right - left }] : [];
    });
    chunks.push({ text: content.text.slice(start, end), entities });
    start = end;
  }
  return chunks;
}

