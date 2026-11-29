// Renders the Rewise app icons from public/icons/rewise.svg. Run: npx tsx scripts/make-icons.ts
// The master SVG has a full-bleed background (#bg) and the artwork in a group (#mark).
// "any" icons use the master as is; the maskable icon shrinks the mark so it sits inside the
// 80% safe zone; favicon.svg gets rounded corners.
import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

const dir = "public/icons";
const master = await readFile(`${dir}/rewise.svg`, "utf8");

const maskable = master.replace(
  '<g id="mark">',
  '<g id="mark" transform="translate(256 256) scale(0.8) translate(-256 -256)">',
);
const favicon = master.replace('<rect id="bg" width="512" height="512"', '<rect id="bg" width="512" height="512" rx="112"');

const jobs: Array<[string, string, number]> = [
  ["icon-192.png", master, 192],
  ["icon-512.png", master, 512],
  ["maskable-512.png", maskable, 512],
  ["apple-touch-icon.png", master, 180],
  ["shortcut-start-96.png", master, 96],
];
for (const [file, svg, size] of jobs) {
  // density keeps the vector crisp when downscaling; flatten guarantees an opaque PNG.
  await sharp(Buffer.from(svg), { density: 384 })
    .resize(size, size)
    .flatten({ background: "#1c1a17" })
    .png({ compressionLevel: 9 })
    .toFile(`${dir}/${file}`);
}
await writeFile(`${dir}/favicon.svg`, favicon);
console.log("icons written to", dir);
