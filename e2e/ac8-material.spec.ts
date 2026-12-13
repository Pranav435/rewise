import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { expect, ONE_BROWSER, test } from "./helpers/test";
import type { Page } from "@playwright/test";
import { MAX_PDF_BYTES } from "../src/shared/config";
import { G11_LAST_LINE, onboard, openNewSession, peekUntil, startButton, startSession, stopSession, waitForReport } from "./helpers/steps";

const PDF = "fixtures/material/elodea-lab-notes.pdf";
const fileInput = (page: Page) => page.locator('input[type="file"]');

// ---- minimal PNG encoder (grayscale, 8-bit) ----
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function makePng(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const row = Buffer.alloc(w + 1, 0x80); // filter byte 0 then mid-grey
  row[0] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) row.copy(raw, y * (w + 1));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("AC8a: PDF material reaches /api/analyse and is reflected in the report", ONE_BROWSER, async ({ page }) => {
  await onboard(page, "/?fixture=g11-elodea-material&speech=fast");
  await openNewSession(page);
  await fileInput(page).setInputFiles(PDF);
  await expect(page.getByText("Notes attached")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("elodea-lab-notes.pdf").first()).toBeVisible();

  await startSession(page);
  await peekUntil(page, G11_LAST_LINE); // the whole fixture was heard
  const reqPromise = page.waitForRequest((r) => r.url().includes("/api/analyse") && r.method() === "POST");
  await stopSession(page);
  const body = (await reqPromise).postDataJSON() as { material: { kind: string; facts: unknown[] } | null };
  expect(body.material?.kind).toBe("pdf");
  expect(body.material!.facts.length).toBeGreaterThan(0);
  expect(JSON.stringify(body.material!.facts)).toContain("34 bubbles");
  await waitForReport(page);
});

test.describe("AC8e", () => {
  // Playwright's WebKit does not route a request from a page the service worker controls; this holds one.
  test.use({ serviceWorkers: "block" });

  test("AC8e: Start while a PDF is still being read: it joins the session, and the report waits for it", async ({ page }) => {
    // The PDF's reading is held until the session has been recorded and stopped (a long PDF takes a minute or two live).
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    await page.route("**/api/material", async (route) => {
      await held;
      await route.continue();
    });
    await onboard(page, "/?fixture=g11-elodea-material&speech=fast");
    await openNewSession(page);
    await fileInput(page).setInputFiles(PDF);
    await expect(page.getByText("Reading elodea-lab-notes.pdf…")).toBeVisible();

    await startSession(page);
    await peekUntil(page, G11_LAST_LINE);
    let analysed = false;
    page.on("request", (r) => { if (r.url().includes("/api/analyse")) analysed = true; });
    const reqPromise = page.waitForRequest((r) => r.url().includes("/api/analyse") && r.method() === "POST");
    await stopSession(page);
    await expect(page.getByText("Reading your notes", { exact: true })).toBeVisible({ timeout: 10_000 });
    expect(analysed, "the report waits for the notes").toBe(false);

    release();
    const body = (await reqPromise).postDataJSON() as { material: { kind: string; facts: unknown[] } | null };
    expect(body.material?.kind).toBe("pdf");
    expect(JSON.stringify(body.material!.facts)).toContain("34 bubbles");
    await waitForReport(page);
  });
});

test("AC8d: several notes picked at once are all listed and all reach /api/analyse", ONE_BROWSER, async ({ page }) => {
  await onboard(page, "/?fixture=g11-elodea-material&speech=fast");
  await openNewSession(page);
  await fileInput(page).setInputFiles([
    { name: "elodea-lab-notes.pdf", mimeType: "application/pdf", buffer: readFileSync(PDF) },
    { name: "notebook-page.png", mimeType: "image/png", buffer: makePng(800, 600) },
  ]);
  const list = page.getByRole("list", { name: "2 notes attached" });
  await expect(list).toBeVisible({ timeout: 20_000 });
  await expect(list.getByText("elodea-lab-notes.pdf")).toBeVisible();
  await expect(list.getByText("notebook-page.jpg")).toBeVisible();

  await startSession(page);
  await peekUntil(page, G11_LAST_LINE);
  const reqPromise = page.waitForRequest((r) => r.url().includes("/api/analyse") && r.method() === "POST");
  await stopSession(page);
  const body = (await reqPromise).postDataJSON() as { material: { facts: Array<{ text: string }>; parts?: Array<{ fileName: string }> } | null };
  expect(body.material?.parts?.map((p) => p.fileName)).toEqual(["elodea-lab-notes.pdf", "notebook-page.jpg"]);
  expect(JSON.stringify(body.material!.facts)).toContain("34 bubbles");
  await waitForReport(page);
});

test("AC8b: large image is downscaled to <= 2000px JPEG before upload", async ({ page }) => {
  // Playwright cannot expose binary multipart bodies reliably, so record the "file" part in-page.
  await page.addInitScript(() => {
    const w = window as unknown as { __upload?: { type: string; name: string; w: number; h: number } };
    const orig = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = init?.body;
      if (url.includes("/api/material") && body instanceof FormData) {
        const f = body.get("file");
        if (f instanceof File) {
          const bmp = await createImageBitmap(f);
          w.__upload = { type: f.type, name: f.name, w: bmp.width, h: bmp.height };
        }
      }
      return orig(input, init);
    };
  });
  await onboard(page);
  await openNewSession(page);
  const matReq = page.waitForRequest((r) => r.url().includes("/api/material") && r.method() === "POST");
  await fileInput(page).setInputFiles({ name: "elodea-notes-photo.png", mimeType: "image/png", buffer: makePng(2400, 1200) });
  await matReq;
  const up = await page.evaluate(() => (window as unknown as { __upload?: { type: string; w: number; h: number } }).__upload);
  expect(up, "upload recorded").toBeTruthy();
  expect(up!.type).toBe("image/jpeg");
  expect(Math.max(up!.w, up!.h)).toBeLessThanOrEqual(2000);
  expect(up!.w).toBeGreaterThan(up!.h); // aspect kept
  await expect(page.getByText("Notes attached")).toBeVisible({ timeout: 15_000 });
});

test("AC8c: oversized PDF shows a plain error, no crash, Start still works", async ({ page }) => {
  await onboard(page, "/?speech=fast");
  await openNewSession(page);
  let uploaded = false;
  page.on("request", (r) => {
    if (r.url().includes("/api/material")) uploaded = true;
  });
  const big = Buffer.alloc(MAX_PDF_BYTES + 1024, 0x20);
  big.write("%PDF-1.4\n", 0, "ascii");
  await fileInput(page).setInputFiles({ name: "huge.pdf", mimeType: "application/pdf", buffer: big });
  await expect(page.getByText(/Couldn't use huge\.pdf/)).toBeVisible({ timeout: 15_000 });
  // The engine also mirrors the error into the hidden #rewise-announcer; assert the visible message.
  await expect(page.locator("main").getByText(new RegExp(`over ${MAX_PDF_BYTES / (1024 * 1024)} MB`))).toBeVisible();
  expect(uploaded).toBe(false);
  await expect(startButton(page)).toBeEnabled();
  await startSession(page);
  await stopSession(page);
  await waitForReport(page, /^(Your report|Not enough to assess yet)$/);
});
