export type UiLocale = 'en' | 'zh-CN';

/** Only Simplified Chinese locales use Chinese UI; every other locale falls back to English. */
export function resolveUiLocale(locale?: string | null): UiLocale {
  if (typeof locale !== 'string') return 'en';
  const tag = locale.trim().replaceAll('_', '-');
  return /^zh(?:-(?:CN|SG|Hans(?:-[a-z]{2})?))?$/i.test(tag) ? 'zh-CN' : 'en';
}
