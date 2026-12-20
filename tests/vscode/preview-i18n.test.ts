import { describe, expect, it } from 'vitest';
import { ZH_CN, previewTranslator } from '../../vscode/src/preview-i18n.js';
import { resolveUiLocale } from '../../packages/editor/src/locale.js';
import { buildPreviewHtml } from '../../vscode/src/preview-html.js';

describe('preview locale resolution', () => {
  it('selects Simplified Chinese for zh-CN and zh-Hans variants, case-insensitively', () => {
    for (const locale of [
      'zh-CN',
      'zh-cn',
      'zh_CN',
      'zh-Hans',
      'zh-hans',
      'zh-Hans-CN',
      'zh-hans-sg',
      'zh-SG',
      ' zh-CN '
    ]) {
      expect(resolveUiLocale(locale)).toBe('zh-CN');
    }
  });

  it('falls back to English for other locales and missing values', () => {
    for (const locale of [
      'en',
      'en-US',
      'en-GB',
      'zh-TW',
      'zh-Hant',
      'zh-HK',
      'fr',
      'ja',
      '',
      undefined,
      null as unknown as string
    ]) {
      expect(resolveUiLocale(locale)).toBe('en');
    }
  });
});

describe('preview translator', () => {
  it('translates every Chinese entry and leaves English source strings unchanged', () => {
    const zh = previewTranslator('zh-CN');
    const en = previewTranslator('en-US');
    for (const [key, value] of Object.entries(ZH_CN)) {
      const expectedZh = value.replace(/\{(\d+)\}/g, '');
      expect(zh(key)).toBe(expectedZh);
      expect(en(key)).toBe(key.replace(/\{(\d+)\}/g, ''));
    }
    expect(ZH_CN['Go to source']).toBe('定位源码');
    expect(ZH_CN['Refresh PDF']).toBe('刷新 PDF');
    expect(ZH_CN['The PDF is too large to preview (limit {0} MB).']).toContain('{0}');
  });

  it('substitutes positional arguments after choosing the language', () => {
    const zh = previewTranslator('zh-CN');
    const en = previewTranslator('en');
    expect(zh('Page {0} of {1}', 2, 10)).toBe('第 2 页，共 10 页');
    expect(en('Page {0} of {1}', 2, 10)).toBe('Page 2 of 10');
    expect(zh('Loading PDF… {0}%', 45)).toBe('正在加载 PDF… 45%');
    expect(en('Loading PDF… {0}%', 45)).toBe('Loading PDF… 45%');
    expect(zh('The PDF is too large to preview (limit {0} MB).', 256)).toBe(
      'PDF 文件过大，无法预览（上限 256 MB）。'
    );
    expect(zh('Missing {0} and {1}')).toBe('Missing  and ');
    expect(zh('Literal {braces} stay')).toBe('Literal {braces} stay');
  });

  it('has matching placeholder sets between English keys and Chinese values', () => {
    const placeholders = (text: string): string[] =>
      [...text.matchAll(/\{(\d+)\}/g)].map(match => match[1] as string).sort();
    for (const [key, value] of Object.entries(ZH_CN)) {
      expect(placeholders(value)).toEqual(placeholders(key));
    }
  });

  it('keeps HTML copy and runtime copy consistent in both languages', () => {
    const base = {
      cspSource: 'webview://x',
      nonce: 'nonce12345',
      assetsUri: 'webview://x/pdf-assets.js',
      scriptUri: 'webview://x/preview.js',
      styleUri: 'webview://x/preview.css'
    };
    const en = buildPreviewHtml({ ...base, locale: 'en' });
    const zh = buildPreviewHtml({ ...base, locale: 'zh-CN' });
    for (const key of Object.keys(ZH_CN)) {
      if (en.includes(`aria-label="${key}"`) || en.includes(`title="${key}"`) || en.includes(`>${key}<`)) {
        expect(zh.includes(ZH_CN[key] as string), key).toBe(true);
      }
    }
  });
});
