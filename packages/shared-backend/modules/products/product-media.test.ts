import { expect, test } from 'bun:test';
import { mediaUpdate } from './product-media';

const current = { image_url: '/a', storage_asset_id: 'a', images: ['/a', '/b'], storage_image_ids: ['a', 'b'] };
const urls = { a: '/a', b: '/b', c: '/c' };

test('fotoğraf alanı gönderilmeyen güncelleme fotoğraflara dokunmaz', () => {
  expect(mediaUpdate({}, current, urls)).toEqual(current);
});

test('fotoğraflar kaldırılınca kapak ve galeri boşalır', () => {
  expect(mediaUpdate({ image_url: null, storage_asset_id: null, images: [], storage_image_ids: [] }, current, urls))
    .toEqual({ image_url: null, storage_asset_id: null, images: [], storage_image_ids: [] });
});

test('kütüphanede olmayan adresli fotoğraflar olduğu gibi yazılır', () => {
  expect(mediaUpdate({ image_url: '/x', storage_asset_id: null, images: ['/x', '/y'], storage_image_ids: [] }, current, urls))
    .toEqual({ image_url: '/x', storage_asset_id: null, images: ['/x', '/y'], storage_image_ids: [] });
});

test('kütüphane fotoğrafının adresi kütüphaneden gelir', () => {
  expect(mediaUpdate({ storage_asset_id: 'c', storage_image_ids: ['c', 'a'] }, current, urls))
    .toEqual({ image_url: '/c', storage_asset_id: 'c', images: ['/c', '/a'], storage_image_ids: ['c', 'a'] });
});
