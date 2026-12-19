// =============================================================
// FILE: src/modules/storage/public-upload.handler.ts
// POST /storage/public-uploads/:form handler'i. Bagimliliklar disaridan gelir;
// gercek baglama ./public-upload.ts, kurallar ./public-upload.policy.ts.
// =============================================================
import type { FastifyReply, FastifyRequest } from "fastify";
import type { MultipartFile } from "@fastify/multipart";

import type { getCloudinaryConfig, uploadBufferAuto, destroyCloudinaryById } from "./cloudinary";
import type { repoGetByBucketPath, repoInsert, repoIsDup, StorageInsertInput } from "./repository";
import { buildPublicUrl } from "./util";
import {
  checkPublicUploadFile,
  clientKeyOf,
  displayNameOf,
  hasEnoughDiskSpace,
  resolvePublicUploadTarget,
  type DiskSpace,
  type UploadRateLimiter,
} from "./public-upload.policy";

export type PublicUploadDeps = {
  getConfig: typeof getCloudinaryConfig;
  upload: typeof uploadBufferAuto;
  insert: typeof repoInsert;
  findByBucketPath: typeof repoGetByBucketPath;
  isDup: typeof repoIsDup;
  cleanup: typeof destroyCloudinaryById;
  limiter: UploadRateLimiter;
  newId: () => string;
  maxBytes: number;
  /** Form bu kurulumda acik mi (PUBLIC_UPLOAD_FORMS). */
  isFormEnabled: (form: string) => boolean;
  /** Yerel surucude yazilacak diskin bos/toplam alani; okunamazsa null (yukleme reddedilir). */
  diskSpace: (cfg: NonNullable<Awaited<ReturnType<typeof getCloudinaryConfig>>>) => Promise<DiskSpace | null>;
};

export type PublicUploadHandlerOptions = {
  /**
   * GECIS: eski teklif formu tek bir ek hata verirse teklifin tamamini gondermiyor.
   * Bu secenekle tur/boyut/kapasite retleri 200 + `skipped` olarak doner; dosya
   * yazilmaz, eski form teklifi eksiz gonderir. Yalniz gecis takma adinda kullanilir.
   */
  skipRejectedFiles?: boolean;
};

type FileRequest = FastifyRequest & {
  file?: (opts?: { limits?: Record<string, number> }) => Promise<MultipartFile | undefined>;
};

const isFileTooLarge = (e: unknown) => {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "FST_REQ_FILE_TOO_LARGE" || code === "FST_FILES_LIMIT" || code === "FST_PARTS_LIMIT";
};

const SKIPPABLE = new Set([413, 415, 429, 507]);

function reject(req: FastifyRequest, reply: FastifyReply, status: number, code: string, form: string, opts?: PublicUploadHandlerOptions) {
  const skipped = Boolean(opts?.skipRejectedFiles && SKIPPABLE.has(status));
  req.log.warn({ event: "public_form_upload_rejected", form, reason: code, status, skipped }, "public_form_upload_rejected");
  if (skipped) {
    return reply.code(200).send({ id: null, url: null, path: null, skipped: true, error: { code, message: code } });
  }
  return reply.code(status).send({ error: { code, message: code } });
}

/**
 * Handler fabrikasi. `fixedForm` verilirse :form parametresi yerine o kullanilir
 * (gecis takma adi).
 */
export function createPublicFormUploadHandler(deps: PublicUploadDeps, fixedForm?: string, opts: PublicUploadHandlerOptions = {}) {
  return async function publicFormUploadHandler(req: FastifyRequest, reply: FastifyReply) {
    const form = fixedForm ?? String((req.params as { form?: unknown } | undefined)?.form ?? "");
    const target = resolvePublicUploadTarget(form);
    if (!target || !deps.isFormEnabled(form)) return reject(req, reply, 404, "upload_form_not_found", form.slice(0, 64));

    const rate = deps.limiter.hit(clientKeyOf(req));
    if (!rate.ok) {
      reply.header("Retry-After", String(rate.retryAfterSec));
      return reject(req, reply, 429, rate.scope === "ip" ? "upload_rate_limited" : "upload_capacity_reached", form, opts);
    }

    const cfg = await deps.getConfig();
    if (!cfg) return reject(req, reply, 501, "storage_not_configured", form);

    let mp: MultipartFile | undefined;
    let buf: Buffer;
    try {
      mp = await (req as FileRequest).file?.({
        limits: { fileSize: deps.maxBytes, files: 1, fields: 10, parts: 12, fieldSize: 1024 },
      });
      if (!mp) return reject(req, reply, 400, "file_required", form);
      buf = await mp.toBuffer();
    } catch (e) {
      if (isFileTooLarge(e)) return reject(req, reply, 413, "file_too_large", form, opts);
      return reject(req, reply, 400, "invalid_multipart_body", form);
    }
    if (buf.length > deps.maxBytes) return reject(req, reply, 413, "file_too_large", form, opts);

    const check = checkPublicUploadFile(mp.filename, mp.mimetype, buf);
    if (!check.ok) {
      return reject(req, reply, check.reason === "empty_file" ? 400 : 415, check.reason, form, opts);
    }

    // Disk doldurma freni: saatlik toplam bayt butcesi ve yerel diskte asgari bos alan.
    if (cfg.driver === "local") {
      let space: DiskSpace | null = null;
      try {
        space = await deps.diskSpace(cfg);
      } catch (err) {
        req.log.error({ err, event: "public_form_upload_disk_check_failed", form }, "public_form_upload_disk_check_failed");
      }
      if (!hasEnoughDiskSpace(space, buf.length)) return reject(req, reply, 507, "storage_low_disk", form, opts);
    }
    const budget = deps.limiter.reserveBytes(buf.length);
    if (!budget.ok) {
      reply.header("Retry-After", String(budget.retryAfterSec));
      return reject(req, reply, 429, "upload_capacity_reached", form, opts);
    }

    // Yol tamamen sunucuda uretilir: istemcinin path/upsert/ad girdisi kullanilmaz.
    const id = deps.newId();
    const fileName = `${id}.${check.ext}`;
    const path = `${target.folder}/${fileName}`;
    const name = displayNameOf(mp.filename);

    try {
      if (await deps.findByBucketPath(target.bucket, path)) {
        return reject(req, reply, 409, "storage_conflict", form);
      }

      const up = await deps.upload(cfg, buf, {
        folder: target.folder,
        publicId: cfg.driver === "local" ? fileName : id,
        mime: check.mime,
      });
      const provider = cfg.driver === "local" ? "local" : "cloudinary";

      const record: StorageInsertInput = {
        id,
        user_id: null,
        name,
        bucket: target.bucket,
        path,
        folder: target.folder,
        mime: check.mime,
        size: buf.length,
        url: up.secure_url || null,
        provider,
        provider_public_id: up.public_id ?? null,
        provider_resource_type: up.resource_type ?? null,
        provider_format: up.format ?? check.ext,
        metadata: { origin: "public_form", form },
      };

      try {
        await deps.insert(record);
      } catch (e) {
        // Kayit yoksa dosya da kalmasin; mevcut kayda asla dokunulmaz (upsert yok).
        await deps.cleanup(up.public_id, up.resource_type ?? undefined, provider).catch(() => undefined);
        if (deps.isDup(e)) return reject(req, reply, 409, "storage_conflict", form);
        throw e;
      }

      req.log.info(
        { event: "public_form_upload_stored", form, bucket: target.bucket, path, size: buf.length, mime: check.mime },
        "public_form_upload_stored",
      );

      return reply.code(201).send({
        id,
        bucket: target.bucket,
        path,
        folder: target.folder,
        name,
        mime: check.mime,
        size: buf.length,
        url: buildPublicUrl(target.bucket, path, up.secure_url, cfg),
      });
    } catch (err) {
      req.log.error({ err, event: "public_form_upload_failed", form }, "public_form_upload_failed");
      return reply.code(500).send({ error: { code: "upload_failed", message: "upload_failed" } });
    }
  };
}
