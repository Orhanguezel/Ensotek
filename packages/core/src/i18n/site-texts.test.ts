import { expect, test } from 'bun:test';
import { experienceYears } from '../lib/company';
import { applySiteTexts, withSiteTexts } from './site-texts';

const messages = { nav: { home: 'Start', count: '{n} Teile' }, days: ['Mo', 'Di'] };

test('yalnız dil dosyasında bulunan metinler değişir, standart nesne korunur', () => {
  const next = applySiteTexts(messages, { 'nav.home': 'Startseite', 'days.1': 'Dienstag', 'nav.yok': 'x', nav: 'x', 'nav.count': ' ', '__proto__.a': 'x', 'days.5': 'x' });
  expect(next).toEqual({ nav: { home: 'Startseite', count: '{n} Teile' }, days: ['Mo', 'Dienstag'] });
  expect(messages.nav.home).toBe('Start');
  expect(applySiteTexts(messages, null)).toBe(messages);
});

test('başka dilin kaydı ve erişilemeyen site standart metni değiştirmez', async () => {
  const load = (payload: unknown, ok = true) => withSiteTexts(messages, 'http://api/', 'de', async url => {
    expect(url).toBe('http://api/site_settings?key_in=site_texts&locale=de');
    return new Response(JSON.stringify(payload), { status: ok ? 200 : 500 });
  });
  const row = { key: 'site_texts', locale: 'de', value: { 'nav.home': 'Startseite' } };
  expect((await load([row])).nav.home).toBe('Startseite');
  expect((await load([{ ...row, value: JSON.stringify(row.value) }])).nav.home).toBe('Startseite');
  expect(await load([{ ...row, locale: 'tr' }])).toBe(messages);
  expect(await load([row], false)).toBe(messages);
  expect(await withSiteTexts(messages, 'http://api', 'de', async () => { throw new Error('kapalı'); })).toBe(messages);
});

test('deneyim yılı işareti site kapalıyken de hesaplanır', async () => {
  const text = await withSiteTexts({ about: '{{experience_years}}+ yıl' }, 'http://api', 'tr', async () => { throw new Error('kapalı'); });
  expect(text.about).toBe(`${experienceYears()}+ yıl`);
});
