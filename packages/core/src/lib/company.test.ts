import { expect, test } from 'bun:test';
import { experienceYears, fillCompanyYears, FOUNDED_YEAR } from './company';

test('deneyim yılı İstanbul saatiyle yılbaşında bir artar', () => {
  expect(experienceYears(new Date('2026-12-31T20:59:59Z'))).toBe(2026 - FOUNDED_YEAR);
  expect(experienceYears(new Date('2026-12-31T21:00:00Z'))).toBe(2027 - FOUNDED_YEAR);
});

test('yalnız bilinen işaretler değişir', () => {
  const now = new Date('2030-06-01T00:00:00Z');
  expect(fillCompanyYears('{{experience_years}}+ yıl, {{founded_year}}, {{baska}}, {n}', now)).toBe(`${2030 - FOUNDED_YEAR}+ yıl, ${FOUNDED_YEAR}, {{baska}}, {n}`);
});
