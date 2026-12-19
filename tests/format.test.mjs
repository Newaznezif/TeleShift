import test from "node:test";
import assert from "node:assert/strict";
import { formatContent, splitContent, cleanUnicode } from "../src/format.ts";

test("preserves formatting, links and line breaks with a clickable footer", () => {
  const c = formatContent('<b>News</b><br><i>Second</i> <u>line</u> <a href="https://example.org/">link</a>');
  assert.equal(c.text, "News\nSecond line link\n\n📢 Follow @ETHIO_STUDENTS_PAGE");
  assert.deepEqual(c.entities.map(e => e.type), ["bold", "italic", "underline", "text_link", "text_link"]);
  assert.equal(c.entities.at(-1).url, "https://t.me/ETHIO_STUDENTS_PAGE");
});

test("rejects unsafe links and replaces invalid Unicode", () => {
  assert.equal(cleanUnicode("\ud800x"), "\ufffdx");
  const c = formatContent('<a href="javascript:alert(1)">click</a>');
  assert.equal(c.entities.length, 1);
});

test("splits long messages without losing text or breaking surrogate pairs", () => {
  const c = formatContent("<b>" + "x".repeat(4095) + "📢" + "y".repeat(4500) + "</b>");
  const chunks = splitContent(c);
  assert.equal(chunks.map(x => x.text).join(""), c.text);
  assert.ok(chunks.every(x => x.text.length <= 4096 && x.text.isWellFormed()));
  assert.ok(chunks.every(x => x.entities.every(e => e.offset + e.length <= x.text.length)));
});

