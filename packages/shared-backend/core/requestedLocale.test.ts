import { describe, expect, test } from 'bun:test';
import { resolveRequestLocale } from './requestedLocale';

const resolve = (headers: Record<string, unknown>) => {
  const wanted = String(headers['x-locale'] ?? '');
  return ['tr', 'en', 'de'].includes(wanted)
    ? { locale: wanted, selectedBy: 'x-locale' }
    : { locale: 'de', selectedBy: 'default' };
};

describe('requested locale', () => {
  test('the query names the language when no header is sent', () => {
    expect(resolveRequestLocale({ headers: {}, query: { locale: 'tr' } }, resolve).locale).toBe('tr');
  });
  test('the query wins over the header', () => {
    expect(resolveRequestLocale({ headers: { 'x-locale': 'en' }, query: { locale: ['tr', 'de'] } }, resolve).locale).toBe('tr');
  });
  test('an unserved or empty language leaves the choice to the headers', () => {
    for (const locale of ['fr', '*', '', undefined]) {
      expect(resolveRequestLocale({ headers: { 'x-locale': 'en' }, query: { locale } }, resolve).locale).toBe('en');
    }
  });
});
