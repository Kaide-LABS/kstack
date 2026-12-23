// A small Markdown to HTML converter. Imports nothing.

const ESCAPABLE = "\\`*_[]()#";
const UNSAFE_URL = /^\s*(javascript|data|vbscript):/i;

function escapeText(s) {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeAttr(s) {
  return escapeText(s).replaceAll('"', "&quot;");
}

const isSpace = (c) => c === undefined || /\s/.test(c);
const isWord = (c) => c !== undefined && /[A-Za-z0-9]/.test(c);

/** The index of the closing marker for an emphasis opened at `from` (the first character after the opening marker), or -1. */
function findClose(s, from, marker) {
  for (let j = from; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") j++;
    else if (c === "`") {
      const end = s.indexOf("`", j + 1);
      if (end !== -1) j = end;
    } else if (s.startsWith(marker, j)) {
      if (marker.length === 1 && s[j + 1] === marker) {
        j++; // part of a doubled marker: skip both
        continue;
      }
      return j;
    }
  }
  return -1;
}

function inline(s) {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length && ESCAPABLE.includes(s[i + 1])) {
      out += escapeText(s[i + 1]);
      i += 2;
    } else if (c === "`") {
      const end = s.indexOf("`", i + 1);
      if (end === i + 1) {
        out += "``";
        i += 2;
      } else if (end > i + 1) {
        out += `<code>${escapeText(s.slice(i + 1, end))}</code>`;
        i = end + 1;
      } else {
        out += "`";
        i++;
      }
    } else if (c === "[") {
      const m = /^\[([^\]]*)\]\(([^\s()]+)\)/.exec(s.slice(i));
      if (m === null) {
        out += "[";
        i++;
      } else {
        out += UNSAFE_URL.test(m[2]) ? escapeText(m[0]) : `<a href="${escapeAttr(m[2])}">${inline(m[1])}</a>`;
        i += m[0].length;
      }
    } else if (c === "*" || c === "_") {
      const marker = c === "*" && s[i + 1] === "*" ? "**" : c;
      const start = i + marker.length;
      const close = findClose(s, start, marker);
      const body = close === -1 ? "" : s.slice(start, close);
      const wordOk = c === "*" || (!isWord(s[i - 1]) && !isWord(s[close + 1]));
      if (close === -1 || body === "" || /^\s|\s$/.test(body) || !wordOk) {
        out += marker;
        i += marker.length;
      } else {
        const tag = marker === "**" ? "strong" : "em";
        out += `<${tag}>${inline(body)}</${tag}>`;
        i = close + marker.length;
      }
    } else {
      out += escapeText(c);
      i++;
    }
  }
  return out;
}

const HEADING = /^(#{1,6}) +(.*)$/;
const BULLET = /^[-*] +(.*)$/;
const NUMBERED = /^\d+\. +(.*)$/;

/** markdownToHtml(source) */
export function markdownToHtml(source) {
  if (typeof source !== "string") throw new TypeError("source must be a string");
  const lines = source.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n").map((l) => l.trimEnd());
  const blocks = [];
  let para = [];
  let list = null; // { tag, items }
  const flushPara = () => {
    if (para.length > 0) blocks.push(`<p>${inline(para.join("\n"))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list !== null) blocks.push(`<${list.tag}>\n${list.items.map((t) => `<li>${inline(t)}</li>`).join("\n")}\n</${list.tag}>`);
    list = null;
  };
  for (const line of lines) {
    const heading = HEADING.exec(line);
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (line === "") {
      flushPara();
      flushList();
    } else if (heading !== null) {
      flushPara();
      flushList();
      blocks.push(`<h${heading[1].length}>${inline(heading[2].trim())}</h${heading[1].length}>`);
    } else if (bullet !== null || numbered !== null) {
      flushPara();
      const tag = bullet !== null ? "ul" : "ol";
      if (list !== null && list.tag !== tag) flushList();
      list ??= { tag, items: [] };
      list.items.push((bullet ?? numbered)[1].trim());
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return blocks.join("\n");
}
