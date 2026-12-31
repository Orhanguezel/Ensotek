import { describe, expect, test } from 'bun:test';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerRateLimit, TRUST_PROXY } from './rateLimit';
import { registerAuth } from '../modules/auth/router';
import { registerContacts } from '../modules/contact/router';
import { registerNewsletter } from '../modules/newsletter/router';

type Routes = (app: FastifyInstance) => Promise<void>;

async function build(routes: Routes) {
  const app = Fastify({ trustProxy: TRUST_PROXY });
  await registerRateLimit(app);
  await app.register(routes, { prefix: '/api' });
  return app;
}

/** An invalid body is refused with 400 before any handler or database is reached. */
async function statuses(app: FastifyInstance, url: string, times: number, forwarded?: (i: number) => string) {
  const out: number[] = [];
  for (let i = 0; i < times; i += 1) {
    const res = await app.inject({
      method: 'POST', url, payload: {}, headers: forwarded ? { 'x-forwarded-for': forwarded(i) } : {},
    });
    out.push(res.statusCode);
  }
  return out;
}

const auth: Routes = async (app) => { await registerAuth(app); };

describe('istek sınırı', () => {
  test('giriş ucu 30 denemeden sonra 429 döner, başka adres etkilenmez', async () => {
    const app = await build(auth);
    const got = await statuses(app, '/api/auth/token', 32, () => '203.0.113.7');
    expect(got.slice(0, 30).includes(429)).toBe(false);
    expect(got.slice(30)).toEqual([429, 429]);
    expect((await statuses(app, '/api/auth/token', 1, () => '203.0.113.8'))[0]).not.toBe(429);
  });

  test('istemcinin yazdığı X-Forwarded-For değeri sınırı aşmaya yaramaz', async () => {
    const app = await build(auth);
    const got = await statuses(app, '/api/auth/token', 31, (i) => `10.1.1.${i}, 203.0.113.7`);
    expect(got[30]).toBe(429);
  });

  test('sunucunun kendi iç istekleri sayılmaz', async () => {
    const app = await build(auth);
    expect((await statuses(app, '/api/auth/token', 40)).includes(429)).toBe(false);
  });

  test('sınır tanımlı olmayan uç sınırlanmaz, yanıt hata kodu taşır', async () => {
    const app = await build(async (api) => {
      api.get('/open', async () => ({ ok: true }));
      api.post('/form', { config: { rateLimit: { max: 1, timeWindow: '1 minute' } } }, async () => ({ ok: true }));
    });
    const headers = { 'x-forwarded-for': '203.0.113.7' };
    for (let i = 0; i < 100; i += 1) expect((await app.inject({ url: '/api/open', headers })).statusCode).toBe(200);
    await app.inject({ method: 'POST', url: '/api/form', headers });
    const res = await app.inject({ method: 'POST', url: '/api/form', headers });
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe('TOO_MANY_REQUESTS');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  test('iletişim ve bülten formları 5 istekten sonra 429 döner', async () => {
    const app = await build(async (api) => { await registerContacts(api); await registerNewsletter(api); });
    for (const url of ['/api/contacts', '/api/newsletter/subscribe']) {
      const got = await statuses(app, url, 6, () => '203.0.113.7');
      expect(got.slice(0, 5).includes(429)).toBe(false);
      expect(got[5]).toBe(429);
    }
  });
});
