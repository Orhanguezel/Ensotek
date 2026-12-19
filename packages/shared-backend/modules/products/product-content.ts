import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client';
import { storageAssets } from '../storage/schema';
import { buildPublicUrl } from '../storage/util';
import { productI18n, productImages, products } from './schema';
import { normalizeProduct } from './helpers.shared';

type Snapshot = {
  id: string; locale: string; title: string; slug: string; product_code?: string | null;
  images: string[]; storage_image_ids: string[]; storage_asset_id?: string | null;
  image_url?: string | null; alt?: string | null; description?: string | null;
  meta_title?: string | null; meta_description?: string | null;
};

export function revision(row: Snapshot) {
  return createHash('sha256').update(JSON.stringify([
    row.id, row.locale, row.title, row.slug, row.product_code, row.images, row.storage_image_ids,
    row.storage_asset_id, row.image_url, row.alt, row.description, row.meta_title, row.meta_description,
  ])).digest('hex');
}

export function linkImages(images: string[], ids: string[], urls: Record<string, string>) {
  const links = new Map<string, string>();
  for (const id of ids) {
    const url = urls[id];
    if (!url || links.has(url)) return null;
    links.set(url, id);
  }
  const aligned: string[] = [];
  for (const url of images) {
    const id = links.get(url);
    if (!id) return null;
    aligned.push(id);
    links.delete(url);
  }
  // Existing library references without a displayed URL stay linked, outside the visible sequence.
  return { aligned, extra: [...links.values()] };
}

export function visibleImageAlts(images: string[], rows: Array<{ image_url: string; alt: string | null }>) {
  const displayed = new Set(images);
  return Object.fromEntries(rows.filter(row => displayed.has(row.image_url) && row.alt?.trim())
    .map(row => [row.image_url, row.alt]));
}

export async function localizedImageAlts(id: string, locale: string, images: string[]) {
  if (!images.length) return {};
  const rows = await db.select({ image_url: productImages.image_url, alt: productImages.alt }).from(productImages)
    .where(and(eq(productImages.product_id, id), eq(productImages.locale, locale), eq(productImages.is_active, true)))
    .orderBy(productImages.updated_at, productImages.id);
  return visibleImageAlts(images, rows);
}

const update = z.object({
  content_revision: z.string().regex(/^[0-9a-f]{64}$/),
  locale: z.enum(['tr','de','en']),
  description: z.string().min(1).refine(value => Buffer.byteLength(value) <= 65535).optional(),
  meta_title: z.string().min(1).max(255).optional(),
  meta_description: z.string().min(1).max(500).optional(),
  insert_image: z.object({ asset_id: z.string().uuid(), alt: z.string().trim().min(1).max(255),
    position: z.number().int().min(1).max(10001), cover: z.boolean() }).strict().optional(),
}).strict().refine(value => value.description || value.meta_title || value.meta_description || value.insert_image);

export async function applyContent(id: string, body: unknown) {
  const { locale, content_revision, insert_image: insert, ...text } = update.parse(body);
  return db.transaction(async tx => {
    const [row] = await tx.select({ p: products, i: productI18n }).from(products)
      .innerJoin(productI18n, and(eq(productI18n.product_id, products.id), eq(productI18n.locale, locale)))
      .where(eq(products.id, id)).limit(1).for('update');
    if (!row) return null;
    const product: Snapshot = normalizeProduct({ ...row.p, ...row.i });
    if (revision(product) !== content_revision) return null;
    const base: Partial<typeof products.$inferInsert> = { updated_at: new Date() };
    const translation: Partial<typeof productI18n.$inferInsert> = { ...text };
    if (insert) {
      const index = insert.position - 1;
      const ids = product.storage_image_ids;
      if (index > product.images.length || ids.includes(insert.asset_id)) return null;
      const assets = await tx.select({ id: storageAssets.id, bucket: storageAssets.bucket, path: storageAssets.path, url: storageAssets.url, mime: storageAssets.mime })
        .from(storageAssets).where(inArray(storageAssets.id, [...ids, insert.asset_id]));
      const uploaded = assets.find(asset => asset.id === insert.asset_id);
      if (!uploaded || !['image/jpeg', 'image/png', 'image/webp'].includes(uploaded.mime)) return null;
      const urls = Object.fromEntries(assets.map(a => [a.id, buildPublicUrl(a.bucket, a.path, a.url)]));
      const links = linkImages(product.images, ids, urls);
      const url = urls[insert.asset_id];
      if (!links || !url || product.images.includes(url)) return null;
      base.images = [...product.images];
      base.images.splice(index, 0, url);
      links.aligned.splice(index, 0, insert.asset_id);
      base.storage_image_ids = [...links.aligned, ...links.extra];
      if (insert.cover) {
        base.storage_asset_id = insert.asset_id;
        base.image_url = url;
        translation.alt = insert.alt;
      }
      await tx.insert(productImages).values({ id: randomUUID(), product_id: id, locale,
        image_url: url, image_asset_id: insert.asset_id, alt: insert.alt, display_order: index, is_active: true });
    }
    await tx.update(products).set(base).where(eq(products.id, id));
    if (Object.keys(translation).length) {
      await tx.update(productI18n).set(translation).where(and(eq(productI18n.product_id, id), eq(productI18n.locale, locale)));
    }
    return { id };
  });
}
