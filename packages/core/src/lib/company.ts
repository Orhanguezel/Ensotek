/** Şirketin kuruluş yılı. Bütün sitelerdeki deneyim yılı yalnız buradan hesaplanır. */
export const FOUNDED_YEAR = 1986;

const TOKEN = /\{\{(experience_years|founded_year)\}\}/g;

/** İçinde bulunulan yıl ile kuruluş yılının farkı; yıl İstanbul saatiyle döner. */
export function experienceYears(now: Date = new Date()): number {
  const year = Number(new Intl.DateTimeFormat('en', { timeZone: 'Europe/Istanbul', year: 'numeric' }).format(now));
  return year - FOUNDED_YEAR;
}

/** İçerikteki `{{experience_years}}` ve `{{founded_year}}` yerine güncel değeri koyar. */
export function fillCompanyYears(text: string, now?: Date): string {
  return text.replace(TOKEN, (_, name: string) => String(name === 'founded_year' ? FOUNDED_YEAR : experienceYears(now)));
}
