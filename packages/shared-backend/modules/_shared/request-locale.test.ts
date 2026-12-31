import { describe, expect, test } from 'bun:test';
import { pickRequestLocale } from './request-locale';

describe('pickRequestLocale', () => {
  test('explicit query locale wins', () => {
    expect(pickRequestLocale({ locale: 'de' }, 'tr-TR', 'en')).toBe('tr');
  });
  test('falls back to the request language', () => {
    expect(pickRequestLocale({ locale: 'tr' }, undefined, 'de')).toBe('tr');
    expect(pickRequestLocale({ locale: 'tr' }, '  ', 'de')).toBe('tr');
  });
  test('uses the fallback when nothing is given', () => {
    expect(pickRequestLocale({}, undefined, 'de')).toBe('de');
    expect(pickRequestLocale(null, null, 'de')).toBe('de');
  });
});
