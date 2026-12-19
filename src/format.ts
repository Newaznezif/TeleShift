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

export function formatContent(html: string): Content {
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
    const type = styles[tag];
    const url = tag === "a" ? safeUrl(node.attribs?.href || "") : undefined;
    if (length && type) entities.push({ type, offset: start, length });
    if (length && url) entities.push({ type: "text_link", offset: start, length, url });
    if (block) newline();
  }
  for (const node of $.root().contents().toArray()) visit(node as unknown as HtmlNode);
  text = text.trimEnd();
  const end = text.length;
  const bounded = entities.filter(e => e.offset < end).map(e => ({ ...e, length: Math.min(e.length, end - e.offset) }));
  if (text) text += "\n\n";
  const offset = text.length;
  text += "📢 Follow @ETHIO_STUDENTS_PAGE";
  bounded.push({ type: "text_link", offset, length: text.length - offset, url: "https://t.me/ETHIO_STUDENTS_PAGE" });
  return { text, entities: bounded.sort((a, b) => a.offset - b.offset || b.length - a.length) };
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

