import { fillCompanyYears } from '@ensotek/core/company';
import type { FastifyInstance } from 'fastify';

/**
 * Public responses carry the computed years; admin responses keep the raw markers so that
 * saving a record in the panel never freezes the number. Must be registered before the routes.
 */
export function registerCompanyYears(app: FastifyInstance): void {
  app.addHook('onSend', async (req, _reply, payload) =>
    req.method === 'GET' && typeof payload === 'string' && !/^\/(api\/)?admin(\/|\?|$)/.test(req.url)
      ? fillCompanyYears(payload)
      : payload);
}
