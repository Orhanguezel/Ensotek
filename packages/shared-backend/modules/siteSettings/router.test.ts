import { expect, test } from 'bun:test';
import type { FastifyInstance } from 'fastify';
import { registerSiteSettings } from './router';
import { STRICT_SEO_KEYS } from './seo.validation';

test('hiçbir sabit adres aynı adlı arama ayarını gölgelemez', async () => {
  const paths: string[] = [];
  await registerSiteSettings({ get: (path: string) => paths.push(path) } as unknown as FastifyInstance);
  expect(paths).toContain('/site_settings/:key');
  for (const key of STRICT_SEO_KEYS) expect(paths).not.toContain(`/site_settings/${key}`);
});
