type LocaleRequest = { locale?: unknown };

const shortLocale = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const [short] = value.trim().split(/[-_]/);
  return short ? short.toLowerCase() : null;
};

/** Order: explicit `?locale=`, then the language resolved from the request headers, then the fallback. */
export function pickRequestLocale(req: unknown, queryLocale: unknown, fallback: string): string {
  return shortLocale(queryLocale) ?? shortLocale((req as LocaleRequest | null)?.locale) ?? fallback;
}
