const SUFFIX = /^(.*\S)\s+[|–—-]\s+([^|–—]+)$/u;
const fold = (value: string) => value.trim().toLocaleLowerCase('en');

/**
 * Sayfa başlığının sonundaki marka ekini atar; site kendi adını zaten ekler.
 * Yalnız markanın tam adı olan ek atılır, "Ensotek Gebze" gibi ekler ve başlığın içindeki ad kalır.
 */
export function withoutBrandSuffix(title: string, brands: readonly string[]): string {
  const names = new Set(brands.map(fold).filter(Boolean));
  let result = title.trim();
  for (;;) {
    const [, head, tail] = SUFFIX.exec(result) ?? [];
    if (!head || !tail || !names.has(fold(tail))) break;
    result = head;
  }
  return result;
}
