/**
 * Dependency-free readable-text extractor. A tolerant single-pass tokenizer (no DOM), so it runs the
 * same on Workers and in vitest. Keeps headings, paragraphs and list items; drops page furniture.
 */
import { LINK_MAX_TEXT_CHARS } from "@shared/material";
import { capText, collapseSpace, decodeEntities } from "./text";

export interface ExtractedPage {
  title: string | null;
  text: string;
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style"]);
/** Elements removed with everything inside. `header` is kept inside article/main (titles often live there). */
const DROP = new Set(["script", "style", "noscript", "svg", "nav", "header", "footer", "aside", "form", "iframe", "template", "select", "button", "canvas", "object", "dialog"]);
const BLOCK = new Set([
  "p", "div", "section", "article", "main", "blockquote", "pre", "ul", "ol", "table", "tr", "dl", "dt", "dd",
  "figure", "figcaption", "details", "summary", "address", "hr", "br", "caption", "fieldset",
]);
const HEADING = /^h[1-6]$/;
const MIN_MAIN_CHARS = 80;
/** Nesting deeper than this is not tracked (pushes ignored), keeping every close tag O(1). */
const MAX_STACK_DEPTH = 256;
/** After this many tags the remainder of the page is taken as plain text. */
const MAX_TAGS = 200_000;

interface Block {
  text: string;
  main: boolean;
  prefix: string;
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`[\\s/"']${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

export function extractReadableText(html: string, maxChars = LINK_MAX_TEXT_CHARS): ExtractedPage {
  const lower = html.toLowerCase();
  const blocks: Block[] = [];
  const stack: string[] = [];
  const openCount = new Map<string, number>(); // tag name -> occurrences currently on the stack
  let tagCount = 0;
  let dropAt = -1; // stack index of the dropped element we are inside, or -1
  let mainDepth = 0;
  let title: string | null = null;
  let ogTitle: string | null = null;
  let cur: Block | null = null;

  const flush = () => {
    if (cur && collapseSpace(cur.text)) blocks.push(cur);
    cur = null;
  };
  const open = (prefix = "") => {
    flush();
    cur = { text: "", main: mainDepth > 0, prefix };
  };
  const addText = (raw: string) => {
    if (dropAt >= 0) return;
    if (!cur) cur = { text: "", main: mainDepth > 0, prefix: "" };
    cur.text += decodeEntities(raw);
  };
  const pop = (name: string) => {
    if (!openCount.get(name)) return; // unmatched close: O(1) no-op
    const idx = stack.lastIndexOf(name); // bounded by MAX_STACK_DEPTH
    for (let i = stack.length - 1; i >= idx; i--) {
      const t = stack[i]!;
      if (t === "article" || t === "main") mainDepth = Math.max(0, mainDepth - 1);
      openCount.set(t, (openCount.get(t) ?? 1) - 1);
    }
    stack.length = idx;
    if (dropAt >= idx) dropAt = -1;
  };

  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      addText(html.slice(i));
      break;
    }
    if (lt > i) addText(html.slice(i, lt));
    if (++tagCount > MAX_TAGS) {
      addText(html.slice(lt)); // tag budget spent: the rest is plain text
      break;
    }
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    const next = html[lt + 1] ?? "";
    if (!/[a-zA-Z/!?]/.test(next)) {
      addText("<");
      i = lt + 1;
      continue;
    }
    // find the end of the tag, honouring quoted attribute values
    let j = lt + 1;
    let quote = "";
    while (j < n) {
      const ch = html[j]!;
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
      j++;
    }
    const tag = html.slice(lt, j + 1);
    i = j + 1;
    if (next === "!" || next === "?") continue;
    const closing = next === "/";
    const name = /^<\/?([a-zA-Z][a-zA-Z0-9:-]*)/.exec(tag)?.[1]?.toLowerCase() ?? "";
    if (!name) continue;

    if (closing) {
      if (BLOCK.has(name) || HEADING.test(name) || name === "li") flush();
      if (dropAt < 0 || ((openCount.get(name) ?? 0) > 0 && stack.lastIndexOf(name) >= dropAt)) pop(name);
      continue;
    }

    if (name === "meta" && dropAt < 0) {
      const prop = (attr(tag, "property") ?? attr(tag, "name") ?? "").toLowerCase();
      if (prop === "og:title") ogTitle = decodeEntities(attr(tag, "content") ?? "");
    }
    if (name === "title" && title === null) {
      const end = lower.indexOf("</title", i);
      const stop = end < 0 ? n : end;
      title = html.slice(i, stop);
      i = end < 0 ? n : (lower.indexOf(">", end) + 1 || n);
      title = collapseSpace(decodeEntities(title));
      continue;
    }
    if (VOID.has(name)) {
      if (dropAt < 0 && (name === "br" || name === "hr")) open();
      continue;
    }
    const selfClosing = tag.endsWith("/>");
    if (RAW_TEXT.has(name)) {
      const end = lower.indexOf(`</${name}`, i);
      i = end < 0 ? n : (lower.indexOf(">", end) + 1 || n);
      continue;
    }
    if (selfClosing) continue;

    if (stack.length >= MAX_STACK_DEPTH) continue; // too deep: ignore the push, keep counting text
    stack.push(name);
    openCount.set(name, (openCount.get(name) ?? 0) + 1);
    if (name === "article" || name === "main") mainDepth++;
    if (dropAt < 0 && DROP.has(name) && !(name === "header" && mainDepth > 0)) {
      flush();
      dropAt = stack.length - 1;
    }
    if (dropAt >= 0) continue;
    if (HEADING.test(name)) open();
    else if (name === "li") open("- ");
    else if (BLOCK.has(name) || name === "td" || name === "th") open();
  }
  flush();

  const mainBlocks = blocks.filter((b) => b.main);
  const mainChars = mainBlocks.reduce((sum, b) => sum + b.text.length, 0);
  const chosen = mainChars >= MIN_MAIN_CHARS ? mainBlocks : blocks;
  const lines = chosen
    .map((b) => {
      const t = collapseSpace(b.text);
      return t ? `${b.prefix}${t}` : "";
    })
    .filter(Boolean);
  const heading = ogTitle ? collapseSpace(ogTitle) : "";
  const chosenTitle = heading || title || null;
  return { title: chosenTitle ? capText(chosenTitle, 200) : null, text: capText(lines.join("\n"), maxChars) };
}
