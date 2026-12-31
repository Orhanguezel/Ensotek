type Resolved = { selectedBy: string };

/**
 * An explicit `?locale=` names the language of this request, so it wins over the headers.
 * A language the site does not serve is ignored and the headers decide.
 */
export function resolveRequestLocale<T extends Resolved>(
  req: { headers: unknown; query?: unknown },
  resolve: (headers: Record<string, unknown>) => T,
): T {
  const headers = req.headers as Record<string, unknown>;
  const raw = (req.query as { locale?: unknown } | undefined)?.locale;
  const requested = Array.isArray(raw) ? raw[0] : raw;
  if (typeof requested === 'string' && requested.trim()) {
    const chosen = resolve({ ...headers, 'x-locale': requested });
    if (chosen.selectedBy === 'x-locale') return chosen;
  }
  return resolve(headers);
}
