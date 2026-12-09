import assert from "node:assert/strict";
import test from "node:test";
import { formatNetflixChatMarkdown } from "../src/netflix-chat-markdown.mjs";

test("formats tutor paragraphs, emphasized Japanese and rōmaji, and both list styles", () => {
  const formatted = formatNetflixChatMarkdown([
    "You heard **hana ga saku** (花が咲く).",
    "",
    "* **hana** means *flower*.",
    "* **saku** means `bloom`.",
    "",
    "1. Read the line.",
    "2. Try saying it.",
  ].join("\n"));
  assert.match(formatted, /<p>You heard <strong>hana ga saku<\/strong> \(花が咲く\)\.<\/p>/u);
  assert.match(formatted, /<ul>\s*<li><strong>hana<\/strong> means <em>flower<\/em>\.<\/li>\s*<li><strong>saku<\/strong> means <code>bloom<\/code>\.<\/li>/u);
  assert.match(formatted, /<ol>\s*<li>Read the line\.<\/li>\s*<li>Try saying it\.<\/li>/u);
});

test("formats completed Markdown in a partial reply and tolerates an unfinished span", () => {
  assert.match(formatNetflixChatMarkdown("**hana** means **flo"), /<strong>hana<\/strong> means \*\*flo/u);
  assert.match(formatNetflixChatMarkdown("**hana** means **flower**"), /<strong>flower<\/strong>/u);
});

test("escapes raw HTML, keeps images inert, and allows only web links", () => {
  const formatted = formatNetflixChatMarkdown([
    "<img src=x onerror=alert(1)>",
    "",
    "**<svg/onload=alert(1)>** [unsafe](javascript:alert%281%29) ![photo](https://example.com/image.png)",
    "[source](https://example.com/page?q=1&b=2)",
  ].join("\n"));
  assert.match(formatted, /&lt;img src=x onerror=alert\(1\)&gt;/u);
  assert.match(formatted, /&lt;svg\/onload=alert\(1\)&gt;/u);
  assert.doesNotMatch(formatted, /<img|<svg|href="javascript:|image\.png/u);
  assert.match(formatted, /<a href="https:\/\/example\.com\/page\?q=1&amp;b=2" target="_blank" rel="noopener noreferrer">source<\/a>/u);
});
