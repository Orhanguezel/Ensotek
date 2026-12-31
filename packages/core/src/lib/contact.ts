export type ContactPhones = {
  phone?: string; phone_2?: string; phone_is_whatsapp?: boolean; phone_2_is_whatsapp?: boolean;
  whatsapp?: string; whatsapp_enabled?: boolean; whatsapp_message?: string;
};

function digits(value: unknown): string {
  if (typeof value !== 'string' || !/^\+?[\d ().-]+$/.test(value.trim())) return '';
  const number = value.replace(/\D/g, '').replace(/^00/, '');
  return /^[1-9]\d{6,14}$/.test(number) ? number : '';
}

/** WhatsApp numarası: ayrı numara, yoksa WhatsApp işaretli telefon. Sabit hatta bağlantı verilmez. */
export function whatsappNumber(info: ContactPhones | null | undefined): string {
  if (!info || info.whatsapp_enabled === false) return '';
  return digits(info.whatsapp)
    || (info.phone_2_is_whatsapp === true ? digits(info.phone_2) : '')
    || (info.phone_is_whatsapp === true ? digits(info.phone) : '');
}

export function whatsappLink(info: ContactPhones | null | undefined, message = info?.whatsapp_message): string {
  const number = whatsappNumber(info), text = message?.trim();
  return number ? `https://wa.me/${number}${text ? `?text=${encodeURIComponent(text)}` : ''}` : '';
}

/** Telefonun yanındaki WhatsApp simgesinin bağlantısı; işaretli değilse boştur. */
export function phoneWhatsappLink(info: ContactPhones, field: 'phone' | 'phone_2'): string {
  const number = info[`${field}_is_whatsapp`] === true ? digits(info[field]) : '';
  return number ? `https://wa.me/${number}` : '';
}
