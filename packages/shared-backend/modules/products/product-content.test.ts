import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import Fastify from 'fastify';
import { getPool } from '../../db/client';
import { adminGetProduct, adminUpdateProduct, adminListProductImages } from './admin.controller';
import { getProductBySlug } from './controller';
import { linkImages, visibleImageAlts } from './product-content';

test('URL sırasını korur, ayrı dosyayı silmez, belirsiz eşleşmeyi reddeder', () => {
  const links = linkImages(['/a','/b'], ['a','x','b'], { a: '/a', b: '/b', x: '/archive' });
  expect(links).toEqual({ aligned: ['a','b'], extra: ['x'] });
  expect(linkImages(['/a'], ['a','x'], { a: '/a', x: '/a' })).toBeNull();
  expect(linkImages(['/a'], ['b'], { b: '/b' })).toBeNull();
  expect(visibleImageAlts(['/a'], [{ image_url: '/b', alt: 'hidden' }, { image_url: '/a', alt: 'picture' }])).toEqual({ '/a': 'picture' });
});

describe.skipIf(process.env.PRODUCT_GALLERY_DB_TEST !== '1')('G0005 ürün ve galeri işlemi', () => {
  const app = Fastify();
  const id = randomUUID(), category = randomUUID(), slug = 'qa-' + id;
  const assets = Array.from({ length: 20 }, () => randomUUID());
  const path = '/admin/products/' + id;
  const media = assets.map(a => '/uploads/' + a + '.png');
  const displayed = media.slice(0, 17);
  const old = assets.slice(0, 17);
  old.splice(9, 0, assets[17]);
  let started = false;
  beforeAll(async () => {
    if (process.env.NODE_ENV !== 'test' || process.env.DB_NAME !== 'kompozit_web_qa' ||
        process.env.DB_PORT !== '3324' || process.env.DB_HOST !== '127.0.0.1') throw new Error('test DB required');
    const pool = getPool();
    started = true;
    await pool.query('INSERT INTO categories(id) VALUES (?)', [category]);
    await pool.query('INSERT INTO storage_assets(id,name,bucket,path,mime,size,url) VALUES ?', [
      assets.map((key,i) => [key, key, 'test', key, i === 19 ? 'application/pdf' : 'image/png', 100, media[i]]),
    ]);
    await pool.query("INSERT INTO products(id,item_type,category_id,price,image_url,storage_asset_id,images,storage_image_ids) VALUES (?,'kompozit',?,0,?,?,?,?)",
      [id, category, displayed[0], assets[0], JSON.stringify(displayed), JSON.stringify(old)]);
    for (const locale of ['tr','de','en']) await pool.query('INSERT INTO product_i18n(product_id,locale,title,slug,description) VALUES(?,?,?,?,?)', [id,locale,'QA',slug,'<p>A</p>']);
    app.get('/admin/products/:id', adminGetProduct);
    app.patch('/admin/products/:id', adminUpdateProduct);
    app.get('/admin/products/:id/images', adminListProductImages);
    app.get('/products/by-slug/:slug', getProductBySlug);
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    if (!started) return;
    const pool = getPool();
    await pool.query('DELETE FROM products WHERE id=?', [id]);
    await pool.query('DELETE FROM storage_assets WHERE id IN (?)', [assets]);
    await pool.query('DELETE FROM categories WHERE id=?', [category]);
    await pool.end();
  });
  const get = async (url: string) => {
    const response = await app.inject(url);
    expect(response.statusCode, response.body.slice(0, 120)).toBe(200);
    return response.json();
  };
  const editor = (locale: string) => get(path + '?locale=' + locale + '&item_type=kompozit&include_content_revision=1');
  const patch = (payload: object) => app.inject({ method: 'PATCH', url: path, payload });

  test('aynı sürümde iki istekten biri yazar, sıra ve kapak ile TR alt metni birlikte okunur', async () => {
    const row = await editor('tr');
    expect(row.gallery_asset_ids).toEqual(assets.slice(0,18));
    const input = { locale: 'tr', content_revision: row.content_revision,
      insert_image: { asset_id: assets[18], position: 10, cover: true, alt: 'Oyuncak' } };
    const wrongType = await patch({ ...input, insert_image: { ...input.insert_image, asset_id: assets[19] } });
    expect(wrongType.statusCode).toBe(409);
    expect((await editor('tr')).content_revision).toBe(row.content_revision);
    const results = await Promise.all([patch(input), patch(input)]);
    expect(results.map(x => x.statusCode).sort()).toEqual([200,409]);
    const next = await editor('tr');
    expect(next.image_url).toBe(media[18]);
    expect(next.images).toEqual([...displayed.slice(0,9), media[18], ...displayed.slice(9)]);
    expect(next.storage_image_ids).toEqual([...assets.slice(0,9), assets[18], ...assets.slice(9,18)]);
    expect((await get(path + '/images?locale=tr'))).toHaveLength(1);
    const page = '/products/by-slug/' + slug + '?item_type=kompozit&locale=';
    expect((await get(page + 'tr&include_image_alts=1')).image_alts).toEqual({ [media[18]]: 'Oyuncak' });
    expect((await get(page + 'de&include_image_alts=1')).image_alts).toEqual({});
    expect((await get(page + 'tr')).image_alts).toBeUndefined();
  });
  test('eksik dosya değişiklik yapmaz, Almanca düzenleme yalnız o dilde kalır', async () => {
    const previous = await editor('de');
    const body = { locale: 'de', content_revision: previous.content_revision, description: '<p>B</p>', meta_title: 'Neu' };
    const invalid = await patch({ ...body, insert_image: { asset_id: randomUUID(), position: 1, cover: false, alt: 'x' } });
    expect(invalid.statusCode).toBe(409);
    expect((await editor('de')).description).toBe('<p>A</p>');
    expect((await patch(body)).statusCode).toBe(200);
    expect((await editor('de')).description).toBe('<p>B</p>');
    expect((await editor('tr')).description).toBe('<p>A</p>');
    expect((await editor('en')).description).toBe('<p>A</p>');
    expect((await patch(body)).statusCode).toBe(409);
  });
});
