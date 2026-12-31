import { fillCompanyYears } from '../lib/company';

type AbstractMessages = Record<string, unknown>;

const SETTING = 'site_texts';
type Fetcher = (url: string, init: RequestInit & { next?: { revalidate: number } }) => Promise<Response>;

/**
 * Standart metinlerin üzerine ERP'de yazılan metinleri koyar. Değerler `bolum.alan` yoluyla gelir.
 * Dil dosyasında bulunmayan yol ve metin olmayan değer yok sayılır; standart nesne değişmez.
 */
export function applySiteTexts<T extends AbstractMessages>(messages: T, texts: unknown): T {
  if (!texts || typeof texts !== 'object' || Array.isArray(texts)) return messages;
  const entries = Object.entries(texts).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '');
  if (!entries.length) return messages;
  const result = structuredClone(messages);
  for (const [path, text] of entries) {
    const parts = path.split('.'), last = parts.pop()!;
    let node: unknown = result;
    for (const part of parts) node = node && typeof node === 'object' && Object.hasOwn(node, part) ? (node as Record<string, unknown>)[part] : undefined;
    if (node && typeof node === 'object' && Object.hasOwn(node, last) && typeof (node as Record<string, unknown>)[last] === 'string') {
      (node as Record<string, unknown>)[last] = text;
    }
  }
  return result;
}

/** Site metinleri okunamazsa sayfa standart metinlerle açılır. */
async function loadSiteTexts<T extends AbstractMessages>(
  messages: T, apiBaseUrl: string, locale: string, fetcher: Fetcher,
): Promise<T> {
  try {
    const url = `${apiBaseUrl.replace(/\/+$/, '')}/site_settings?key_in=${SETTING}&locale=${encodeURIComponent(locale)}`;
    const response = await fetcher(url, { next: { revalidate: 300 } });
    if (!response.ok) return messages;
    const payload: unknown = await response.json();
    // Site bu dilde kayıt bulamazsa başka dilin kaydını döndürür; o metinler burada kullanılmaz.
    const row = Array.isArray(payload) ? payload.find(item => item?.key === SETTING && item?.locale === locale) : undefined;
    const value: unknown = typeof row?.value === 'string' ? JSON.parse(row.value) : row?.value;
    return applySiteTexts(messages, value);
  } catch {
    return messages;
  }
}

/** Standart ve ERP'de yazılan metinler, içlerindeki deneyim yılı hesaplanmış olarak. */
export async function withSiteTexts<T extends AbstractMessages>(
  messages: T, apiBaseUrl: string, locale: string, fetcher: Fetcher = fetch,
): Promise<T> {
  const texts = await loadSiteTexts(messages, apiBaseUrl, locale, fetcher);
  const raw = JSON.stringify(texts), filled = fillCompanyYears(raw);
  return filled === raw ? texts : JSON.parse(filled) as T;
}
