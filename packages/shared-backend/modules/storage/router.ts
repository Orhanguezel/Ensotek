// src/modules/storage/router.ts
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAuth } from "../../middleware/auth";
import { requireRoles, type AppRole } from "../../middleware/roles";
import { publicServe, uploadToBucket, signPut, signMultipart } from "./controller";
import { publicFormUpload, legacyPublicFormUpload } from "./public-upload";
import { isLegacyPublicFormUpload } from "./public-upload.policy";

/**
 * Genel depolama yazma rolleri. Oturum tek basina yetmez: sitelerde imzasiz kayit
 * (`/auth/signup`) `user` rollu oturum verebilir. Panel ve ERP koprusu admin rollu.
 */
export const STORAGE_WRITER_ROLES: readonly AppRole[] = Object.freeze(["admin", "editor"]);

/** Oturumu olmayan ya da yazar rolu olmayan eski teklif formu istekleri. */
const legacyFormUploads = new WeakSet<FastifyRequest>();

async function requireStorageWriter(req: FastifyRequest, reply: FastifyReply) {
  await requireAuth(req, reply);
  await requireRoles(req, reply, [...STORAGE_WRITER_ROLES]);
}

/**
 * Genel yukleme ucu yazar rolu (admin/editor) ister. Tek istisna gecis donemi
 * icindir: yazar olmayan (oturumsuz ya da `user` rollu) `uploads` +
 * `quote-requests/<dosya>` istegi genel yukleyiciye degil, sinirli public
 * yukleyiciye gider; bu istisna yalniz `quote-requests` formu bu kurulumda
 * acikken (PUBLIC_UPLOAD_FORMS) gecerlidir.
 * TODO(gecis): karbonkompozit frontend'i /storage/public-uploads/quote-requests'e
 * gecip yayinlandiktan ve eski paketler dustukten sonra bu istisnayi kaldir.
 */
async function requireWriterOrLegacyFormUpload(req: FastifyRequest, reply: FastifyReply) {
  try {
    await requireStorageWriter(req, reply);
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

  // Herkese acik form ekleri: yalniz PUBLIC_UPLOAD_FORMS ile acilan formlar,
  // sabit hedef, tur/boyut/hiz/bayt siniri, rastgele ad, listeleme yok.
  app.post(`${B}/public-uploads/:form`, publicFormUpload);

  app.post(`${B}/:bucket/upload`, { onRequest: requireWriterOrLegacyFormUpload }, uploadToBucketOrLegacy);
  app.post(`${B}/uploads/sign-put`, { onRequest: requireStorageWriter }, signPut);
  app.post(`${B}/uploads/sign-multipart`, { onRequest: requireStorageWriter }, signMultipart);
}
