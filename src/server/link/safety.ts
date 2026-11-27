/**
 * URL safety for server-side link fetching (SSRF guard). Pure: no network, no DNS.
 * Workers cannot resolve DNS before fetching, so the rule set is: http(s) only, no credentials,
 * no internal-looking host names, and no IP literal in a loopback, private, link-local, CGNAT,
 * unique-local or otherwise non-public range. Every redirect hop is checked again by the fetcher.
 * Known limit: a public hostname that resolves to a private IP (e.g. 10.0.0.1.nip.io) cannot be caught
 * without DNS; that relies on Cloudflare's network not routing Worker subrequests to private ranges.
 */

export const LINK_REFUSED_MESSAGE = "That link can't be opened.";

const PRIVATE_SUFFIXES = [".local", ".localhost", ".internal", ".localdomain", ".lan", ".home.arpa", ".intranet", ".corp"];

function ipv4Octets(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** True when the IPv4 address is not a public unicast address. */
export function isBlockedIpv4(o: readonly number[]): boolean {
  const [a, b, c] = o as [number, number, number, number];
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast and reserved
  );
}

/** Expands an IPv6 literal (without brackets) to 8 16-bit groups, or null when malformed. */
function ipv6Groups(host: string): number[] | null {
  let text = host.split("%")[0]!;
  const tail = /^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(text);
  if (tail) {
    const v4 = ipv4Octets(tail[2]!);
    if (!v4) return null;
    text = `${tail[1]}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string): number[] | null => {
    if (s === "") return [];
    const out: number[] = [];
    for (const g of s.split(":")) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  if (!head || !rest) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const fill = 8 - head.length - rest.length;
  if (fill < 1) return null;
  return [...head, ...Array<number>(fill).fill(0), ...rest];
}

export function isBlockedIpv6(host: string): boolean {
  const g = ipv6Groups(host);
  if (!g) return true; // unparseable literal: refuse
  const embedded = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    // ::, ::1, IPv4-compatible and IPv4-mapped (::ffff:a.b.c.d)
    return g[5] === 0 ? true : isBlockedIpv4(embedded(g[6]!, g[7]!));
  }
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // local-use NAT64 (64:ff9b:1::/48)
  if ((g[0]! & 0xffc0) === 0xfec0) return true; // deprecated site-local fec0::/10
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isBlockedIpv4(embedded(g[6]!, g[7]!)); // NAT64
  if (g[0] === 0x2002) return isBlockedIpv4(embedded(g[1]!, g[2]!)); // 6to4
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // link-local
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // unique-local
  if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x100 && g.slice(1, 4).every((x) => x === 0)) return true; // discard prefix
  return false;
}

/** The URL if it is safe to fetch, else null. Accepts only absolute http(s) URLs. */
export function parseSafeUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  // Only the default port, 80 or 443 (url.port is "" for the protocol default).
  if (url.port !== "" && url.port !== "80" && url.port !== "443") return null;
  let host = url.hostname.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host || host.endsWith(".") || host.includes("..")) return null;
  if (host.startsWith("[")) return isBlockedIpv6(host.slice(1, -1)) ? null : url;
  if (host === "localhost" || PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return null;
  const v4 = ipv4Octets(host);
  if (v4) return isBlockedIpv4(v4) ? null : url;
  if (/^[\d.]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return null; // odd numeric forms the URL parser did not normalise
  if (!host.includes(".")) return null; // single-label names are intranet names
  return url;
}
