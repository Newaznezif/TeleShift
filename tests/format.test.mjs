import test from "node:test";
import assert from "node:assert/strict";
import { captionForPhoto, formatContent, splitContent, splitForwardContent, cleanUnicode } from "../src/format.ts";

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

test("removes source URLs, usernames and source link entities while retaining external links", () => {
  const sources = ["opportunity_alerts", "AUEUUNembasseyevnts"];
  const c = formatContent(
    '<b>News</b> @Opportunity_Alerts https://t.me/s/opportunity_alerts/123?single ' +
    'telegram.me/AUEUUNembasseyevnts/456 AUEUUNembasseyevnts ' +
    '<a href="https://t.me/opportunity_alerts/123">Original</a> ' +
    '<a href="https://example.org/apply"><i>Apply</i></a>', sources);
  assert.doesNotMatch(c.text, /opportunity_alerts|AUEUUNembasseyevnts|telegram\.me/i);
  assert.deepEqual(c.entities.filter(e => e.type === "text_link").map(e => e.url),
    ["https://example.org/apply", "https://t.me/ETHIO_STUDENTS_PAGE"]);
  const italic = c.entities.find(e => e.type === "italic");
  assert.equal(c.text.slice(italic.offset, italic.offset + italic.length), "Apply");
  assert.ok(c.text.endsWith("📢 Follow @ETHIO_STUDENTS_PAGE"));
});

test("removes visible source links even inside formatting without shifting other entities", () => {
  const c = formatContent('<b>@opportunity_alerts</b> <u>Deadline</u> ' +
    '<a href="tg://resolve?domain=opportunity_alerts">View</a> t.me/opportunity_alerts/42',
    ["opportunity_alerts"]);
  assert.doesNotMatch(c.text, /opportunity_alerts|t\.me\/opportunity/i);
  const underline = c.entities.find(e => e.type === "underline");
  assert.equal(c.text.slice(underline.offset, underline.offset + underline.length), "Deadline");
  assert.equal(c.entities.filter(e => e.type === "text_link").length, 1);
});

test("caption includes footer at the limit and falls back without truncating", () => {
  const footerLength = Array.from(formatContent("").text).length;
  const fits = formatContent("📢".repeat(1024 - footerLength - 2));
  const exceeds = formatContent("📢".repeat(1024 - footerLength - 1));
  assert.equal(Array.from(fits.text).length, 1024);
  assert.equal(captionForPhoto(fits, 0, false), fits);
  assert.equal(captionForPhoto(exceeds, 0, false), undefined);
  assert.equal(captionForPhoto(fits, 1, false), undefined);
  assert.equal(captionForPhoto(fits, 0, true), undefined);
  assert.equal(splitContent(exceeds).map(c => c.text).join(""), exceeds.text);
});

test("retains legacy chunk indices when removing source links across a retry boundary", () => {
  const prefix = "x".repeat(4090) + " ";
  const chunks = splitForwardContent(prefix + 'https://t.me/opportunity_alerts/123 <b>Tail</b>', ["opportunity_alerts"]);
  assert.equal(chunks[0].text, prefix);
  assert.doesNotMatch(chunks.map(c => c.text).join(""), /t\.me\/opportunity_alerts/);
  assert.ok(chunks[1].text.includes("Tail"));
  assert.ok(chunks[1].entities.some(e => e.type === "bold" &&
    chunks[1].text.slice(e.offset, e.offset + e.length) === "Tail"));
});

test("removes source promotions without removing adjacent opportunity content", () => {
  const c = formatContent(
    '#Opportunity_Alerts📣🚀 Research fellowship #Research<br>' +
    'Apply: <a href="https://example.org/apply">https://example.org/apply</a><br>' +
    'Contact: opportunity_alerts@example.org<br>' +
    '🙏Follow us👇for more opportunities@opportunity_alerts<br>' +
    '👉 More opportunities: https://t.me/AUEUUNembasseyevnts<br>' +
    '#AUEUUNEmbassyEvents📣 Scholarships #Ethiopia',
    ["opportunity_alerts", "AUEUUNembasseyevnts"]);
  assert.ok(c.text.includes("🚀 Research fellowship #Research"));
  assert.ok(c.text.includes("https://example.org/apply"));
  assert.ok(c.text.includes("opportunity_alerts@example.org"));
  assert.ok(c.text.includes(" Scholarships #Ethiopia"));
  assert.doesNotMatch(c.text, /Follow us|More opportunities|Opportunity_Alerts📣|AUEUUNEmbassyEvents|AUEUUNembasseyevnts/i);
  assert.ok(c.text.endsWith("📢 Follow @ETHIO_STUDENTS_PAGE"));
  assert.equal(c.entities.at(-1).url, "https://t.me/ETHIO_STUDENTS_PAGE");
});

test("removes source-linked slogans while preserving external URLs and unrelated hashtags", () => {
  const c = formatContent(
    '<b>Application deadline: Monday</b><br>' +
    '<a href="https://t.me/AUEUUNembasseyevnts">Follow for more opportunities</a><br>' +
    'Follow for more opportunities: https://t.me/AUEUUNembasseyevnts<br>' +
    'Read <a href="https://example.org/#Opportunity_Alerts">the guide</a> #UNJobs',
    ["opportunity_alerts", "AUEUUNembasseyevnts"]);
  assert.doesNotMatch(c.text, /Follow for more opportunities|t\.me\/AUEUUNembasseyevnts/i);
  assert.ok(c.text.includes("Application deadline: Monday"));
  assert.ok(c.text.includes("#UNJobs"));
  assert.ok(c.entities.some(e => e.url === "https://example.org/#Opportunity_Alerts"));
  const bold = c.entities.find(e => e.type === "bold");
  assert.equal(c.text.slice(bold.offset, bold.offset + bold.length), "Application deadline: Monday");
});

test("preserves Telegram spoilers and other formatting through cleanup", () => {
  const c = formatContent(
    '<p><b>Title</b><br><tg-spoiler>Hidden</tg-spoiler></p>' +
    '<p><span class="tg-spoiler">Secret</span> <u>Underlined</u> ' +
    '<i>Italic</i> <s>Strike</s> <code>Code</code> ' +
    '<a href="https://example.org/apply">Apply</a> @opportunity_alerts</p>',
    ["opportunity_alerts"]);
  const spans = type => c.entities.filter(e => e.type === type)
    .map(e => c.text.slice(e.offset, e.offset + e.length));
  assert.deepEqual(spans("spoiler"), ["Hidden", "Secret"]);
  assert.deepEqual(spans("bold"), ["Title"]);
  assert.deepEqual(spans("underline"), ["Underlined"]);
  assert.deepEqual(spans("italic"), ["Italic"]);
  assert.deepEqual(spans("strikethrough"), ["Strike"]);
  assert.deepEqual(spans("code"), ["Code"]);
  assert.ok(c.text.includes("Title\nHidden\nSecret"));
  assert.ok(c.entities.some(e => e.url === "https://example.org/apply"));
});

