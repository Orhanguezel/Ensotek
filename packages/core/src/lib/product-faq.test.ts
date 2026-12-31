import { expect, test } from 'bun:test';
import { productFaqSchema, productQuestions } from './product-faq';

const description = '<p>Giriş</p><h2>Sık sorulan sorular</h2><h3>CF-12 &amp; CF-19 farkı nedir?</h3><p>Hatve &lt; 20 mm.</p><p>İkinci satır.</p><h3>Kaç derece?</h3><p>55 °C.</p>';

test('soru ve yanıtları sayfadaki sırayla, düz metin olarak okur', () => {
  expect(productQuestions(description)).toEqual([
    { question: 'CF-12 & CF-19 farkı nedir?', answer: 'Hatve < 20 mm. İkinci satır.' },
    { question: 'Kaç derece?', answer: '55 °C.' },
  ]);
  expect(productFaqSchema(description)).toMatchObject({ '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'CF-12 & CF-19 farkı nedir?' }, { name: 'Kaç derece?' }] });
});

test('soru bölümü olmayan metin yapısal veri üretmez', () => {
  for (const value of [null, undefined, '', 'Düz metin', '<h2>Özellikler</h2><h3>Gövde</h3><p>CTP</p>', '<h2>S</h2><h3>Boş mu?</h3>'])
    expect(productFaqSchema(value)).toBeNull();
});
