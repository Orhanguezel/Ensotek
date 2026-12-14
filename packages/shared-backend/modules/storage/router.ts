// src/modules/storage/router.ts
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAuth } from "../../middleware/auth";
import { publicServe, uploadToBucket, signPut, signMultipart } from "./controller";
import { publicFormUpload, legacyPublicFormUpload } from "./public-upload";
import { isLegacyPublicFormUpload } from "./public-upload.policy";

/** Oturumu olmayan eski teklif formu istekleri (bkz. LEGACY_PUBLIC_UPLOAD). */
const legacyFormUploads = new WeakSet<FastifyRequest>();

/**
 * Genel yukleme ucu oturum ister. Tek istisna gecis donemi icindir: oturumsuz
 * `uploads` + `quote-requests/<dosya>` istegi genel yukleyiciye degil, sinirli
 * public yukleyiciye gider. Gecerli oturumla gelen istek her zaman genel yoldadir.
 * TODO(gecis): karbonkompozit frontend'i /storage/public-uploads/quote-requests'e
 * gecip yayinlandiktan ve eski paketler dustukten sonra bu istisnayi kaldir.
 */
async function requireAuthOrLegacyFormUpload(req: FastifyRequest, reply: FastifyReply) {
  try {
    await requireAuth(req, reply);
  } catch (err) {
    if (isLegacyPublicFormUpload(req)) {
      legacyFormUploads.add(req);
      return;
    }
    throw err;
  }
}

async function uploadToBucketOrLegacy(req: FastifyRequest, reply: FastifyReply) {
  if (legacyFormUploads.has(req)) return legacyPublicFormUpload(req, reply);
  return uploadToBucket(req, reply);
}

export async function registerStorage(app: FastifyInstance) {
  const B = "/storage";

  app.get(`${B}/:bucket/*`, publicServe);

  // Herkese acik form ekleri: sabit hedef, tur/boyut/hiz siniri, rastgele ad, listeleme yok.
  app.post(`${B}/public-uploads/:form`, publicFormUpload);

  app.post(`${B}/:bucket/upload`, { onRequest: requireAuthOrLegacyFormUpload }, uploadToBucketOrLegacy);
  app.post(`${B}/uploads/sign-put`, { onRequest: requireAuth }, signPut);
  app.post(`${B}/uploads/sign-multipart`, { onRequest: requireAuth }, signMultipart);
}
