// =============================================================
// FILE: src/modules/storage/upload-path.ts
// Genel yukleyicinin hedef yolu ve yerel surucunun kok siniri (saf, IO yok).
// =============================================================
import * as path from "node:path";

const SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;
const isSafeSegment = (seg: string) => SEGMENT.test(seg) && seg !== "." && seg !== "..";

/** Bucket + ham yol -> bucket oneki ve bas/cift slash temizlenmis yol. */
export function normalizeUploadPath(bucket: string, raw: string): string {
  let p = raw.replace(/^\/+/, "").replace(/\/{2,}/g, "/");
  if (p.startsWith(bucket + "/")) p = p.slice(bucket.length + 1);
  return p;
}

/**
 * Yukleme hedefini segment segment dogrular. Bucket ve klasor segmentleri yalniz
 * [A-Za-z0-9._-] icerir; bos, `.` ya da `..` segment, ters bolu ve kontrol
 * karakteri reddedilir. Dosya adi eskisi gibi temizlenir, ama temizlenmis ad da
 * `.`/`..` olamaz. Gecersizse null: dosya sistemine hicbir sey yazilmaz.
 */
export function safeUploadTarget(bucket: string, raw: string): { folder: string; name: string } | null {
  if (!isSafeSegment(bucket)) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return null;
  const segments = normalizeUploadPath(bucket, raw.trim()).split("/");
  const fileName = segments.pop() ?? "";
  if (segments.some((seg) => !isSafeSegment(seg))) return null;
  const name = fileName.replace(/[^\w.\-]+/g, "_").slice(0, 128);
  if (!isSafeSegment(name)) return null;
  return { folder: segments.length ? segments.join("/") : bucket, name };
}

/**
 * Kok altindaki mutlak yol. `..`, mutlak yol ya da kok disina cikan her girdi
 * reddedilir (400 `invalid_storage_path`); dosya sistemine hicbir sey yazilmaz.
 */
export function resolveInsideRoot(root: string, relativePath: string): string {
  const base = path.resolve(root);
  const abs = path.resolve(base, relativePath);
  if (abs !== base && !abs.startsWith(base + path.sep)) {
    const err = new Error("invalid_storage_path");
    (err as Error & { statusCode: number }).statusCode = 400;
    throw err;
  }
  return abs;
}
