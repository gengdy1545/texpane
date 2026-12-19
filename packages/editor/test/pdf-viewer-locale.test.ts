import { describe, expect, it } from 'vitest';
import { pdfViewerText } from '../src/pdf-viewer.js';
import { resolveUiLocale } from '../src/locale.js';

describe('PDF viewer locale', () => {
  it('defaults to English and selects Simplified Chinese only for supported locales', () => {
    expect(resolveUiLocale()).toBe('en');
    expect(resolveUiLocale('')).toBe('en');
    expect(resolveUiLocale('en')).toBe('en');
    expect(resolveUiLocale('en-US')).toBe('en');
    expect(resolveUiLocale('zh-TW')).toBe('en');
    expect(resolveUiLocale('zh-HK')).toBe('en');
    expect(resolveUiLocale('fr')).toBe('en');
    for (const locale of ['zh', 'zh-CN', 'zh-Hans', 'zh-SG', 'zh_CN', 'ZH-hans', 'zh-Hans-CN', 'zh-SG']) {
      expect(resolveUiLocale(locale)).toBe('zh-CN');
    }
  });

  it('localizes the placeholder and tooltip strings while keeping error details English', () => {
    const en = pdfViewerText(undefined);
    expect(en.loading).toBe('Loading PDF…');
    expect(en.doubleClick).toMatch(/Double-click/);
    expect(en.loadFailed('HTTP 404')).toBe('Failed to load PDF: HTTP 404');

    const zh = pdfViewerText('zh-CN');
    expect(zh.loading).toBe('正在加载 PDF…');
    expect(zh.doubleClick).toBe('双击可跳转到对应源码行');
    expect(zh.loadFailed('HTTP 404')).toBe('PDF 加载失败：HTTP 404');
  });
});
