import { expect, test } from 'bun:test';
import { experienceYears } from '@ensotek/core/company';
import Fastify from 'fastify';
import { registerCompanyYears } from './companyYears';

test('ziyaretçi hesaplanan yılı, yönetim ham işareti görür', async () => {
  const app = Fastify();
  registerCompanyYears(app);
  const body = { value: { years: '{{experience_years}}+' } };
  app.get('/api/site_settings/hero_stats', async () => body);
  app.get('/api/admin/site-settings/hero_stats', async () => body);
  expect((await app.inject('/api/site_settings/hero_stats?locale=tr')).json()).toEqual({ value: { years: `${experienceYears()}+` } });
  expect((await app.inject('/api/admin/site-settings/hero_stats')).json()).toEqual(body);
  await app.close();
});
