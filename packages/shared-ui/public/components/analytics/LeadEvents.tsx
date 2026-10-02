'use client';
import { useEffect } from 'react';
import { setLeadAnalyticsContext, getLeadAttribution, emitLeadEvent, type AdsConversions } from '../../lib/lead-tracking';
import { CONSENT_UPDATED, hasAdvertisingConsent } from './ConsentGate';

/** Mount only after analytics consent. A click is never a saved lead. */
export function LeadEvents({ measurementId, locale, adsConversions }: { measurementId: string; locale: string; adsConversions?: AdsConversions }) {
  useEffect(() => {
    if (!/^G-[A-Z0-9]+$/.test(measurementId)) return;
    const sync = () => {
      const enabled = hasAdvertisingConsent() ? adsConversions : undefined;
      setLeadAnalyticsContext({ measurementId, locale, adsConversions: enabled });
      const ids = new Set(Object.values(enabled || {}).filter(v => /^AW-\d+\/[A-Za-z0-9_-]+$/.test(v)).map(v => v.split('/')[0]));
      const target = window as Window & { dataLayer?: unknown[] };
      function gtag(..._args: unknown[]) { (target.dataLayer ??= []).push(arguments); }
      for (const id of ids) gtag('config', id);
    };
    sync();
    window.addEventListener(CONSENT_UPDATED, sync);
    getLeadAttribution();
    const click = (event: MouseEvent) => {
      const a = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (href.startsWith('tel:')) emitLeadEvent('click_phone');
      else if (href.startsWith('mailto:')) emitLeadEvent('click_email');
      else if (/^https:\/\/(wa\.me|api\.whatsapp\.com)\//i.test(href)) emitLeadEvent('click_whatsapp');
      else if (/\.pdf(?:[?#]|$)/i.test(href)) emitLeadEvent('file_download', { file_extension: 'pdf' });
    };
    document.addEventListener('click', click);
    return () => { document.removeEventListener('click', click); window.removeEventListener(CONSENT_UPDATED, sync); setLeadAnalyticsContext(); };
  }, [measurementId, locale, adsConversions]);
  return null;
}
