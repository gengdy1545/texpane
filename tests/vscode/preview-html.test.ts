import { describe, expect, it } from 'vitest';
import { buildPreviewCsp, buildPreviewHtml, escapeHtml } from '../../vscode/src/preview-html.js';

const BASE = {
  cspSource: 'https://file+.vscode-resource.vscode-cdn.net',
  nonce: 'AbCdEf1234567890+/=',
  assetsUri: 'https://file+.vscode-resource.vscode-cdn.net/ext/dist/pdf-assets.js',
  scriptUri: 'https://file+.vscode-resource.vscode-cdn.net/ext/dist/preview.js',
  styleUri: 'https://file+.vscode-resource.vscode-cdn.net/ext/dist/preview.css'
};

describe('preview HTML and CSP', () => {
  it('builds a strict CSP with a per-page nonce and no unsafe sources', () => {
    const csp = buildPreviewCsp(BASE.cspSource, BASE.nonce);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'nonce-AbCdEf1234567890+/='");
    expect(csp).toContain("style-src https://file+.vscode-resource.vscode-cdn.net 'nonce-AbCdEf1234567890+/='");
    expect(csp).toContain('img-src https://file+.vscode-resource.vscode-cdn.net data: blob:');
    expect(csp).toContain('font-src https://file+.vscode-resource.vscode-cdn.net data:');
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("worker-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain('unsafe-hashes');
    expect(csp).not.toContain('*');
    expect(csp).not.toContain('https://*');
    expect(csp).not.toContain('http:');
  });

  it('strips characters that could break out of the CSP or insert extra sources', () => {
    const csp = buildPreviewCsp('vscode-webview://abc"; script-src *; x="', BASE.nonce);
    expect(csp).not.toContain('"');
    // Stripped separators leave one harmless concatenated host token and the original directives.
    expect(csp).toContain('img-src vscode-webview://abcscript-src*x data: blob:');
    expect(csp.split('; ').map(part => part.split(' ')[0])).toEqual([
      'default-src',
      'img-src',
      'style-src',
      'font-src',
      'script-src',
      'connect-src',
      'worker-src',
      'frame-src',
      'object-src',
      'media-src',
      'base-uri',
      'form-action'
    ]);
    expect(csp).toContain("script-src 'nonce-AbCdEf1234567890+/='");
    expect(() => buildPreviewCsp(BASE.cspSource, 'short')).toThrow(/nonce/i);
    expect(() => buildPreviewCsp(BASE.cspSource, 'has spaces in it')).toThrow(/nonce/i);
  });

  it('renders the English document with nonce-protected bundled assets and no inline scripts', () => {
    const html = buildPreviewHtml({ ...BASE, locale: 'en' });
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<body data-locale="en">');
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(buildPreviewCsp(BASE.cspSource, BASE.nonce))}" />`
    );
    expect(html).toContain(`<link rel="stylesheet" nonce="${BASE.nonce}" href="${BASE.styleUri}" />`);
    expect(html.match(/<script\b[^>]*>/g)).toEqual([
      `<script nonce="${BASE.nonce}" src="${BASE.assetsUri}">`,
      `<script nonce="${BASE.nonce}" src="${BASE.scriptUri}">`
    ]);
    expect(html.match(/<script\b[^>]*><\/script>/g)).toHaveLength(2);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toContain('<style');
    expect(html).toContain('id="goToSourceBtn"');
    expect(html).toContain('id="refreshPdfBtn"');
    expect(html).toContain('id="pdfContainer"');
    expect(html).toContain('aria-label="Go to source"');
    expect(html).toContain('<span>Go to source</span>');
    expect(html).toContain('title="Reload the PDF at the current position"');
    expect(html).toContain('role="status" aria-live="polite"');
    expect(html).toContain('id="compileBtn"');
    expect(html).toContain('aria-label="Compile"');
    expect(html).toContain('id="notice"');
    expect(html).not.toContain('id="banner"');
    expect(html.indexOf('id="compileBtn"')).toBeLessThan(html.indexOf('id="goToSourceBtn"'));
  });

  it('renders Simplified Chinese copy and language metadata for zh-CN and zh-Hans', () => {
    for (const locale of ['zh-CN', 'zh-Hans', 'zh-Hans-CN', 'ZH-cn', 'zh_CN']) {
      const html = buildPreviewHtml({ ...BASE, locale });
      expect(html).toContain('<html lang="zh-CN">');
      expect(html).toContain('<body data-locale="zh-CN">');
      expect(html).toContain('aria-label="PDF 预览工具栏"');
      expect(html).toContain('aria-label="定位源码"');
      expect(html).toContain('aria-label="编译"');
      expect(html).toContain('<span>定位源码</span>');
      expect(html).toContain('aria-label="放大"');
      expect(html).toContain('aria-label="缩小"');
      expect(html).toContain('aria-label="适应预览宽度"');
      expect(html).toContain('aria-label="刷新 PDF"');
      expect(html).toContain('<title>TeXPane PDF 预览</title>');
    }
    for (const locale of ['en', 'en-US', 'zh-TW', 'fr', '', undefined]) {
      const html = buildPreviewHtml({ ...BASE, locale });
      expect(html).toContain('<html lang="en">');
      expect(html).toContain('<body data-locale="en">');
      expect(html).toContain('aria-label="Go to source"');
      expect(html).toContain('<span>Go to source</span>');
      expect(html).toContain('<title>TeXPane PDF preview</title>');
    }
  });

  it('escapes every interpolated value', () => {
    const html = buildPreviewHtml({
      cspSource: 'vscode-webview://x',
      nonce: 'nonce12345',
      assetsUri: 'https://host/pdf-assets.js?x="><script>alert(1)</script>',
      scriptUri: 'https://host/a.js?x="><script>alert(1)</script>',
      styleUri: "https://host/a.css?x='><img src=x>",
      title: '<b>Title & "quotes"</b>',
      locale: 'zh-CN'
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x>');
    expect(html).toContain('src="https://host/pdf-assets.js?x=&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
    expect(html).toContain('&lt;b&gt;Title &amp; &quot;quotes&quot;&lt;/b&gt;');
    expect(html).toContain('src="https://host/a.js?x=&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
    expect(html).toContain('href="https://host/a.css?x=&#39;&gt;&lt;img src=x&gt;"');
  });

  it('escapes HTML entities', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
