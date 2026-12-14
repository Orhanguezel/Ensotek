// src/modules/storage/router.ts
import type { FastifyInstance } from "fastify";
import { requireAuth } from "../../middleware/auth";
import { publicServe, uploadToBucket, signPut, signMultipart } from "./controller";

export async function registerStorage(app: FastifyInstance) {
  const B = "/storage";

  app.get(`${B}/:bucket/*`, publicServe);
  app.post(`${B}/:bucket/upload`, { onRequest: requireAuth }, uploadToBucket);
  app.post(`${B}/uploads/sign-put`, { onRequest: requireAuth }, signPut);
  app.post(`${B}/uploads/sign-multipart`, { onRequest: requireAuth }, signMultipart);
}
