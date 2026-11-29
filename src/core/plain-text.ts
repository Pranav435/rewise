/**
 * Removes markdown from streamed model text. Resources are shown and read aloud as plain text, and the prompts ask
 * for it, but gpt-oss-120b still writes "**bold**" now and then, which a screen reader reads out as "star star".
 *
 * Removed: bold and italic asterisks, backticks and heading marks. A "* " or "+ " bullet becomes "- ".
 * Kept: multiplication ("2 * 3", "2*3"), underscores (fill-in-the-blank lines) and "#" inside a line ("C#").
 *
 * A marker split across chunks ("*" + "*bold**") is held back until the next chunk shows what it is.
 */
export class PlainTextFilter {
  private pending = "";
  /** The last character released, so a marker at the start of a chunk is judged in context. "\n" = line start. */
  private last = "\n";

  push(chunk: string): string {
    const text = this.pending + chunk;
    // Hold back a trailing run of markers, and a line start that may still turn into a heading or bullet.
    const held = /(?:\n[ \t]*)?[*#`+]*$/.exec(text);
    const cut = held ? held.index : text.length;
    this.pending = text.slice(cut);
    return this.release(text.slice(0, cut), false);
  }

  flush(): string {
    const rest = this.pending;
    this.pending = "";
    return this.release(rest, true);
  }

  reset(): void {
    this.pending = "";
    this.last = "\n";
  }

  private release(text: string, end: boolean): string {
    if (!text) return "";
    const out = strip(this.last + text, end).slice(1);
    if (out) this.last = out.at(-1) ?? this.last;
    return out;
  }
}

/** `text` starts with one character of context that the caller drops again. */
function strip(text: string, end: boolean): string {
  const close = end ? String.raw`(?=$|[\s.,;:!?)\]"'])` : String.raw`(?=[\s.,;:!?)\]"'])`;
  return text
    .replace(/(\n[ \t]*)#{1,6}[ \t]+/g, "$1")
    .replace(/(\n[ \t]*)[*+][ \t]+/g, "$1- ")
    .replace(/\*{2,}/g, "")
    .replace(new RegExp(String.raw`(?<=[\s(\["'])\*(?=[^\s*])|(?<=[^\s*])\*${close}`, "g"), "")
    .replace(/`+/g, "");
}

/** The whole text at once (tests, and anything not streamed). */
export function toPlainText(text: string): string {
  const filter = new PlainTextFilter();
  return filter.push(text) + filter.flush();
}
