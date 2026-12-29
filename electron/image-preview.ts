import { open, stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import { nativeImage } from "electron";

const MAX_BYTES = 16 * 1024 * 1024;
const PREVIEW_EDGE = 640;
const formats = new Map([
  [".png", "png"], [".jpg", "jpeg"], [".jpeg", "jpeg"], [".gif", "gif"],
  [".webp", "webp"], [".bmp", "bmp"], [".avif", "avif"],
]);

function matchesFormat(bytes: Buffer, format: string) {
  const tag = (offset: number, text: string) => bytes.toString("latin1", offset, offset + text.length) === text;
  switch (format) {
    case "png": return tag(0, "\x89PNG\r\n\x1a\n") && tag(12, "IHDR");
    case "jpeg": return tag(0, "\xff\xd8\xff");
    case "gif": return tag(0, "GIF87a") || tag(0, "GIF89a");
    case "webp": return tag(0, "RIFF") && tag(8, "WEBP");
    case "bmp": return tag(0, "BM");
    case "avif": return tag(4, "ftyp") && (bytes.includes("avif", 8) || bytes.includes("avis", 8));
  }
}

// Only thumbnail known still images. Preserve animation and let Chromium handle
// uncommon formats or headers that extend beyond the prefix we read.
function stillSize(header: Buffer, format: string) {
  if (format === "png" && header.length >= 24) {
    for (let offset = 8; offset + 8 <= header.length; offset += 12 + header.readUInt32BE(offset)) {
      const chunk = header.toString("ascii", offset + 4, offset + 8);
      if (chunk === "acTL") return;
      if (chunk === "IDAT") return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
    }
  }
  if (format === "jpeg") {
    // Skip length-prefixed metadata up to a baseline or progressive frame.
    for (let offset = 2; offset + 9 <= header.length && header[offset] === 0xff;) {
      const marker = header[offset + 1];
      if (marker === 0xc0 || marker === 0xc2) {
        return { width: header.readUInt16BE(offset + 7), height: header.readUInt16BE(offset + 5) };
      }
      offset += 2 + header.readUInt16BE(offset + 2);
    }
  }
}

async function loadPreview(path: string) {
  if (!isAbsolute(path)) throw new Error("image path must be absolute");
  const format = formats.get(extname(path).toLowerCase());
  if (!format) throw new Error("unsupported image format");
  const metadata = await stat(path);
  if (!metadata.isFile() || metadata.size > MAX_BYTES) throw new Error("image is unavailable or too large");

  const file = await open(path, "r");
  try {
    const prefix = Buffer.alloc(Math.min(metadata.size, 64 * 1024));
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
    const header = prefix.subarray(0, bytesRead);
    if (!matchesFormat(header, format)) throw new Error("unsupported image format");

    const { width, height } = stillSize(header, format) ?? { width: 0, height: 0 };
    const edge = Math.max(width, height);
    if (width && height && edge > PREVIEW_EDGE && nativeImage.createThumbnailFromPath) {
      const scale = PREVIEW_EDGE / edge;
      try {
        const thumb = await nativeImage.createThumbnailFromPath(path, {
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
        });
        if (!thumb.isEmpty()) return thumb.toDataURL({ scaleFactor: 1 });
      } catch { /* OS thumbnailing can fail even for images Chromium supports. */ }
    }
    // A producer may still be writing the image. Never read past the length
    // checked above, even if a failed thumbnail request took a while.
    const bytes = bytesRead === metadata.size ? header : Buffer.alloc(metadata.size);
    if (bytes !== header) {
      header.copy(bytes);
      for (let offset = bytesRead; offset < bytes.length;) {
        const result = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!result.bytesRead) throw new Error("image changed during preview");
        offset += result.bytesRead;
      }
    }
    return `data:image/${format};base64,${bytes.toString("base64")}`;
  } finally {
    await file.close();
  }
}

// Share concurrent requests and serialize distinct files. Release the result
// immediately so a new capture at the same path is visible on the next request.
const pending = new Map<string, Promise<string>>();
let ready = Promise.resolve();
export function imagePreview(path: string) {
  const existing = pending.get(path);
  if (existing) return existing;
  const request = ready.then(() => loadPreview(path)).finally(() => pending.delete(path));
  pending.set(path, request);
  ready = request.then(() => undefined, () => undefined);
  return request;
}
