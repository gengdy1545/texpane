import { describe, expect, it } from 'vitest';
import { translator } from '../../packages/editor/src/localization.js';
import { isChinese } from '../../plugin/src/locale.js';
import { zhCN as editor } from '../../plugin/src/editor/zh-CN.js';
import { zhCN as web } from '../../packages/web/src/zh-CN.js';

describe('UI language', () => {
  it('uses Simplified Chinese only for supported locale tags', () => {
    for (const tag of ['zh', 'zh-cn', 'zh_SG', 'zh-Hans', 'zh-Hans-CN']) expect(isChinese(tag)).toBe(true);
    for (const tag of [undefined, '', 'en-US', 'fr', 'zh-Hant', 'zh-TW', 'zh-HK'])
      expect(isChinese(tag)).toBe(false);
  });

  it('preserves literal document text and supports reordering placeholders', () => {
    const messages = { 'Line {0} in {1}': '{1} 第 {0} 行' };
    const file = 'a$&{0}.tex';
    expect(translator(messages, false)('Line {0} in {1}', 7, file)).toBe('Line 7 in a$&{0}.tex');
    expect(translator(messages, true)('Line {0} in {1}', 7, file)).toBe('a$&{0}.tex 第 7 行');
  });

  it.each([
    ['editor', editor],
    ['web', web]
  ] as const)('keeps all %s message arguments', (_, dictionary) => {
    const placeholders = (s: string) => (s.match(/\{\d+\}/g) ?? []).sort();
    for (const [english, translated] of Object.entries(dictionary)) {
      expect(translated.trim(), english).not.toBe('');
      expect(placeholders(translated), english).toEqual(placeholders(english));
    }
  });
});
