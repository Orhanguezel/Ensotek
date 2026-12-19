import {createResetToken, resetSubject, verifyResetToken, resetLink, resetResponse} from './password-reset';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID } from 'crypto';
import { hash as argonHash } from 'argon2';
import { handleRouteError } from '../_shared';
import { getPrimaryRole } from '../userRoles';
import { sendWelcomeMail, sendPasswordChangedMail, sendMailRaw, escapeMailHtml } from '../mail';
import { telegramNotify } from '../telegram';
import {
  signupBody,
  tokenBody,
  updateBody,
  passwordResetRequestBody,
  passwordResetConfirmBody,
} from './validation';
import {
  repoGetUserByEmail,
  repoGetUserById,
  repoCreateUser,
  repoUpdateUserEmail,
  repoUpdateUserPassword,
  repoConsumePasswordReset,
  repoUpdateLastSignIn,
  repoAssignRole,
  repoEnsureProfileRow,
  repoGetRefreshToken,
  repoRevokeRefreshToken,
  repoRevokeAllUserRefreshTokens,
  repoRotateRefreshToken,
  repoCreatePasswordChangedNotification,
} from './repository';
import {
  type Role,
  type JWTPayload,
  getJWTFromReq,
  bearerFrom,
  setAccessCookie,
  setRefreshCookie,
  clearAuthCookies,
  issueTokens,
  verifyPasswordSmart,
  ACCESS_MAX_AGE,
} from './helpers';

/**
 * Imzasiz kayit yalniz `AUTH_PUBLIC_SIGNUP_ENABLED=1` ile acilir (varsayilan kapali).
 * Kayit e-postayi dogrulamadigi icin acik oldugunda da yalniz `user` rolu verir:
 * istekteki rol ve AUTH_ADMIN_EMAILS listesi yukseltme yapmaz. Yonetici hesabi
 * panelden ya da seed ile acilir.
 */
export const PUBLIC_SIGNUP_ROLE: Role = 'user';

export function publicSignupEnabled(raw: string | undefined = process.env.AUTH_PUBLIC_SIGNUP_ENABLED): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(raw ?? '').trim().toLowerCase());
}

/** POST /auth/signup */
export async function signup(req: FastifyRequest, reply: FastifyReply) {
  try {
    if (!publicSignupEnabled()) {
      req.log.warn({ event: 'auth_signup_disabled' }, 'auth_signup_disabled');
      return reply.status(403).send({ error: { code: 'signup_disabled', message: 'signup_disabled' } });
    }
    const parsed = signupBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: { message: 'invalid_body' } });

    const { email, password } = parsed.data;
    const meta = (parsed.data.options?.data ?? {}) as Record<string, unknown>;
    const full_name = (parsed.data.full_name ?? (typeof meta['full_name'] === 'string' ? meta['full_name'] : undefined)) || undefined;
    const phone = (parsed.data.phone ?? (typeof meta['phone'] === 'string' ? meta['phone'] : undefined)) || undefined;
    const rulesAccepted = parsed.data.rules_accepted === true;

    const exists = await repoGetUserByEmail(email);
    if (exists) return reply.status(409).send({ error: { message: 'user_exists' } });

    const id = randomUUID();
    const password_hash = await argonHash(password);
    await repoCreateUser({ id, email, password_hash, full_name, phone, rules_accepted_at: rulesAccepted ? new Date() : undefined });

    // Istek metadata'si, env ve allowlist rolu yukseltemez (bkz. PUBLIC_SIGNUP_ROLE).
    const assignedRole: Role = PUBLIC_SIGNUP_ROLE;
    await repoAssignRole(id, assignedRole);
    await repoEnsureProfileRow(id, { full_name: full_name ?? null, phone: phone ?? null });

    void sendWelcomeMail({ to: email, user_name: full_name || email.split('@')[0], user_email: email }).catch((err) => req.log?.error?.(err, 'welcome_mail_failed'));
    void telegramNotify({ event: 'new_user', data: { user_name: full_name || email.split('@')[0], user_email: email, role: assignedRole, created_at: new Date().toISOString() } });

    const u = await repoGetUserById(id);
    const { access, refresh } = await issueTokens(req.server, u!, assignedRole);
    setAccessCookie(reply, access);
    setRefreshCookie(reply, refresh);

    return reply.send({
      access_token: access,
      token_type: 'bearer',
      user: {
        id,
        email,
        full_name: full_name ?? null,
        phone: phone ?? null,
        email_verified: 0,
        is_active: 1,
        ecosystem_id: u?.ecosystem_id ?? null,
        role: assignedRole,
      },
    });
  } catch (e) {
    return handleRouteError(reply, req, e, 'auth_signup');
  }
}

/** POST /auth/token */
export async function token(req: FastifyRequest, reply: FastifyReply) {
  try {
    const parsed = tokenBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: { message: 'invalid_body' } });

    const u = await repoGetUserByEmail(parsed.data.email);
    if (!u || !(await verifyPasswordSmart(u.password_hash, parsed.data.password))) {
      return reply.status(401).send({ error: { message: 'invalid_credentials' } });
    }

    await repoUpdateLastSignIn(u.id);
    await repoEnsureProfileRow(u.id);
    const role = await getPrimaryRole(u.id);
    const { access, refresh } = await issueTokens(req.server, u, role);
    setAccessCookie(reply, access);
    setRefreshCookie(reply, refresh);

    return reply.send({
      access_token: access,
      token_type: 'bearer',
      user: {
        id: u.id,
        email: u.email,
        full_name: u.full_name ?? null,
        phone: u.phone ?? null,
        email_verified: u.email_verified,
        is_active: u.is_active,
        ecosystem_id: u.ecosystem_id ?? null,
        role,
      },
    });
  } catch (e) {
    return handleRouteError(reply, req, e, 'auth_token');
  }
}

/** POST /auth/token/refresh */
export async function refresh(req: FastifyRequest, reply: FastifyReply) {
  try {
    const jwt = getJWTFromReq(req);
    const raw = ((req.cookies as Record<string, string | undefined> | undefined)?.refresh_token ?? '').trim();
    if (!raw.includes('.')) return reply.status(401).send({ error: { message: 'no_refresh' } });

    const jti = raw.split('.', 1)[0] ?? '';
    const row = await repoGetRefreshToken(jti);
    if (!row) return reply.status(401).send({ error: { message: 'invalid_refresh' } });
    if (row.revoked_at) return reply.status(401).send({ error: { message: 'refresh_revoked' } });
    if (new Date(row.expires_at).getTime() < Date.now()) return reply.status(401).send({ error: { message: 'refresh_expired' } });

    const { createHash } = await import('crypto');
    const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
    if (row.token_hash !== sha256(raw)) return reply.status(401).send({ error: { message: 'invalid_refresh' } });

    const u = await repoGetUserById(row.user_id);
    if (!u) return reply.status(401).send({ error: { message: 'invalid_user' } });

    const role = await getPrimaryRole(u.id);
    const access = jwt.sign({ sub: u.id, email: u.email ?? undefined, role }, { expiresIn: `${ACCESS_MAX_AGE}s` });
    const newRaw = await repoRotateRefreshToken(raw, u.id);
    setAccessCookie(reply, access);
    setRefreshCookie(reply, newRaw);

    return reply.send({ access_token: access, token_type: 'bearer' });
  } catch (e) {
    return handleRouteError(reply, req, e, 'auth_refresh');
  }
}

/** POST /auth/password-reset/request */
export async function passwordResetRequest(req: FastifyRequest, reply: FastifyReply) {
  try {
    const parsed = passwordResetRequestBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'invalid_body' });

    const u = await repoGetUserByEmail(parsed.data.email.toLowerCase());
    if (u?.email) {
      try {
        const link = resetLink(createResetToken(u));
        await sendMailRaw({to:u.email,subject:'Password reset / Şifre sıfırlama / Passwort zurücksetzen',text:`${link}\nThis link expires in one hour and can be used once.`,html:`<p><a href="${escapeMailHtml(link)}">Password reset / Şifre sıfırlama / Passwort zurücksetzen</a></p><p>1 hour / 1 saat / 1 Stunde</p>`});
      } catch { req.log.error('password_reset_delivery_failed'); }
    }
    return reply.send(resetResponse);
  } catch (e) {
    return handleRouteError(reply, req, e, 'auth_password_reset_request');
  }
}

/** POST /auth/password-reset/confirm */
export async function passwordResetConfirm(req: FastifyRequest, reply: FastifyReply) {
  try {
    const parsed = passwordResetConfirmBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'invalid_body' });

    const id = resetSubject(parsed.data.token);
    const u = id ? await repoGetUserById(id) : null;
    if (!u || !verifyResetToken(parsed.data.token,u) || !await repoConsumePasswordReset(u,parsed.data.password)) {
      return reply.status(400).send({success:false,error:'invalid_or_expired_token'});
    }
    await repoRevokeAllUserRefreshTokens(u.id);

    try { await repoCreatePasswordChangedNotification(u.id); } catch (err) { req.log.error({ err }, 'password_change_notification_failed'); }

    if (u.email) {
      void sendPasswordChangedMail({ to: u.email, user_name: u.email.split('@')[0] }).catch((err) => req.log.error({ err }, 'password_change_mail_failed'));
    }

    return reply.send({ success: true, message: 'Parolanız başarıyla güncellendi.' });
  } catch (e) {
    return handleRouteError(reply, req, e, 'auth_password_reset_confirm');
  }
}

/** GET /auth/user */
export async function me(req: FastifyRequest, reply: FastifyReply) {
  try {
    const jwt = getJWTFromReq(req);
    const t = bearerFrom(req);
    if (!t) return reply.status(401).send({ error: { message: 'no_token' } });

    const p = jwt.verify(t);
    if (p.purpose) throw new Error('invalid_access_token');
    const u = await repoGetUserById(p.sub);
    if (!u) return reply.status(401).send({ error: { message: 'invalid_token' } });
    const role = await getPrimaryRole(p.sub);
    return reply.send({
      user: {
        id: u.id,
        email: u.email ?? null,
        full_name: u.full_name ?? null,
        phone: u.phone ?? null,
        email_verified: u.email_verified,
        is_active: u.is_active,
        ecosystem_id: u.ecosystem_id ?? null,
        role,
      },
    });
  } catch {
    return reply.status(401).send({ error: { message: 'invalid_token' } });
  }
}

/** GET /auth/status */
export async function status(req: FastifyRequest, reply: FastifyReply) {
  const jwt = getJWTFromReq(req);
  const t = bearerFrom(req);
  if (!t) return reply.send({ authenticated: false, is_admin: false });

  try {
    const p = jwt.verify(t);
    if (p.purpose) throw new Error('invalid_access_token');
    const role = await getPrimaryRole(p.sub);
    return reply.send({ authenticated: true, is_admin: role === 'admin', user: { id: p.sub, email: p.email ?? null, role } });
  } catch {
    return reply.send({ authenticated: false, is_admin: false });
  }
}

/** PUT /auth/user */
export async function update(req: FastifyRequest, reply: FastifyReply) {
  try {
    const jwt = getJWTFromReq(req);
    const t = bearerFrom(req);
    if (!t) return reply.status(401).send({ error: { message: 'no_token' } });

    let p: JWTPayload;
    try { p = jwt.verify(t); if (p.purpose) throw new Error('invalid_access_token'); } catch { return reply.status(401).send({ error: { message: 'invalid_token' } }); }

    const parsed = updateBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: { message: 'invalid_body' } });

    const { email, password } = parsed.data as { email?: string; password?: string };

    if (email) { await repoUpdateUserEmail(p.sub, email); p.email = email; }
    if (password) {
      await repoUpdateUserPassword(p.sub, password);
      try { await repoCreatePasswordChangedNotification(p.sub); } catch (err) { req.log.error({ err }, 'password_change_notification_failed'); }
      const targetEmail = email ?? p.email;
      if (targetEmail) {
        void sendPasswordChangedMail({ to: targetEmail, user_name: targetEmail.split('@')[0] }).catch((err) => req.log.error({ err }, 'password_change_mail_failed'));
      }
    }

    const u = await repoGetUserById(p.sub);
    const role = await getPrimaryRole(p.sub);
    return reply.send({
      user: {
        id: p.sub,
        email: p.email ?? null,
        full_name: u?.full_name ?? null,
        phone: u?.phone ?? null,
        email_verified: u?.email_verified ?? 0,
        is_active: u?.is_active ?? 1,
        ecosystem_id: u?.ecosystem_id ?? null,
        role,
      },
    });
  } catch (e) {
    return handleRouteError(reply, req, e, 'auth_update');
  }
}

/** POST /auth/logout */
export async function logout(req: FastifyRequest, reply: FastifyReply) {
  try {
    const raw = ((reply.request?.cookies as Record<string, string | undefined> | undefined)?.refresh_token ?? '').trim();
    if (raw.includes('.')) {
      const jti = raw.split('.', 1)[0] ?? '';
      await repoRevokeRefreshToken(jti);
    }
    clearAuthCookies(reply);
    return reply.status(204).send();
  } catch (e) {
    return handleRouteError(reply, req, e, 'auth_logout');
  }
}
