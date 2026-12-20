import { describe, expect, it } from 'vitest';
import { translator } from '../../packages/editor/src/localization.js';
import { resolveUiLocale } from '../../packages/editor/src/locale.js';
import { zhCN as editor } from '../../plugin/src/editor/zh-CN.js';
import { CHINESE_MESSAGES, ENGLISH_MESSAGES, panelMessages } from '../../plugin/src/panel-messages.js';
import { zhCN as web } from '../../packages/web/src/zh-CN.js';

describe('UI language', () => {
  it('uses Simplified Chinese only for supported locale tags', () => {
    for (const tag of ['zh', 'zh-cn', 'zh_SG', 'zh-Hans', 'zh-Hans-CN']) {
      expect(resolveUiLocale(tag)).toBe('zh-CN');
    }
    for (const tag of [undefined, '', 'en-US', 'fr', 'zh-Hant', 'zh-TW', 'zh-HK']) {
      expect(resolveUiLocale(tag)).toBe('en');
    }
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

describe('native panel messages', () => {
  const entries = (messages: object) => Object.entries(messages) as [string, unknown][];

  it('keeps the same keys and shapes in English and Simplified Chinese', () => {
    const shape = (value: unknown): unknown =>
      typeof value === 'function'
        ? `function/${value.length}`
        : typeof value === 'object' && value !== null
          ? Object.fromEntries(entries(value).map(([key, child]) => [key, shape(child)]))
          : typeof value;
    expect(shape(CHINESE_MESSAGES)).toEqual(shape(ENGLISH_MESSAGES));
  });

  it('has no empty strings and translates every label', () => {
    const visit = (english: unknown, chinese: unknown, path: string) => {
      if (typeof english === 'string' && typeof chinese === 'string') {
        expect(english.trim(), path).not.toBe('');
        expect(chinese.trim(), path).not.toBe('');
      } else if (typeof english === 'object' && english !== null) {
        for (const [key, child] of entries(english))
          visit(child, (chinese as Record<string, unknown>)[key], `${path}.${key}`);
      }
    };
    visit(ENGLISH_MESSAGES, CHINESE_MESSAGES, 'messages');
    expect(CHINESE_MESSAGES.managedConnect).toBe('连接');
    expect(ENGLISH_MESSAGES.managedConnect).toBe('Connect');
    expect(CHINESE_MESSAGES.connectedProjectFailed).toBe('项目读取失败');
    expect(CHINESE_MESSAGES.reloadProject).toBe('重新读取');
    expect(ENGLISH_MESSAGES.reloadProject).toBe('Reload project');
    expect(CHINESE_MESSAGES.mainUse).toBe('使用此文件');
    expect(ENGLISH_MESSAGES.mainRestore).toBe('Restore automatic selection');
    expect(CHINESE_MESSAGES.workspaceRoot).not.toBe(ENGLISH_MESSAGES.workspaceRoot);
  });

  it('has no static SSH note, host alias, project path or duplicate auto/pin labels', () => {
    for (const key of [
      'managedProjectPath',
      'managedNote',
      'managedSshAlias',
      'managedEdit',
      'managedDone',
      'managedCancel',
      'autoDetect',
      'pinFile'
    ]) {
      expect(ENGLISH_MESSAGES, key).not.toHaveProperty(key);
      expect(CHINESE_MESSAGES, key).not.toHaveProperty(key);
    }
  });

  it('translates count details without changing environment names or unknown notices', () => {
    expect(CHINESE_MESSAGES.countNotice('Unclosed inline math.')).toBe('行内公式未闭合。');
    expect(CHINESE_MESSAGES.countNotice('align* environment is not closed.')).toBe('align* 环境未闭合。');
    expect(CHINESE_MESSAGES.countNotice('New notice')).toBe('New notice');
    expect(ENGLISH_MESSAGES.countNotice('Unclosed inline math.')).toBe('Unclosed inline math.');
  });

  it('selects the dictionary from the locale', () => {
    expect(panelMessages('zh-CN')).toBe(CHINESE_MESSAGES);
    expect(panelMessages('en-US')).toBe(ENGLISH_MESSAGES);
    expect(panelMessages(undefined)).toBe(ENGLISH_MESSAGES);
  });
});
