/** Orca provides a BCP 47 UI locale. Unsupported locales use English. */
export function isChinese(locale?: string): boolean {
  return /^zh(?:-(?:CN|SG|Hans(?:-[a-z]{2})?))?$/i.test(locale?.replaceAll('_', '-') ?? '');
}
