import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import Fastify, { type FastifyInstance } from 'fastify';

const created: Array<Record<string, unknown>> = [];
const roles: Array<[string, string]> = [];

mock.module('../_shared', () => ({
  handleRouteError: (reply: { status: (n: number) => { send: (b: unknown) => unknown } }, _req: unknown, e: unknown) =>
    reply.status(500).send({ error: { message: String((e as Error)?.message ?? e) } }),
}));
mock.module('../userRoles', () => ({ getPrimaryRole: mock(async () => 'user') }));
mock.module('../mail', () => ({
  sendWelcomeMail: mock(async () => ({})),
  sendPasswordChangedMail: mock(async () => ({})),
  sendMailRaw: mock(async () => ({})),
  escapeMailHtml: (s: string) => s,
}));
mock.module('../telegram', () => ({ telegramNotify: mock(async () => ({ skipped: true })) }));
mock.module('./password-reset', () => ({
  createResetToken: mock(), resetSubject: mock(), verifyResetToken: mock(), resetLink: mock(), resetResponse: mock(),
}));
mock.module('./repository', () => ({
  repoGetUserByEmail: mock(async () => null),
  repoGetUserById: mock(async (id: string) => ({ id, email: 'x@example.invalid', ecosystem_id: null })),
  repoCreateUser: mock(async (u: Record<string, unknown>) => { created.push(u); }),
  repoUpdateUserEmail: mock(), repoUpdateUserPassword: mock(), repoConsumePasswordReset: mock(),
  repoUpdateLastSignIn: mock(), repoAssignRole: mock(async (id: string, role: string) => { roles.push([id, role]); }),
  repoEnsureProfileRow: mock(async () => {}), repoGetRefreshToken: mock(), repoRevokeRefreshToken: mock(),
  repoRevokeAllUserRefreshTokens: mock(), repoRotateRefreshToken: mock(), repoCreatePasswordChangedNotification: mock(),
}));
mock.module('./helpers', () => ({
  getJWTFromReq: mock(), bearerFrom: mock(), setAccessCookie: mock(), setRefreshCookie: mock(), clearAuthCookies: mock(),
  issueTokens: mock(async (_app: unknown, _u: unknown, role: string) => ({ access: 'access-' + role, refresh: 'refresh' })),
  verifyPasswordSmart: mock(), ACCESS_MAX_AGE: 900,
}));

const { signup, publicSignupEnabled } = await import('./controller');

describe('public signup', () => {
  let app: FastifyInstance;
  const saved = { enabled: process.env.AUTH_PUBLIC_SIGNUP_ENABLED, role: process.env.AUTH_PUBLIC_SIGNUP_ROLE, admins: process.env.AUTH_ADMIN_EMAILS };

  beforeAll(async () => {
    app = Fastify({ logger: false });
    app.post('/auth/signup', signup);
    await app.ready();
  });

  beforeEach(() => {
    created.length = 0;
    roles.length = 0;
    delete process.env.AUTH_PUBLIC_SIGNUP_ENABLED;
    delete process.env.AUTH_PUBLIC_SIGNUP_ROLE;
    delete process.env.AUTH_ADMIN_EMAILS;
  });

  afterAll(async () => {
    await app.close();
    for (const [k, v] of [['AUTH_PUBLIC_SIGNUP_ENABLED', saved.enabled], ['AUTH_PUBLIC_SIGNUP_ROLE', saved.role], ['AUTH_ADMIN_EMAILS', saved.admins]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const body = (extra: Record<string, unknown> = {}) => ({
    email: 'new-user@example.invalid', password: 'test-only-password-123', rules_accepted: true, ...extra,
  });

  it('is closed unless AUTH_PUBLIC_SIGNUP_ENABLED is set, and creates nothing', async () => {
    const res = await app.inject({ method: 'POST', url: '/auth/signup', payload: body() });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('signup_disabled');
    expect(created).toHaveLength(0);
    expect(publicSignupEnabled(undefined)).toBe(false);
    expect(publicSignupEnabled('0')).toBe(false);
    expect(publicSignupEnabled('1')).toBe(true);
  });

  it('gives role user when AUTH_PUBLIC_SIGNUP_ROLE is missing, whatever the request asks', async () => {
    process.env.AUTH_PUBLIC_SIGNUP_ENABLED = '1';
    // Sema yalniz `editor` degerini kabul eder; o da yukseltme yapmaz.
    for (const role of [undefined, 'editor']) {
      roles.length = 0;
      const res = await app.inject({
        method: 'POST', url: '/auth/signup',
        payload: body({ email: `u-${role ?? 'none'}@example.invalid`, ...(role ? { options: { data: { role } } } : {}) }),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().user.role).toBe('user');
      expect(roles).toEqual([[res.json().user.id, 'user']]);
    }
    const admin = await app.inject({
      method: 'POST', url: '/auth/signup', payload: body({ email: 'u-admin@example.invalid', options: { data: { role: 'admin' } } }),
    });
    expect(admin.statusCode).toBe(400);
  });

  it('does not grant admin to an allow-listed e-mail on unverified signup', async () => {
    process.env.AUTH_PUBLIC_SIGNUP_ENABLED = '1';
    process.env.AUTH_ADMIN_EMAILS = 'boss@example.invalid';
    const res = await app.inject({ method: 'POST', url: '/auth/signup', payload: body({ email: 'boss@example.invalid' }) });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.role).toBe('user');
    expect(roles.map(([, r]) => r)).toEqual(['user']);
  });
});
