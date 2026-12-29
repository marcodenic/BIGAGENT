import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { imagePreview } from "./image-preview";

const thumbnail = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ nativeImage: { createThumbnailFromPath: thumbnail } }));

let folder: string;
const url = "data:image/png;base64,dGh1bWI=";
const toDataURL = vi.fn(() => url);
const thumb = { isEmpty: () => false, toDataURL };
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "big-agent-preview-"));
  thumbnail.mockReset().mockResolvedValue(thumb);
});
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

async function fixture(name: string, bytes: Buffer) {
  const path = join(folder, name);
  await writeFile(path, bytes);
  return path;
}

// Header fixtures only. The platform encoder is mocked.
function png(width: number, height: number, animated = false) {
  const bytes = Buffer.alloc(64);
  bytes.write("89504e470d0a1a0a0000000d49484452", "hex");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes.write(animated ? "acTL" : "IDAT", 37);
  return bytes;
}

describe("image previews", () => {
  it("fits large PNG and progressive JPEG images to the longest edge at 1x", async () => {
    const landscape = await fixture("capture.PNG", png(3840, 2160));
    const portrait = await fixture("photo.jpg", Buffer.from("ffd8ffe000040102ffc200110807800438", "hex"));
    expect(await imagePreview(landscape)).toBe(url);
    expect(await imagePreview(portrait)).toBe(url);
    expect(thumbnail).toHaveBeenCalledWith(landscape, { width: 640, height: 360 });
    expect(thumbnail).toHaveBeenCalledWith(portrait, { width: 360, height: 640 });
    expect(toDataURL).toHaveBeenCalledWith({ scaleFactor: 1 });
  });

  it("preserves small and animated originals", async () => {
    for (const bytes of [png(640, 400), png(1280, 720, true)]) {
      const path = await fixture("image.png", bytes);
      expect(await imagePreview(path)).toBe(`data:image/png;base64,${bytes.toString("base64")}`);
    }
    expect(thumbnail).not.toHaveBeenCalled();
  });

  it("falls back to the complete file if thumbnailing fails or returns an empty image", async () => {
    const bytes = Buffer.concat([png(1920, 1080), Buffer.alloc(80_000, 42)]);
    const path = await fixture("image.png", bytes);
    thumbnail.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce({ isEmpty: () => true });
    for (let i = 0; i < 2; i++) expect(await imagePreview(path)).toBe(`data:image/png;base64,${bytes.toString("base64")}`);
    expect(thumbnail).toHaveBeenCalledTimes(2);
  });

  it("shares in-flight work, serializes different paths and releases results", async () => {
    const a = await fixture("a.png", png(1920, 1080));
    const b = await fixture("b.png", png(1920, 1080));
    let release!: () => void;
    thumbnail.mockReturnValueOnce(new Promise(resolve => { release = () => resolve(thumb); }));
    const first = imagePreview(a);
    expect(imagePreview(a)).toBe(first);
    const second = imagePreview(b);
    await vi.waitFor(() => expect(thumbnail).toHaveBeenCalledOnce());
    release();
    await Promise.all([first, second]);
    await imagePreview(a);
    expect(thumbnail.mock.calls.map(([path]) => path)).toEqual([a, b, a]);
  });

  it("rejects unsupported, mislabeled and oversized files before native thumbnailing", async () => {
    const oversized = await fixture("huge.png", png(1920, 1080));
    await truncate(oversized, 16 * 1024 * 1024 + 1);
    await expect(imagePreview("relative.png")).rejects.toThrow("absolute");
    await expect(imagePreview(await fixture("image.pdf", png(1920, 1080)))).rejects.toThrow("unsupported");
    await expect(imagePreview(await fixture("fake.png", Buffer.from("not an image")))).rejects.toThrow("unsupported");
    await expect(imagePreview(oversized)).rejects.toThrow("too large");
    expect(thumbnail).not.toHaveBeenCalled();
  });
});
