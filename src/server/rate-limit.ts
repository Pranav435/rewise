/**
 * The bucket a visitor's requests count against in the per-IP rate limits (wrangler.jsonc `ratelimits`), from the
 * address Cloudflare reports (`cf-connecting-ip`).
 *
 * - IPv4: the address itself.
 * - IPv6: its /64 network, the first four groups. A subscriber is given at least a /64 (on mobile data, usually one
 *   per phone) and can use any of its 2^64 addresses, so one bucket per address gave a fresh bucket per request.
 * - An IPv4 address written as IPv6 (`::ffff:203.0.113.7`) counts as that IPv4 address.
 * - No address, or one that does not parse: "unknown" or the text as given, still a key.
 */
export function rateLimitKey(address: string | null | undefined): string {
  const raw = address?.trim().toLowerCase().split("%")[0] ?? "";
  if (!raw) return "unknown";
  if (!raw.includes(":")) return raw;
  const groups = ipv6Groups(raw);
  if (!groups) return raw;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 0xff, groups[7]! >> 8, groups[7]! & 0xff].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":")}::/64`;
}

/** The eight 16-bit groups of an IPv6 address (`::` expanded, a trailing dotted IPv4 folded in), or null. */
function ipv6Groups(text: string): number[] | null {
  let s = text;
  const tail: number[] = [];
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (dotted) {
    const bytes = dotted.slice(1).map(Number);
    if (bytes.some((b) => b > 255)) return null;
    tail.push((bytes[0]! << 8) | bytes[1]!, (bytes[2]! << 8) | bytes[3]!);
    s = s.slice(0, dotted.index);
    if (s.endsWith(":") && !s.endsWith("::")) s = s.slice(0, -1);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const part = (h: string | undefined) => (h ? h.split(":") : []);
  const head = part(halves[0]);
  const rest = part(halves[1]);
  const hex = /^[0-9a-f]{1,4}$/;
  if (![...head, ...rest].every((g) => hex.test(g))) return null;
  const width = 8 - tail.length;
  const missing = width - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const zeros = halves.length === 2 ? Array<number>(missing).fill(0) : [];
  return [...head.map((g) => parseInt(g, 16)), ...zeros, ...rest.map((g) => parseInt(g, 16)), ...tail];
}
