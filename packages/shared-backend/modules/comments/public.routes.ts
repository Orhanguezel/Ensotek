import type { FastifyInstance } from 'fastify';
import { createPublicComment, listPublicComments, uploadCommentImage } from './public.controller';

export async function registerCommentsPublic(app: FastifyInstance) {
  const pub = { config: { public: true } as const };

  app.get('/comments', pub, listPublicComments);
  app.post('/comments', { config: { public: true, rateLimit: { max: 5, timeWindow: '1 minute' } } }, createPublicComment);
  app.post('/comments/upload-image', { config: { public: true, rateLimit: { max: 10, timeWindow: '1 minute' } } }, uploadCommentImage);
}
