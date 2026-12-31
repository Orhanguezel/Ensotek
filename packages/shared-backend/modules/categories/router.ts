import type { FastifyInstance } from 'fastify';
import { pickRequestLocale } from '../_shared/request-locale';
import { repoListCategories, repoGetCategoryById } from './repository';

export async function registerCategories(app: FastifyInstance) {
  app.get('/categories', async (req) => {
    const locale = pickRequestLocale(req, (req.query as { locale?: string } | undefined)?.locale, 'tr');
    return repoListCategories({ locale });
  });

  app.get('/categories/:id', async (req) => {
    const { id } = req.params as { id: string };
    const locale = pickRequestLocale(req, (req.query as { locale?: string } | undefined)?.locale, 'tr');
    return repoGetCategoryById(id, locale);
  });
}
