import { announce } from "../announce";

export type ShareOutcome = "shared" | "cancelled" | "copied" | "downloaded";

/** "2026-11-27" in the student's local time. */
export function isoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function download(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.style.display = "none";
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Share sheet if the browser has one, else the clipboard, else a .txt download.
 * Announces only on the clipboard and download paths (the share sheet speaks for itself).
 * Called from the report screen only, never during a session.
 */
export async function shareReport(title: string, text: string, now: Date = new Date()): Promise<ShareOutcome> {
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title, text });
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
      // Any other failure: fall through to copy so the student still gets their report out.
    }
  }
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      announce("Report copied.");
      return "copied";
    } catch {
      /* permission denied: download instead */
    }
  }
  download(text, `rewise-report-${isoDate(now)}.txt`);
  announce("Report saved as a text file.");
  return "downloaded";
}
