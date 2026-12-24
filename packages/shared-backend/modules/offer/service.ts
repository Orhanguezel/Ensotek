// =============================================================
// FILE: src/modules/offer/service.ts
// MOE Kompozit – Offer Module Service
//   - PDF (Puppeteer) → uploads/offers/*.pdf
//   - Fallback txt dosyası (pdf-error.txt)
//   - Email templates + notifications
//   - ✅ PDF için product isimlerini i18n tablodan çeker (locale fallback)
//   - ✅ pdf_url DB'de RELATIVE saklanır, e-mail/template için ABSOLUTE üretilir
//   - ✅ site_settings locale-aware okuma (offer.locale → prefix → de → en → tr)
// =============================================================

import puppeteer from 'puppeteer';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'crypto';
import { eq, and, inArray, desc } from 'drizzle-orm';

import { db } from '../../db/client';
import { siteSettings } from '../siteSettings/schema';
import { notifications, type NotificationType } from '../notifications/schema';
import { users } from "../auth/schema";
import { userRoles } from '../userRoles/schema';
import { sendMailRaw } from '../mail';
import { renderEmailTemplateByKey } from '../emailTemplates/service';

import { offersTable, type OfferRow } from './schema';
import { updateOffer } from './repository';
import { renderOfferPdfHtml, type PdfTemplateContext } from './pdfTemplate';

/**
 * Teklif PDF sablonu — SITE BAZLI takilabilir.
 *
 * NEDEN KAYIT MEKANIZMASI: teklif PDF'i musteriye giden resmi ticari belge ve
 * her markanin kendi tasarimi var (Ensotek ile MOE Kompozit sablonlari ~200
 * satir farkli: farkli CSS siniflari, farkli baslik duzeni, farkli metinler).
 * Bunlari tek dosyada birlestirmek yanlis soyutlama olurdu — biri digerinin
 * ustkumesi degil, iki ayri tasarim.
 *
 * Cozum: MANTIK tek modulde (bu dosya), MARKA SABLONU disaridan enjekte edilir.
 * Site kendi sablonunu acilista kaydeder:
 *
 *   import { setOfferPdfRenderer } from '@ensotek/shared-backend/modules/offer/service';
 *   import { renderOfferPdfHtml } from './offer-pdf-template';
 *   setOfferPdfRenderer(renderOfferPdfHtml);
 *
 * Kaydetmeyen site shared'daki varsayilan sablonu kullanir.
 */
type OfferPdfRenderer = (ctx: PdfTemplateContext) => Promise<string>;
let offerPdfRenderer: OfferPdfRenderer = renderOfferPdfHtml;

export function setOfferPdfRenderer(fn: OfferPdfRenderer): void {
  offerPdfRenderer = fn;
}

import { telegramNotify } from '../telegram/helpers/telegram.notifier';

// ✅ Product schema (i18n)
import { products, productI18n } from '../products/schema';

import type { OfferListItem } from './repository';

// -------------------------------------------------------------
// Dosya yolları (FS) + local storage path
// -------------------------------------------------------------

const UPLOADS_ROOT_DIR = path.resolve(process.cwd(), 'uploads');
const OFFERS_DIR = path.join(UPLOADS_ROOT_DIR, 'offers');

async function ensureOffersDir() {
  await fs.mkdir(OFFERS_DIR, { recursive: true });
}

// -------------------------------------------------------------
// Puppeteer executable path resolution
// -------------------------------------------------------------

const POSSIBLE_EXECUTABLE_PATHS: string[] = [
  process.env.PUPPETEER_EXECUTABLE_PATH || '',
  process.env.CHROME_PATH || '',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
].filter(Boolean);

function resolvePuppeteerExecutable(): string | undefined {
  for (const p of POSSIBLE_EXECUTABLE_PATHS) {
    if (fsSync.existsSync(p)) {
      console.log('[offer] Using puppeteer executable:', p);
      return p;
    }
  }
  console.warn(
    '[offer] No explicit puppeteer executable found, Puppeteer will use its bundled browser (if installed).',
  );
  return undefined;
}

// -------------------------------------------------------------
// Locale helpers (offer.locale → prefix → de → en → tr)
// -------------------------------------------------------------

function uniq(arr: string[]) {
  return Array.from(new Set(arr.filter(Boolean)));
}

function buildLocaleCandidates(rawLocale?: string | null): string[] {
  const lc = (rawLocale || '').trim();
  const langPart = lc.includes('-') ? lc.split('-')[0] : lc;

  // ✅ yorumla uyumlu + pratik sıra:
  // - offer locale (de-DE)
  // - prefix (de)
  // - de → en → tr fallback
  return uniq([lc, langPart, 'de', 'en', 'tr'].map((x) => x?.trim()).filter(Boolean));
}

// -------------------------------------------------------------
// site_settings helpers (locale-aware + fallback)
// -------------------------------------------------------------

async function getSiteSettingValue(key: string, locale?: string | null): Promise<unknown | null> {
  const candidates = [...buildLocaleCandidates(locale), '*'];

  // locale zorunlu olduğu için: aynı key için candidate locale’leri çek
  const rows = await db
    .select({
      locale: siteSettings.locale,
      value: siteSettings.value,
    })
    .from(siteSettings)
    .where(and(eq(siteSettings.key, key), inArray(siteSettings.locale, candidates)))
    .orderBy(desc(siteSettings.updated_at))
    .limit(50);

  if (!rows.length) return null;

  for (const loc of candidates) {
    const hit = rows.find((r) => r.locale === loc);
    if (typeof hit !== 'undefined') return hit.value ?? null;
  }

  return null;
}

function parseToStringArray(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/[;,]+/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [String(value)].filter(Boolean);
}

async function getOffersAdminEmails(locale?: string | null): Promise<string[]> {
  const raw = await getSiteSettingValue('offers_admin_email', locale);
  return parseToStringArray(raw);
}

async function getOffersAdminUserIds(locale?: string | null): Promise<string[]> {
  const raw = await getSiteSettingValue('offers_admin_user_ids', locale);
  const ids = parseToStringArray(raw);
  if (ids.length > 0) return ids;

  // Fallback: tüm admin rolündeki kullanıcılar
  const admins = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.user_id, users.id))
    .where(eq(userRoles.role, 'admin'));
  return admins.map((u) => u.id);
}

// -------------------------------------------------------------
// URL helpers (relative ↔ absolute)
// -------------------------------------------------------------

function normalizeBaseUrl(v: string): string {
  return v.trim().replace(/\/+$/, '');
}

function ensureLeadingSlash(p: string): string {
  const s = (p || '').trim();
  if (!s) return '/';
  return s.startsWith('/') ? s : `/${s}`;
}

function isAbsoluteUrl(u: string): boolean {
  return /^https?:\/\//i.test(u);
}

function joinUrl(base: string, p: string): string {
  const b = normalizeBaseUrl(base);
  const pathPart = ensureLeadingSlash(p);
  return `${b}${pathPart}`;
}

async function getPublicBaseUrl(locale?: string | null): Promise<string | null> {
  // DB’den oku (seed: public_base_url)
  const raw = await getSiteSettingValue('public_base_url', locale);
  if (typeof raw === 'string' && raw.trim()) return normalizeBaseUrl(raw);

  // opsiyonel env fallback
  if (process.env.PUBLIC_BASE_URL && process.env.PUBLIC_BASE_URL.trim()) {
    return normalizeBaseUrl(process.env.PUBLIC_BASE_URL);
  }

  return null;
}

async function toAbsolutePublicUrl(
  maybeRelative: string | null | undefined,
  locale?: string | null,
): Promise<string | null> {
  if (!maybeRelative) return null;
  const u = String(maybeRelative).trim();
  if (!u) return null;
  if (isAbsoluteUrl(u)) return u;

  const base = await getPublicBaseUrl(locale);
  if (!base) return u; // base yoksa relative bırak
  return joinUrl(base, u);
}

/**
 * local storage base url: seed’de var (storage_local_base_url=/uploads)
 * Eğer boşsa fallback: /uploads
 */
async function getStorageLocalBaseUrl(locale?: string | null): Promise<string> {
  const raw = await getSiteSettingValue('storage_local_base_url', locale);
  if (typeof raw === 'string' && raw.trim()) return ensureLeadingSlash(raw.trim());
  return '/uploads';
}

// -------------------------------------------------------------
// form_data helper
// -------------------------------------------------------------

function parseJsonRecord(v: unknown): Record<string, unknown> | null {
  if (!v) return null;
  if (typeof v === 'object') return v as Record<string, unknown>;
  if (typeof v !== 'string') return null;
  try {
    const parsed = JSON.parse(v);
    if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>;
    return { raw: parsed };
  } catch {
    return null;
  }
}

/**
 * form_data.attachments → "📎 Ekler" satirlari. Bildirimde yoksa ekler admin'e
 * hic ulasmiyor sayilir (2026-10-15: STL dosyasi geldigi halde gorulmedi).
 */
function formatAttachmentLines(rawFormData: unknown): string {
  const fd = parseJsonRecord(rawFormData);
  const list = Array.isArray(fd?.attachments) ? (fd!.attachments as unknown[]) : [];
  const lines = list
    .map((a) => {
      const r = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
      const name = pickFirstString(r.name, r.path) ?? 'dosya';
      const url = pickFirstString(r.url);
      return url ? `- ${name}: ${url}` : `- ${name}`;
    })
    .filter(Boolean);
  return lines.length ? `📎 Ekler (${lines.length}):\n${lines.join('\n')}` : '';
}

function pickFirstString(...vals: unknown[]): string | null {
  for (const v of vals) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

// -------------------------------------------------------------
// Product name resolve (i18n)
// -------------------------------------------------------------

async function getProductTitleById(opts: {
  productId: string;
  locale?: string | null;
}): Promise<string | null> {
  const { productId, locale } = opts;
  const candidates = buildLocaleCandidates(locale);

  try {
    const rows = await db
      .select({
        locale: productI18n.locale,
        title: productI18n.title,
      })
      .from(productI18n)
      .where(and(eq(productI18n.product_id, productId), inArray(productI18n.locale, candidates)));

    for (const loc of candidates) {
      const hit = rows.find((r) => r.locale === loc);
      if (hit?.title) return hit.title;
    }

    const base = await db
      .select({ id: products.id })
      .from(products)
      .where(eq(products.id, productId))
      .limit(1);

    if (!base.length) return null;
    return null;
  } catch (err) {
    console.error('offer:getProductTitleById_failed', err);
    return null;
  }
}

// -------------------------------------------------------------
// Notifications helper
// -------------------------------------------------------------

async function createNotificationForAdmins(opts: {
  title: string;
  message: string;
  type: NotificationType;
  locale?: string | null;
}) {
  const adminUserIds = await getOffersAdminUserIds(opts.locale);
  if (!adminUserIds.length) return;

  const rows = adminUserIds.map((uid) => ({
    id: randomUUID(),
    user_id: uid,
    title: opts.title,
    message: opts.message,
    type: opts.type,
  }));

  await db.insert(notifications).values(rows);
}

// -------------------------------------------------------------
// PDF üretim (Puppeteer) – HTML → Uint8Array
// -------------------------------------------------------------

export async function generateOfferPdfBuffer(
  offer: OfferRow & {
    site_name?: string | null;
    product_name?: string | null;
    service_name?: string | null;
  },
): Promise<Uint8Array> {
  const html = await offerPdfRenderer(offer);

  const execPath = resolvePuppeteerExecutable();

  const launchOptions: Parameters<typeof puppeteer.launch>[0] = {
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  };

  if (execPath) {
    (launchOptions as any).executablePath = execPath;
  }

  const browser = await puppeteer.launch(launchOptions);

  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.waitForNetworkIdle({ idleTime: 500 });

    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: {
        top: '20mm',
        right: '15mm',
        bottom: '20mm',
        left: '15mm',
      },
    });

    return pdfBuffer;
  } finally {
    await browser.close();
  }
}

// -------------------------------------------------------------
// PDF / TXT'i diske kaydet – uploads/offers
// DB: pdf_url RELATIVE saklanır (örn: /uploads/offers/x.pdf)
// -------------------------------------------------------------

async function saveOfferFileToLocalStorage(
  buffer: Uint8Array | Buffer,
  fileName: string,
  locale?: string | null,
): Promise<{ pdf_url: string; pdf_asset_id: string | null }> {
  await ensureOffersDir();

  const safeName = fileName.replace(/[^A-Za-z0-9_.-]/g, '-') || `offer-${Date.now()}.pdf`;
  const absPath = path.join(OFFERS_DIR, safeName);

  await fs.writeFile(absPath, buffer);

  const baseUploads = await getStorageLocalBaseUrl(locale); // default: /uploads
  const pdf_url = `${baseUploads.replace(/\/+$/, '')}/offers/${safeName}`;

  return {
    pdf_url, // ✅ RELATIVE (DB)
    pdf_asset_id: null,
  };
}

async function saveOfferErrorFile(
  offerId: string,
  err: unknown,
  locale?: string | null,
): Promise<{ pdf_url: string; pdf_asset_id: string | null }> {
  const text = [
    `PDF generation failed for offer ${offerId}.`,
    '',
    'Error:',
    err instanceof Error ? err.message : String(err),
    '',
    'This file is created as a fallback placeholder.',
  ].join('\n');

  const buffer = Buffer.from(text, 'utf8');
  const fileName = `${offerId}-pdf-error.txt`;

  return saveOfferFileToLocalStorage(buffer, fileName, locale);
}

// -------------------------------------------------------------
// Teklif için PDF üret + offers tablosuna pdf_url/pdf_asset_id yaz
// -------------------------------------------------------------

export async function generateAndAttachOfferPdf(
  offer: OfferRow,
): Promise<{ pdf_url: string | null; pdf_asset_id: string | null }> {
  const siteTitleRaw = await getSiteSettingValue('site_title', offer.locale ?? null);
  const siteName = (typeof siteTitleRaw === 'string' && siteTitleRaw) || 'Ensotek';

  const productId = offer.product_id ?? null;

  const [product_name] = await Promise.all([
    productId
      ? getProductTitleById({ productId, locale: offer.locale ?? null })
      : Promise.resolve(null),
  ]);

  try {
    const buffer = await generateOfferPdfBuffer({
      ...offer,
      site_name: siteName,
      product_name,
      service_name: null,
    });

    const fileName = (offer.offer_no || `offer-${offer.id}`) + '.pdf';

    const { pdf_url, pdf_asset_id } = await saveOfferFileToLocalStorage(
      buffer,
      fileName,
      offer.locale ?? null,
    );

    await updateOffer(offer.id, { pdf_url, pdf_asset_id } as any);

    return { pdf_url, pdf_asset_id };
  } catch (err) {
    console.error('generateAndAttachOfferPdf_failed', err);

    const { pdf_url, pdf_asset_id } = await saveOfferErrorFile(offer.id, err, offer.locale ?? null);

    await updateOffer(offer.id, { pdf_url, pdf_asset_id } as any);

    return { pdf_url, pdf_asset_id };
  }
}

// -------------------------------------------------------------
// Mail helper – kompozit icin kod-temelli dar mail seti
// -------------------------------------------------------------

type OfferEmailContext = {
  offer: OfferRow;
  pdf_url?: string | null;
  pdf_asset_id?: string | null;
};

type OfferMailContext = {
  customer_name: string;
  company_name?: string | null;
  offer_no?: string | null;
  email: string;
  phone?: string | null;
  currency?: string | null;
  net_total?: string | number | null;
  vat_rate?: string | number | null;
  vat_total?: string | number | null;
  shipping_total?: string | number | null;
  gross_total?: string | number | null;
  valid_until?: string | null;
  pdf_url?: string | null;
  locale?: string | null;
  offer_id?: string | null;
  country_code?: string | null;
  message?: string | null;
  // Teklif TALEBI mailinde musterinin formda doldurdugu her alan gorunmeli:
  subject?: string | null;
  product_id?: string | null;
  service_id?: string | null;
  form_data?: string | null;
  consent_marketing?: boolean | number | null;
  consent_terms?: boolean | number | null;
};

function escapeMailHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function renderPricingBlock(input: OfferMailContext): string {
  const rows = [
    ['Para Birimi', input.currency ?? '-'],
    ['Net Toplam', input.net_total ?? '-'],
    ['KDV Oranı', input.vat_rate ?? '-'],
    ['KDV Toplamı', input.vat_total ?? '-'],
    ['Sevkiyat', input.shipping_total ?? '-'],
    ['Genel Toplam', input.gross_total ?? '-'],
    ['Geçerlilik', input.valid_until ?? '-'],
  ]
    .map(([label, value]) => `<tr><td style="padding:6px 10px;font-weight:600">${label}</td><td style="padding:6px 10px">${escapeMailHtml(String(value))}</td></tr>`)
    .join('');

  return `<table style="border-collapse:collapse;width:100%">${rows}</table>`;
}

async function getOfferMailSiteName(locale?: string | null): Promise<string> {
  const raw = await getSiteSettingValue('site_title', locale);
  return typeof raw === 'string' && raw.trim() ? raw.trim() : 'MOE Kompozit';
}

async function sendKompozitOfferCustomerMail(input: OfferMailContext) {
  const siteName = await getOfferMailSiteName(input.locale);
  const subject = `${siteName} teklifiniz hazır`;
  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#111827">
      <h2>Teklifiniz hazır</h2>
      <p>Merhaba ${escapeMailHtml(input.customer_name)},</p>
      <p>${escapeMailHtml(siteName)} ekibi teklif kaydınızı hazırladı.</p>
      ${renderPricingBlock(input)}
      ${
        input.pdf_url
          ? `<p style="margin-top:16px"><a href="${escapeMailHtml(input.pdf_url)}">Teklif dosyasını görüntüle</a></p>`
          : ''
      }
    </div>
  `;

  await sendMailRaw({ to: input.email, subject, html });
}

async function sendKompozitOfferAdminMail(input: OfferMailContext, to: string) {
  const siteName = await getOfferMailSiteName(input.locale);
  const subject = `[${siteName}] Teklif gönderildi`;
  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#111827">
      <h2>Müşteriye teklif gönderildi</h2>
      <p><strong>Müşteri:</strong> ${escapeMailHtml(input.customer_name)}</p>
      <p><strong>E-posta:</strong> ${escapeMailHtml(input.email)}</p>
      <p><strong>Teklif No:</strong> ${escapeMailHtml(input.offer_no || input.offer_id || '-')}</p>
      ${renderPricingBlock(input)}
      ${
        input.pdf_url
          ? `<p style="margin-top:16px"><a href="${escapeMailHtml(input.pdf_url)}">PDF bağlantısı</a></p>`
          : ''
      }
    </div>
  `;

  await sendMailRaw({ to, subject, html });
}

/** product_id -> okunabilir urun basligi. Cozulemezse id'yi dondurur (bilgi kaybolmasin). */
async function resolveProductTitle(productId: string | null | undefined, locale: string | null | undefined): Promise<string | null> {
  if (!productId) return null;
  try {
    const rows = await db
      .select({ title: productI18n.title, locale: productI18n.locale })
      .from(productI18n)
      .where(eq(productI18n.product_id, productId));
    if (!rows.length) return productId;
    const wanted = (locale ?? 'tr').toLowerCase();
    const hit = rows.find((r) => (r.locale ?? '').toLowerCase() === wanted) ?? rows[0];
    return hit?.title ? `${hit.title}` : productId;
  } catch {
    return productId;
  }
}

/**
 * form_data serbest JSON: formun ek alanlari burada tasiniyor ve daha once maile
 * HIC yansimiyordu. Duz anahtar/deger satirlarina acilir; JSON degilse ham metin.
 */
function expandFormData(raw: string | null | undefined): Array<[string, string]> {
  if (!raw) return [];
  const text = String(raw).trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.entries(parsed as Record<string, unknown>)
        .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
        .map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)] as [string, string]);
    }
  } catch {
    // JSON degil — ham metin olarak goster
  }
  return [['Ek form verisi', text]];
}

/**
 * Teklif talebi admin maili — ONCE veritabani sablonu, YOKSA koddaki HTML.
 *
 * NEDEN IKI MOD: ensotek_de sablon tabanli (locale'e duyarli, panelden
 * duzenlenebilir — daha iyi), diger siteler kodda sabit HTML kullaniyordu.
 * Modulu tek kopyaya indirirken ikisi de desteklenmeli ki hicbir sitenin
 * davranisi bozulmasin ve kimse sablon seed'i yapmak zorunda kalmasin.
 *
 * ensotek_de'nin eski kodunda su satir vardi:
 *   if (!rendered || rendered.missing_variables.length > 0) return;
 * Yani sablonda TEK bir degisken eksikse mail HIC gitmiyor ve loglanmiyordu —
 * sessiz kayip. Burada eksik degisken kod HTML'ine DUSURUR, sessizce yutmaz.
 */
async function renderOfferRequestTemplate(
  input: OfferMailContext,
): Promise<{ subject: string; html: string } | null> {
  try {
    const rendered = await renderEmailTemplateByKey(
      'offer_request_received_admin',
      {
        customer_name: input.customer_name,
        company_name: input.company_name ?? '-',
        email: input.email,
        phone: input.phone ?? '-',
        offer_id: input.offer_id ?? '-',
        message: input.message ?? '-',
        country_code: input.country_code ?? '-',
        subject: input.subject ?? '-',
        service_id: input.service_id ?? '-',
        form_data: input.form_data ?? '-',
        locale: input.locale ?? '-',
      },
      input.locale ?? null,
    );
    if (!rendered) return null;
    if (rendered.missing_variables?.length) {
      console.warn(
        'offer_request_template_missing_variables',
        rendered.missing_variables,
        '— kod sablonuna dusuluyor',
      );
      return null;
    }
    return { subject: rendered.subject, html: rendered.html };
  } catch (err) {
    console.warn('offer_request_template_render_failed', err);
    return null;
  }
}

async function sendKompozitOfferRequestAdminMail(input: OfferMailContext, to: string) {
  const fromTemplate = await renderOfferRequestTemplate(input);
  if (fromTemplate) {
    await sendMailRaw({ to, subject: fromTemplate.subject, html: fromTemplate.html });
    return;
  }

  const siteName = await getOfferMailSiteName(input.locale);
  const subject = `[${siteName}] Yeni teklif talebi`;
  const productTitle = await resolveProductTitle(input.product_id, input.locale);
  const evet = (v: unknown) => (v === true || v === 1 || v === '1' ? 'Evet' : 'Hayır');

  // Musterinin formda doldurdugu HER alan burada olmali; eksik alan = kaybolan bilgi.
  const rows = [
    ['Müşteri', input.customer_name],
    ['Firma', input.company_name ?? '-'],
    ['E-posta', input.email],
    ['Telefon', input.phone ?? '-'],
    ['Ülke', input.country_code ?? '-'],
    ['Konu', input.subject ?? '-'],
    ['Mesaj', input.message ?? '-'],
    ['Ürün', productTitle ?? '-'],
    ['Hizmet', input.service_id ?? '-'],
    ...expandFormData(input.form_data),
    ['Pazarlama izni', evet(input.consent_marketing)],
    ['Şartlar onayı', evet(input.consent_terms)],
    ['Dil', input.locale ?? '-'],
    ['Teklif ID', input.offer_id ?? '-'],
  ]
    .map(([label, value]) => `<tr><td style="padding:6px 10px;font-weight:600">${label}</td><td style="padding:6px 10px">${escapeMailHtml(String(value))}</td></tr>`)
    .join('');

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#111827">
      <h2>Yeni teklif talebi</h2>
      <table style="border-collapse:collapse;width:100%">${rows}</table>
    </div>
  `;

  await sendMailRaw({ to, subject, html });
}

async function sendCustomerOfferMail(ctx: OfferEmailContext): Promise<boolean> {
  const o = ctx.offer;
  const pdfAbs = await toAbsolutePublicUrl(ctx.pdf_url ?? o.pdf_url ?? null, o.locale ?? null);

  await sendKompozitOfferCustomerMail({
    customer_name: o.customer_name,
    company_name: o.company_name,
    offer_no: o.offer_no ?? o.id,
    email: o.email,
    phone: o.phone,
    currency: o.currency,
    net_total: o.net_total,
    vat_rate: (o as any).vat_rate ?? null,
    vat_total: o.vat_total,
    shipping_total: (o as any).shipping_total ?? null,
    gross_total: o.gross_total,
    valid_until:
      o.valid_until instanceof Date ? o.valid_until.toISOString().substring(0, 10) : null,
    pdf_url: pdfAbs,
    locale: o.locale ?? null,
  });

  return true;
}

async function sendAdminOfferMail(ctx: OfferEmailContext): Promise<boolean> {
  const o = ctx.offer;
  const adminEmails = await getOffersAdminEmails(o.locale ?? null);
  if (!adminEmails.length) return false;

  const pdfAbs = await toAbsolutePublicUrl(ctx.pdf_url ?? o.pdf_url ?? null, o.locale ?? null);

  for (const to of adminEmails) {
    await sendKompozitOfferAdminMail(
      {
        customer_name: o.customer_name,
        company_name: o.company_name,
        offer_no: o.offer_no ?? o.id,
        email: o.email,
        phone: o.phone,
        currency: o.currency,
        net_total: o.net_total,
        vat_rate: (o as any).vat_rate ?? null,
        vat_total: o.vat_total,
        shipping_total: (o as any).shipping_total ?? null,
        gross_total: o.gross_total,
        valid_until:
          o.valid_until instanceof Date ? o.valid_until.toISOString().substring(0, 10) : null,
        pdf_url: pdfAbs,
        locale: o.locale ?? null,
      },
      to,
    );
  }

  return true;
}

// -------------------------------------------------------------
// Public form submit → admin'e notification + opsiyonel mail
// -------------------------------------------------------------

export async function triggerNewOfferNotifications(offer: OfferRow) {
  const title = 'Yeni Teklif Talebi';
  const message = `Yeni teklif talebi oluşturuldu.
Müşteri: ${offer.customer_name}
E-posta: ${offer.email}
Teklif ID: ${offer.id}`;

  await createNotificationForAdmins({
    title,
    message,
    type: 'offer_created' as NotificationType,
    locale: offer.locale ?? null,
  });

  try {
    await telegramNotify({
      event: 'new_offer_request',
      data: {
        customer_name: offer.customer_name,
        customer_email: offer.email,
        customer_phone: offer.phone ?? '',
        company_name: offer.company_name ?? '',
        subject: offer.subject ?? '',
        product_service: offer.subject ?? '',
        message: [offer.message ?? '', formatAttachmentLines(offer.form_data)]
          .filter(Boolean)
          .join('\n\n'),
        offer_id: offer.id,
        offer_no: offer.offer_no ?? '',
        created_at: offer.created_at,
      },
    });
  } catch (err) {
    console.error('offer_request_telegram_failed', err);
  }

  try {
    const adminEmails = await getOffersAdminEmails(offer.locale ?? null);
    if (!adminEmails.length) return;

    for (const to of adminEmails) {
      await sendKompozitOfferRequestAdminMail(
        {
          customer_name: offer.customer_name,
          company_name: offer.company_name,
          email: offer.email,
          phone: offer.phone,
          offer_id: offer.id,
          message: offer.message,
          country_code: (offer as any).country_code ?? null,
          locale: offer.locale ?? null,
          subject: (offer as any).subject ?? null,
          product_id: (offer as any).product_id ?? null,
          service_id: (offer as any).service_id ?? null,
          form_data: (offer as any).form_data ?? null,
          consent_marketing: (offer as any).consent_marketing ?? null,
          consent_terms: (offer as any).consent_terms ?? null,
        },
        to,
      );
    }
  } catch (err) {
    console.error('offer_request_admin_mail_failed', err);
    // Teklif ticari olarak en degerli talep — mail dusmezse SESSIZ KALMAMALI.
    // Telegram hatti ayakta oldugu icin alarm oradan verilir; telegramNotify
    // kendi hatasini yutar, bu yuzden buradan yeni bir hata firlamaz.
    try {
      await telegramNotify({
        title: '⚠️ Teklif talebi maili GONDERILEMEDI',
        message: [
          `Teklif ID: ${offer.id}`,
          `Musteri: ${offer.customer_name}`,
          `E-posta: ${offer.email}`,
          `Telefon: ${offer.phone ?? '-'}`,
          `Firma: ${offer.company_name ?? '-'}`,
          `Konu: ${offer.subject ?? '-'}`,
          '',
          `Sebep: ${String((err as Error)?.message ?? err).slice(0, 300)}`,
          '',
          'Talep veritabaninda KAYITLI — panelden gorulebilir.',
        ].join('\n'),
        type: 'new_offer_request',
      });
    } catch (alarmErr) {
      console.error('offer_request_mail_failure_alarm_failed', alarmErr);
    }
  }
}

// -------------------------------------------------------------
// Admin → "Teklifi Gönder" aksiyonu
// -------------------------------------------------------------

export async function sendOfferEmailsAndNotifications(
  offer: OfferRow,
  opts: { pdf_url?: string | null; pdf_asset_id?: string | null },
): Promise<{ customerSent: boolean; adminSent: boolean }> {
  const pdf_url = opts.pdf_url ?? offer.pdf_url ?? null;
  const pdf_asset_id = opts.pdf_asset_id ?? offer.pdf_asset_id ?? null;

  const ctx: OfferEmailContext = { offer, pdf_url, pdf_asset_id };

  let customerSent = false;
  let adminSent = false;

  try {
    customerSent = await sendCustomerOfferMail(ctx);
  } catch (err) {
    console.error('sendCustomerOfferMail failed', err);
    customerSent = false;
  }

  try {
    adminSent = await sendAdminOfferMail(ctx);
  } catch (err) {
    console.error('sendAdminOfferMail failed', err);
    adminSent = false;
  }

  if (!customerSent) {
    return { customerSent, adminSent };
  }

  const title = 'Teklif Gönderildi';
  const message = `Bir teklif müşteriye gönderildi.
Teklif No: ${offer.offer_no ?? offer.id}
Müşteri: ${offer.customer_name}
E-posta: ${offer.email}`;

  await createNotificationForAdmins({
    title,
    message,
    type: 'offer_sent' as NotificationType,
    locale: offer.locale ?? null,
  });

  try {
    await telegramNotify({
      title: 'Teklif Gönderildi',
      message: [
        `Teklif No: ${offer.offer_no ?? offer.id}`,
        `Müşteri: ${offer.customer_name}`,
        `E-posta: ${offer.email}`,
        `Durum: sent`,
      ].join('\n'),
      type: 'offer_sent',
    });
  } catch (err) {
    console.error('offer_sent_telegram_failed', err);
  }

  await db
    .update(offersTable)
    .set({
      email_sent_at: new Date() as any,
      status: offer.status === 'sent' ? offer.status : ('sent' as any),
    })
    .where(eq(offersTable.id, offer.id));

  return { customerSent, adminSent };
}

// -------------------------------------------------------------
// ✅ sadece mail gönder (existing API), email_sent_at + status günceller
// -------------------------------------------------------------

export async function sendOfferEmailOnly(
  offer: OfferListItem,
): Promise<{ customerSent: boolean; adminSent?: boolean }> {
  if (!offer.pdf_url) {
    return { customerSent: false };
  }

  const res = await sendOfferEmailsAndNotifications(offer as any, {
    pdf_url: offer.pdf_url,
    pdf_asset_id: offer.pdf_asset_id ?? null,
  });

  if (res.customerSent) {
    await updateOffer(offer.id, {
      email_sent_at: new Date() as any,
      status: 'sent' as any,
    } as any);
  }

  return res;
}

// ---------------------------------------------------------------------------
// OFFER PDF LABELS (localized JSON) - site_settings.offer_pdf_labels
//   - Uses THIS module's locale fallback (buildLocaleCandidates + getSiteSettingValue)
//   - No dependency on siteSettings/service.ts internals
// ---------------------------------------------------------------------------

export type OfferPdfLabels = {
  title?: string;
  quoteNo?: string;
  date?: string;
  validity?: string;
  status?: string;

  customerInfo?: string;
  name?: string;
  company?: string;
  email?: string;
  phone?: string;
  country?: string;
  formLanguage?: string;
  product?: string;
  service?: string;

  summary?: string;
  subject?: string;
  noMessage?: string;

  pricing?: string;
  net?: string;
  vat?: string;
  shipping?: string;
  total?: string;
  pricingEmpty?: string;

  notes?: string;

  notesLegalTemplate?: string;
  validUntilPartTemplate?: string;
  internalNotes?: string;

  footerLeftTemplate?: string;
  footerRight?: string;
};

function tryParseJsonObject(v: unknown): Record<string, unknown> | null {
  if (!v) return null;

  if (typeof v === 'object') {
    return v as Record<string, unknown>;
  }

  if (typeof v !== 'string') return null;

  const s = v.trim();
  if (!s) return null;

  try {
    const parsed = JSON.parse(s);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    return null;
  } catch {
    return null;
  }
}

function pickString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

export async function getOfferPdfLabels(locale?: string | null): Promise<OfferPdfLabels | null> {
  const raw = await getSiteSettingValue('offer_pdf_labels', locale);
  const obj = tryParseJsonObject(raw);

  if (!obj) return null;

  const out: OfferPdfLabels = {
    title: pickString(obj, 'title'),
    quoteNo: pickString(obj, 'quoteNo'),
    date: pickString(obj, 'date'),
    validity: pickString(obj, 'validity'),
    status: pickString(obj, 'status'),

    customerInfo: pickString(obj, 'customerInfo'),
    name: pickString(obj, 'name'),
    company: pickString(obj, 'company'),
    email: pickString(obj, 'email'),
    phone: pickString(obj, 'phone'),
    country: pickString(obj, 'country'),
    formLanguage: pickString(obj, 'formLanguage'),
    product: pickString(obj, 'product'),
    service: pickString(obj, 'service'),

    summary: pickString(obj, 'summary'),
    subject: pickString(obj, 'subject'),
    noMessage: pickString(obj, 'noMessage'),

    pricing: pickString(obj, 'pricing'),
    net: pickString(obj, 'net'),
    vat: pickString(obj, 'vat'),
    shipping: pickString(obj, 'shipping'),
    total: pickString(obj, 'total'),
    pricingEmpty: pickString(obj, 'pricingEmpty'),

    notes: pickString(obj, 'notes'),

    notesLegalTemplate: pickString(obj, 'notesLegalTemplate'),
    validUntilPartTemplate: pickString(obj, 'validUntilPartTemplate'),
    internalNotes: pickString(obj, 'internalNotes'),

    footerLeftTemplate: pickString(obj, 'footerLeftTemplate'),
    footerRight: pickString(obj, 'footerRight'),
  };

  return out;
}
