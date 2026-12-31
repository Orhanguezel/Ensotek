import { expect, test } from 'bun:test';
import { phoneWhatsappLink, whatsappLink, whatsappNumber } from './contact';

const info = { phone: '+90 212 555 01 00', phone_2: '+90 532 555 01 01', phone_is_whatsapp: false, phone_2_is_whatsapp: true };

test('WhatsApp yalnız işaretli telefona ya da ayrı numaraya gider', () => {
  expect(whatsappNumber(info)).toBe('905325550101');
  expect(whatsappNumber({ ...info, phone_2_is_whatsapp: false })).toBe('');
  expect(whatsappNumber({ phone: info.phone, phone_2: info.phone_2 })).toBe('');
  expect(whatsappNumber({ ...info, whatsapp: '0049 30 1234567' })).toBe('49301234567');
  expect(whatsappNumber({ ...info, whatsapp_enabled: false })).toBe('');
  expect(whatsappNumber(null)).toBe('');
  expect(phoneWhatsappLink(info, 'phone')).toBe('');
  expect(phoneWhatsappLink(info, 'phone_2')).toBe('https://wa.me/905325550101');
  expect(whatsappLink({ ...info, whatsapp_message: 'Merhaba & selam' })).toBe('https://wa.me/905325550101?text=Merhaba%20%26%20selam');
  expect(whatsappLink(info, 'Ürün')).toEndWith('?text=%C3%9Cr%C3%BCn');
});
