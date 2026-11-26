// Generates placeholder PNG icons (solid colour with an "R"). Run: npx tsx scripts/make-icons.ts
import sharp from "sharp";

const svg = (size: number, glyphScale: number) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="#1d4ed8"/><text x="50%" y="50%" dominant-baseline="central" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="700" font-size="${size * glyphScale}" fill="#fff">R</text></svg>`,
  );
const jobs: [string, number, number][] = [
  ["icon-192", 192, 0.6],
  ["icon-512", 512, 0.6],
  ["maskable-512", 512, 0.4],
  ["apple-touch-icon", 180, 0.6],
];
for (const [name, size, scale] of jobs) {
  await sharp(svg(size, scale)).png().toFile(`public/icons/${name}.png`);
}
