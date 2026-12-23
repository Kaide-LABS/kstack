import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownToHtml } from "../src/markdown.js";

test("headings and paragraphs", () => {
  assert.equal(markdownToHtml("# Title\n\nsome *text*\nmore"), "<h1>Title</h1>\n<p>some <em>text</em>\nmore</p>");
  assert.equal(markdownToHtml("####### x"), "<p>####### x</p>");
  assert.equal(markdownToHtml(""), "");
});

test("lists", () => {
  assert.equal(markdownToHtml("- a\n- b\n1. c"), "<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n<ol>\n<li>c</li>\n</ol>");
});

test("inline: emphasis, code, links, escaping", () => {
  assert.equal(markdownToHtml("**b** _i_ snake_case_name"), "<p><strong>b</strong> <em>i</em> snake_case_name</p>");
  assert.equal(markdownToHtml("`a<b` `*x*`"), "<p><code>a&lt;b</code> <code>*x*</code></p>");
  assert.equal(markdownToHtml("[t](http://x/?a=1&b=2)"), '<p><a href="http://x/?a=1&amp;b=2">t</a></p>');
  assert.equal(markdownToHtml("[t](javascript:x)"), "<p>[t](javascript:x)</p>");
  assert.equal(markdownToHtml("<b>&"), "<p>&lt;b&gt;&amp;</p>");
  assert.equal(markdownToHtml("\\*no\\*"), "<p>*no*</p>");
});
