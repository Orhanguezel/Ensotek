// =============================================================
// FILE: src/modules/storage/public-upload.ts
// Oturumsuz, sinirli form eki yukleme: gercek bagimliliklarla baglama.
// Handler: ./public-upload.handler.ts — Kurallar: ./public-upload.policy.ts
// =============================================================
import { randomUUID } from "node:crypto";
import { statfs } from "node:fs/promises";

import { getCloudinaryConfig, uploadBufferAuto, destroyCloudinaryById, localStorageRoot } from "./cloudinary";
import { repoGetByBucketPath, repoInsert, repoIsDup } from "./repository";
import { createPublicFormUploadHandler, type PublicUploadDeps } from "./public-upload.handler";
import {
  LEGACY_PUBLIC_UPLOAD,
  PUBLIC_UPLOAD_MAX_BYTES,
  createUploadRateLimiter,
  isPublicUploadFormEnabled,
} from "./public-upload.policy";

/** Yerel depolama kokunun (yoksa calisma dizininin) bulundugu diskin alani. */
async function localDiskSpace(cfg: Parameters<typeof localStorageRoot>[0]) {
  let st;
  try {
    st = await statfs(localStorageRoot(cfg));
  } catch {
    st = await statfs(process.cwd());
  }
  return { free: Number(st.bavail) * Number(st.bsize), total: Number(st.blocks) * Number(st.bsize) };
}

/** Iki giris (yeni uc + gecis takma adi) ayni hiz siniri sayacini paylasir. */
const deps: PublicUploadDeps = {
  getConfig: getCloudinaryConfig,
  upload: uploadBufferAuto,
  insert: repoInsert,
  findByBucketPath: repoGetByBucketPath,
  isDup: repoIsDup,
  cleanup: destroyCloudinaryById,
  limiter: createUploadRateLimiter(),
  newId: randomUUID,
  maxBytes: PUBLIC_UPLOAD_MAX_BYTES,
  isFormEnabled: isPublicUploadFormEnabled,
  diskSpace: localDiskSpace,
};

/** POST /storage/public-uploads/:form */
export const publicFormUpload = createPublicFormUploadHandler(deps);

/**
 * GECIS takma adi: oturumsuz `POST /storage/uploads/upload?path=quote-requests/...`
 * (eski karbonkompozit teklif formu). Ayni sinirli handler, ayni hiz siniri sayaci.
 */
export const legacyPublicFormUpload = createPublicFormUploadHandler(deps, LEGACY_PUBLIC_UPLOAD.form, {
  skipRejectedFiles: true,
});
