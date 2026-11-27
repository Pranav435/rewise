/** Small text helpers shared by the HTML and YouTube readers. Dependency free. */

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", copy: "©", reg: "®", trade: "™", deg: "°",
  times: "×", divide: "÷", minus: "−", middot: "·", bull: "•", laquo: "«", raquo: "»", plusmn: "±",
  frac12: "½", frac14: "¼", frac34: "¾", sup2: "²", sup3: "³", micro: "µ", alpha: "α", beta: "β",
  gamma: "γ", delta: "δ", pi: "π", sigma: "σ", omega: "ω", rarr: "→", larr: "←", harr: "↔", le: "≤", ge: "≥", ne: "≠",
  eacute: "é", egrave: "è", agrave: "à", uuml: "ü", ouml: "ö", auml: "ä", ntilde: "ñ", ccedil: "ç",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,8}));/g, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex ?? "", 16);
    if (!Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
    return String.fromCodePoint(code);
  });
}

export const collapseSpace = (text: string): string => text.replace(/[\s\u00a0]+/g, " ").trim();

/** Cuts at the cap on a whitespace boundary when one is near. */
export function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const at = cut.lastIndexOf(" ");
  return (at > max * 0.9 ? cut.slice(0, at) : cut).trimEnd();
}
