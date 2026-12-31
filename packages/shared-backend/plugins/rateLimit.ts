import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * Backends listen on loopback behind one nginx, which appends the real client address to
 * X-Forwarded-For. Only the loopback hop is trusted, so a header sent by the client is ignored.
 */
export const TRUST_PROXY = 'loopback';

/** Calls without a proxy hop come from this server itself (page rendering), not from a visitor. */
export const isInternalAddress = (ip: string): boolean =>
  ip === '::1' || /^(::ffff:)?127\./.test(ip);

/** Must be registered before the routes. Applies only to routes that declare `config.rateLimit`. */
export async function registerRateLimit(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    keyGenerator: (req: FastifyRequest) => req.ip,
    allowList: (req: FastifyRequest) => isInternalAddress(req.ip),
    errorResponseBuilder: () =>
      Object.assign(new Error('too_many_requests'), { statusCode: 429, code: 'TOO_MANY_REQUESTS' }),
  });
}
