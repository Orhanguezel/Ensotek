// =============================================================
// FILE: src/modules/storage/public-upload.policy.ts
// Oturumsuz form eki yuklemesinin kurallari (saf, DB/IO yok).
//
// Genel depolama yazma uclari (/storage/:bucket/upload, sign-*) oturum ister.
// Herkese acik formlarin (teklif formu ekleri) dosya ekleyebilmesi icin tek
// bir dar kapi vardir: POST /storage/public-uploads/:form
//   - yalniz izinli form -> sabit bucket/klasor (istemci yol secemez),
//   - uzanti + MIME + icerik imzasi izin listesi (HTML/SVG/script yok),
//   - boyut siniri, IP basina (IPv6'da /64) ve toplam hiz siniri,
//   - saatlik toplam bayt butcesi ve diskte asgari bos alan esigi,
//   - tahmin edilemez ad (UUID), ustune yazma yok, listeleme yok.
// Formlar site bazinda acilir: PUBLIC_UPLOAD_FORMS (virgulle ayrilmis) bos ise
// hicbir form acik degildir (varsayilan kapali).
// =============================================================
import type { FastifyRequest } from "fastify";

/* ------------------------------ form -> hedef ------------------------------ */

export type PublicUploadTarget = { bucket: string; folder: string };

/**
 * Izinli formlar. Anahtar URL'deki :form, deger depolama hedefidir.
 * Yeni form eklemek kod degisikligi ister (bilincli olarak env ile acilmaz).
 */
export const PUBLIC_UPLOAD_TARGETS: Readonly<Record<string, PublicUploadTarget>> = Object.freeze({
  "quote-requests": { bucket: "uploads", folder: "quote-requests" },
});

/**
 * Bu kurulumda acik formlar: `PUBLIC_UPLOAD_FORMS` (or. `quote-requests`).
 * Bos ya da tanimsizsa hicbiri acik degildir. Listede olmayan ad yok sayilir.
 */
export function enabledPublicUploadForms(raw: string | undefined = process.env.PUBLIC_UPLOAD_FORMS): Set<string> {
  return new Set(
    String(raw ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => Object.prototype.hasOwnProperty.call(PUBLIC_UPLOAD_TARGETS, s)),
  );
}

export function isPublicUploadFormEnabled(form: string): boolean {
  return enabledPublicUploadForms().has(form);
}

export function resolvePublicUploadTarget(form: unknown): PublicUploadTarget | null {
  if (typeof form !== "string") return null;
  return Object.prototype.hasOwnProperty.call(PUBLIC_UPLOAD_TARGETS, form)
    ? PUBLIC_UPLOAD_TARGETS[form]
    : null;
}

/* --------------------------------- limitler -------------------------------- */

/** Tek dosya ust siniri. Site multipart limiti (20 MB) bunun ustunde kalir. */
export const PUBLIC_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

export const PUBLIC_UPLOAD_RATE = Object.freeze({
  /** Ayni istemci IP'si: 10 dakikada en fazla 10 dosya. */
  perIp: { max: 10, windowMs: 10 * 60 * 1000 },
  /** Tum istemciler toplam: saatte en fazla 200 dosya (disk doldurma freni). */
  global: { max: 200, windowMs: 60 * 60 * 1000 },
  /** Tum istemciler toplam: saatte en fazla 250 MB yazim. */
  globalBytes: { max: 250 * 1024 * 1024, windowMs: 60 * 60 * 1000 },
});

/**
 * Yerel diske yazmadan once istenen asgari bos alan: 2 GB ya da diskin %10'u
 * (hangisi buyukse). Altinda yukleme 507 ile reddedilir.
 */
export const PUBLIC_UPLOAD_MIN_FREE = Object.freeze({ bytes: 2 * 1024 * 1024 * 1024, ratio: 0.1 });

export type DiskSpace = { free: number; total: number };

export function hasEnoughDiskSpace(
  space: DiskSpace | null,
  incoming: number,
  min: { bytes: number; ratio: number } = PUBLIC_UPLOAD_MIN_FREE,
): boolean {
  if (!space || !Number.isFinite(space.free) || !Number.isFinite(space.total) || space.total <= 0) return false;
  return space.free - incoming >= Math.max(min.bytes, space.total * min.ratio);
}

/* ------------------------------ dosya turleri ------------------------------ */

type FileKind = {
  /** Kayitta ve sunumda kullanilan MIME. */
  mime: string;
  /** Tarayicinin gonderebilecegi MIME degerleri. */
  accept: readonly string[];
  /** Icerik imzasi; yoksa yalniz metin/HTML koruma kontrolu yapilir. */
  magic?: (buf: Buffer) => boolean;
};

const startsWith = (buf: Buffer, sig: readonly number[], offset = 0) =>
  buf.length >= offset + sig.length && sig.every((b, i) => buf[offset + i] === b);
const startsWithText = (buf: Buffer, text: string, offset = 0) =>
  buf.length >= offset + text.length && buf.toString("latin1", offset, offset + text.length) === text;
const trimmedHead = (buf: Buffer) =>
  buf.toString("latin1", 0, Math.min(buf.length, 64)).replace(/^\xEF\xBB\xBF/, "").trimStart();

const isPdf = (b: Buffer) => startsWithText(b, "%PDF-");
const isPng = (b: Buffer) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isJpeg = (b: Buffer) => startsWith(b, [0xff, 0xd8, 0xff]);
const isWebp = (b: Buffer) => startsWithText(b, "RIFF") && startsWithText(b, "WEBP", 8);
const isZip = (b: Buffer) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]);
const isStep = (b: Buffer) => trimmedHead(b).startsWith("ISO-10303-21");
const isDwg = (b: Buffer) => startsWithText(b, "AC1");

const OCTET = ["application/octet-stream", ""] as const;

const KINDS: Record<string, FileKind> = {
  pdf: { mime: "application/pdf", accept: ["application/pdf", "application/x-pdf"], magic: isPdf },
  png: { mime: "image/png", accept: ["image/png"], magic: isPng },
  jpg: { mime: "image/jpeg", accept: ["image/jpeg", "image/jpg", "image/pjpeg"], magic: isJpeg },
  webp: { mime: "image/webp", accept: ["image/webp"], magic: isWebp },
  docx: {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    accept: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", ...OCTET],
    magic: isZip,
  },
  xlsx: {
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    accept: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ...OCTET],
    magic: isZip,
  },
  // CAD: tarayicilar MIME'i cogu zaman bos ya da octet-stream gonderir.
  step: { mime: "application/step", accept: ["application/step", "model/step", "application/stp", ...OCTET], magic: isStep },
  iges: { mime: "model/iges", accept: ["model/iges", "application/iges", "application/x-iges", ...OCTET] },
  dxf: { mime: "image/vnd.dxf", accept: ["image/vnd.dxf", "application/dxf", "image/x-dxf", "application/x-dxf", ...OCTET] },
  dwg: { mime: "image/vnd.dwg", accept: ["image/vnd.dwg", "application/acad", "image/x-dwg", "application/x-dwg", ...OCTET], magic: isDwg },
  stl: { mime: "model/stl", accept: ["model/stl", "application/sla", "application/vnd.ms-pki.stl", "model/x.stl-binary", "model/x.stl-ascii", ...OCTET] },
};

/** Uzanti -> tur. Disaridaki uzanti adi kayitta normal adina indirgenir. */
const EXTENSIONS: Record<string, { kind: string; ext: string }> = {
  pdf: { kind: "pdf", ext: "pdf" },
  png: { kind: "png", ext: "png" },
  jpg: { kind: "jpg", ext: "jpg" },
  jpeg: { kind: "jpg", ext: "jpg" },
  webp: { kind: "webp", ext: "webp" },
  docx: { kind: "docx", ext: "docx" },
  xlsx: { kind: "xlsx", ext: "xlsx" },
  step: { kind: "step", ext: "step" },
  stp: { kind: "step", ext: "step" },
  iges: { kind: "iges", ext: "iges" },
  igs: { kind: "iges", ext: "iges" },
  dxf: { kind: "dxf", ext: "dxf" },
  dwg: { kind: "dwg", ext: "dwg" },
  stl: { kind: "stl", ext: "stl" },
};

export const PUBLIC_UPLOAD_EXTENSIONS = Object.freeze(Object.keys(EXTENSIONS));

/** Tarayicida calisabilecek icerigin ilk baytlarda gorunmesi = red. */
const ACTIVE_CONTENT = /<\s*(?:!doctype\s+html|html|head|body|script|svg|iframe|object|embed)\b|<\?php|<\?xml[^>]*\?>\s*<\s*svg/i;

export type FileCheck =
  | { ok: true; ext: string; mime: string }
  | { ok: false; reason: "extension_not_allowed" | "mime_not_allowed" | "content_mismatch" | "active_content" | "empty_file" };

export function checkPublicUploadFile(filename: string, declaredMime: string | undefined, buf: Buffer): FileCheck {
  if (!buf.length) return { ok: false, reason: "empty_file" };

  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(filename || "").trim());
  const entry = m ? EXTENSIONS[m[1].toLowerCase()] : undefined;
  if (!entry) return { ok: false, reason: "extension_not_allowed" };

  const kind = KINDS[entry.kind];
  const mime = String(declaredMime ?? "").trim().toLowerCase().split(";")[0].trim();
  if (!kind.accept.includes(mime)) return { ok: false, reason: "mime_not_allowed" };

  if (kind.magic && !kind.magic(buf)) return { ok: false, reason: "content_mismatch" };

  const head = buf.toString("latin1", 0, Math.min(buf.length, 1024));
  if (ACTIVE_CONTENT.test(head)) return { ok: false, reason: "active_content" };

  return { ok: true, ext: entry.ext, mime: kind.mime };
}

/** Yonetim panelinde gorunen ad. Dosya yolu bundan TURETILMEZ. */
export function displayNameOf(filename: string): string {
  const base = String(filename || "").split(/[\\/]/).pop() || "file";
  const clean = base.replace(/[\u0000-\u001f\u007f]+/g, "").replace(/[^\p{L}\p{N}._ -]+/gu, "_").trim();
  return (clean || "file").slice(0, 200);
}

/* --------------------------------- istemci --------------------------------- */

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const firstHeader = (v: string | string[] | undefined) =>
  (Array.isArray(v) ? v[0] : v)?.trim() || "";

/**
 * IPv6 adresini /64 onekine indirger (tek bir istemci genellikle bir /64'un
 * tamamini kullanabilir). IPv4 ve IPv4-mapped adresler IPv4 olarak doner.
 */
export function rateKeyOfAddress(address: string): string {
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) return mapped[1];
  if (!a.includes(":")) return a || "unknown";
  const [head, tail = ""] = a.split("::");
  const left = head ? head.split(":") : [];
  const right = a.includes("::") && tail ? tail.split(":") : [];
  // Gomulu IPv4 son iki grubu kaplar; /64 icin yalniz ilk dort grup gerekir.
  const rightCount = right.reduce((n, g) => n + (g.includes(".") ? 2 : 1), 0);
  const groups = a.includes("::")
    ? [...left, ...Array(Math.max(0, 8 - left.length - rightCount)).fill("0"), ...right]
    : left;
  if (groups.length < 4 || groups.slice(0, 4).some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return a;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/**
 * Hiz siniri anahtari. Site backend'leri trustProxy kullanmaz; nginx
 * `X-Real-IP $remote_addr` basligini yazar. Basliga yalniz istek yerel
 * vekilden (loopback) geldiyse guvenilir; dogrudan gelen istekte socket adresi.
 */
export function clientKeyOf(req: FastifyRequest): string {
  const peer = String(req.socket?.remoteAddress || req.ip || "").trim();
  if (LOOPBACK.has(peer)) {
    const real = firstHeader(req.headers["x-real-ip"]);
    if (real) return rateKeyOfAddress(real);
    const xff = firstHeader(req.headers["x-forwarded-for"]);
    const last = xff.split(",").map((s) => s.trim()).filter(Boolean).pop();
    if (last) return rateKeyOfAddress(last);
  }
  return peer ? rateKeyOfAddress(peer) : "unknown";
}

/* ------------------------------- hiz siniri -------------------------------- */

export type RateDecision = { ok: true } | { ok: false; retryAfterSec: number; scope: "ip" | "global" };

type Window = { count: number; resetAt: number };

type Limit = { max: number; windowMs: number };

export function createUploadRateLimiter(
  limits: { perIp: Limit; global: Limit; globalBytes?: Limit } = PUBLIC_UPLOAD_RATE,
  now: () => number = Date.now,
) {
  const perIp = new Map<string, Window>();
  let global: Window = { count: 0, resetAt: 0 };
  let bytes: Window = { count: 0, resetAt: 0 };

  const prune = (t: number) => {
    if (perIp.size < 5000) return;
    for (const [k, w] of perIp) if (w.resetAt <= t) perIp.delete(k);
  };

  return {
    hit(key: string): RateDecision {
      const t = now();
      prune(t);

      if (global.resetAt <= t) global = { count: 0, resetAt: t + limits.global.windowMs };
      let w = perIp.get(key);
      if (!w || w.resetAt <= t) {
        w = { count: 0, resetAt: t + limits.perIp.windowMs };
        perIp.set(key, w);
      }

      if (w.count >= limits.perIp.max) {
        return { ok: false, scope: "ip", retryAfterSec: Math.max(1, Math.ceil((w.resetAt - t) / 1000)) };
      }
      if (global.count >= limits.global.max) {
        return { ok: false, scope: "global", retryAfterSec: Math.max(1, Math.ceil((global.resetAt - t) / 1000)) };
      }
      w.count += 1;
      global.count += 1;
      return { ok: true };
    },

    /** Yazilacak bayti toplam saatlik butceden ayirir; butce asilirsa yazim yapilmaz. */
    reserveBytes(n: number): RateDecision {
      const limit = limits.globalBytes;
      if (!limit) return { ok: true };
      const t = now();
      if (bytes.resetAt <= t) bytes = { count: 0, resetAt: t + limit.windowMs };
      if (bytes.count + n > limit.max) {
        return { ok: false, scope: "global", retryAfterSec: Math.max(1, Math.ceil((bytes.resetAt - t) / 1000)) };
      }
      bytes.count += n;
      return { ok: true };
    },
  };
}

export type UploadRateLimiter = ReturnType<typeof createUploadRateLimiter>;

/* ------------------------------ gecis donemi ------------------------------- */

/**
 * GECIS: canlidaki karbonkompozit teklif formu (ve tarayicilarda onbellekte
 * kalan eski JS) ekleri oturumsuz olarak
 *   POST /storage/uploads/upload?path=quote-requests/<ts>-<ad>&upsert=1
 * ile yukluyor. Bu sekil oturum yoksa genel yukleyiciye DEGIL, ayni sinirli
 * public yukleyiciye yonlenir (path/upsert yok sayilir). Diger her bucket/yol
 * oturumsuz 401 alir. Frontend yeni uca gecip eski paketler dustukten sonra
 * kaldirilacak (bkz. storage/router.ts).
 */
export const LEGACY_PUBLIC_UPLOAD = Object.freeze({ bucket: "uploads", form: "quote-requests" });

export function isLegacyPublicFormUpload(req: FastifyRequest): boolean {
  if (!isPublicUploadFormEnabled(LEGACY_PUBLIC_UPLOAD.form)) return false;
  const params = (req.params ?? {}) as { bucket?: unknown };
  if (params.bucket !== LEGACY_PUBLIC_UPLOAD.bucket) return false;
  const path = (req.query as { path?: unknown } | undefined)?.path;
  if (typeof path !== "string") return false;
  return new RegExp(`^${LEGACY_PUBLIC_UPLOAD.form}/[^/\\\\]+$`).test(path.trim());
}
