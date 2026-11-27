/** Turns what a student typed or pasted into an absolute URL string: trims and adds https:// when no scheme is present. */
export function normaliseLinkInput(input: string): string {
  const text = input.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
}

/** Cheap client-side check so an obvious typo gets an inline message before any request. The server is the real gate. */
export function isPlausibleLink(input: string): boolean {
  if (!input.trim() || /\s/.test(input.trim())) return false;
  try {
    const url = new URL(normaliseLinkInput(input));
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.includes(".");
  } catch {
    return false;
  }
}
