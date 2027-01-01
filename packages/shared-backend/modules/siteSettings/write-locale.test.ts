import { expect, test } from 'bun:test';
import { ZodError } from 'zod';
import { resolveSettingWriteLocales } from './settingPolicy';

const active = ['de', 'en'];

test('etkin dile yazılan ayar yalnız o dile gider', () => {
  expect(resolveSettingWriteLocales('ui_quality', 'en', active)).toEqual(['en']);
  expect(resolveSettingWriteLocales('ui_quality', ' DE ', active)).toEqual(['de']);
});

test('etkin olmayan dil reddedilir, öteki dillere yazılmaz', () => {
  for (const locale of ['tr', 'fr', 'xx']) {
    expect(() => resolveSettingWriteLocales('ui_quality', locale, active)).toThrow(ZodError);
  }
});

test('dil verilmezse bütün etkin dillere, yıldız verilirse genel kayda yazılır', () => {
  expect(resolveSettingWriteLocales('ui_quality', undefined, active)).toEqual(active);
  expect(resolveSettingWriteLocales('ui_quality', '', active)).toEqual(active);
  expect(resolveSettingWriteLocales('ui_quality', '*', active)).toEqual(['*']);
});

test('dilden bağımsız anahtar hangi dille gelirse gelsin genel kayda yazılır', () => {
  for (const key of ['app_locales', 'default_locale', 'smtp_host', 'kompozit__app_locales']) {
    expect(resolveSettingWriteLocales(key, 'tr', active)).toEqual(['*']);
  }
});
