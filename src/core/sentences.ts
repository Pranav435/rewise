/**
 * Streamed text into whole sentences as they complete, for a voice that reads one sentence at a time (Talk it
 * through: the tutor's reply is spoken while the rest is still being written).
 *
 * A sentence ends at . ! ? … or the Devanagari and Bengali danda (। ॥), with any closing quote or bracket, followed by
 * whitespace; or at a line break. So "3.5" and "pH 7." mid-stream stay whole until the next character shows which it
 * is. A sentence longer than MAX_SPOKEN_SENTENCE_CHARS is cut at a comma, semicolon or colon (else a space), so no
 * clip takes long to make or to stop.
 */

export const MAX_SPOKEN_SENTENCE_CHARS = 220;

const END = /[.!?…।॥]+["'”’)\]]*(?=\s)|\n+/gu;

/** Splits one over-long sentence at clause breaks (or spaces) into pieces of at most `max` characters. */
export function chunkSentence(sentence: string, max: number = MAX_SPOKEN_SENTENCE_CHARS): string[] {
  const parts: string[] = [];
  let rest = sentence.replace(/\s+/g, " ").trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(": ")) + 1;
    if (cut <= 0) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts.filter(Boolean);
}

export class SentenceStream {
  private held = "";

  constructor(private readonly max: number = MAX_SPOKEN_SENTENCE_CHARS) {}

  /** Adds text; returns the sentences it completed, in order. */
  push(chunk: string): string[] {
    this.held += chunk;
    const out: string[] = [];
    let from = 0;
    for (const m of this.held.matchAll(END)) {
      const to = m.index + m[0].length;
      out.push(...chunkSentence(this.held.slice(from, to), this.max));
      from = to;
    }
    this.held = this.held.slice(from);
    // A sentence still open but already long: speak its first clauses now rather than wait for its end.
    if (this.held.length > this.max * 1.5) {
      const pieces = chunkSentence(this.held, this.max);
      const last = pieces.pop() ?? "";
      out.push(...pieces);
      // The open piece keeps a trailing space, so the next chunk's first word does not run into its last.
      this.held = last + (/\s$/.test(this.held) ? " " : "");
    }
    return out;
  }

  /** The rest, once the text has ended. */
  flush(): string[] {
    const rest = this.held;
    this.held = "";
    return chunkSentence(rest, this.max);
  }
}

export const countWords = (text: string): number => (text.match(/\S+/g) ?? []).length;
