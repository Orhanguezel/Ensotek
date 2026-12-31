import { expect, test } from 'bun:test';
import { withoutBrandSuffix } from './seo-title';

const clean = (title: string) => withoutBrandSuffix(title, ['Kühlturm', 'Ensotek']);

test('sondaki marka eki her ayraçla ve yinelenerek atılır', () => {
  expect(clean('Commissioning & Startup | Ensotek')).toBe('Commissioning & Startup');
  expect(clean('TOFAS Bursa Kühlturm — ENSOTEK')).toBe('TOFAS Bursa Kühlturm');
  expect(clean('Business Development – Ensotek')).toBe('Business Development');
  expect(clean('Offene Kühltürme | TCTP | Ensotek | Kühlturm')).toBe('Offene Kühltürme | TCTP');
});

test('başka bilgi taşıyan ek, başlığın içindeki ad ve tek başına marka kalır', () => {
  for (const title of ['Linde Gas — ENSOTEK Gebze', 'Ensotek Wasserkühltürme | Über 40 Jahre Erfahrung', 'Ensotek', 'Neuigkeiten - Aktuelles von Ensotek', 'Kreuzstrom-Ensotek'])
    expect(clean(title)).toBe(title);
});
