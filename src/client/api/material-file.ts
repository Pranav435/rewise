import { MAX_IMAGE_BYTES, MAX_IMAGE_LONG_EDGE_PX, MAX_PDF_BYTES } from "@shared/config";
import { ACCEPTED_MATERIAL_MIME } from "@shared/material";
import { ApiRequestError } from "./errors";

/**
 * Client-side prep before upload: PDFs pass through after a size check; images are downscaled
 * to <= MAX_IMAGE_LONG_EDGE_PX on the long edge and re-encoded as JPEG (<= MAX_IMAGE_BYTES).
 */
export async function prepareMaterialFile(file: File): Promise<File> {
  if (file.type === "application/pdf") {
    if (file.size > MAX_PDF_BYTES) {
      throw new ApiRequestError("too_large", `That PDF is over ${Math.round(MAX_PDF_BYTES / (1024 * 1024))} MB. Pick a smaller one, or split it.`, false);
    }
    return file;
  }
  if (!file.type.startsWith("image/") || !(ACCEPTED_MATERIAL_MIME as readonly string[]).includes(file.type)) {
    throw new ApiRequestError("unsupported_media", "Use a PDF or a JPEG, PNG or WebP photo.", false);
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ApiRequestError("unsupported_media", "We could not read that photo. Try another one.", false);
  }
  const scale = Math.min(1, MAX_IMAGE_LONG_EDGE_PX / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ApiRequestError("internal", "Could not process that photo.", false);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  let blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  for (const q of [0.7, 0.55, 0.4]) {
    if (blob.size <= MAX_IMAGE_BYTES) break;
    blob = await canvas.convertToBlob({ type: "image/jpeg", quality: q });
  }
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new ApiRequestError("too_large", "That photo is too large even after shrinking.", false);
  }
  const base = file.name.replace(/\.[^.]+$/, "") || "photo";
  return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
}
