/**
 * English and Simplified Chinese copy for the VS Code preview host and webview. English source
 * strings double as keys; only values are localized. Every other locale falls back to English.
 */

import { resolveUiLocale } from '../../packages/editor/src/locale.js';

export const ZH_CN: Readonly<Record<string, string>> = {
  // Webview shell and toolbar
  'TeXPane PDF preview': 'TeXPane PDF 预览',
  'PDF preview toolbar': 'PDF 预览工具栏',
  'Go to source': '定位源码',
  'Show the source for the reading position. Double-click the PDF for a specific point.':
    '在源码中定位当前阅读位置（可双击 PDF 精确定位）',
  'Current page / total pages': '当前页 / 总页数',
  'Page {0} of {1}': '第 {0} 页，共 {1} 页',
  'Zoom out': '缩小',
  'Zoom in': '放大',
  'Fit to width': '适应预览宽度',
  'Reset to 100%': '点击恢复 100%',
  'Zoom level. Click to reset to 100%.': '缩放比例，点击恢复 100%',
  'Reload the PDF at the current position': '重新加载 PDF 并保持阅读位置',
  'Refresh PDF': '刷新 PDF',
  'Loading PDF…': '正在加载 PDF…',
  'Loading PDF… {0}%': '正在加载 PDF… {0}%',
  // Compile status banner
  'Compiling…': '编译中…',
  'Compilation queued…': '编译排队中…',
  'Compilation failed.': '编译失败。',
  'Compilation failed. Showing the last successful PDF.': '编译失败，预览仍显示上次成功的结果。',
  'Compilation stopped.': '编译已停止。',
  'The document or settings changed. Compile to update the preview.': '源码或配置已变化，请编译以更新预览。',
  'No compiled PDF yet. Compile the project to generate one.': '尚无编译结果，请编译项目生成 PDF。',
  'Compilation is disabled for this project. Enable it to compile.': '此项目未启用编译，请启用后再编译。',
  // SyncTeX and preview notices
  'Compile the project to preview the PDF.': '请先编译项目以预览 PDF。',
  'The project has no compiled PDF yet.': '项目尚无编译成功的 PDF。',
  'SyncTeX found no matching PDF location.': 'SyncTeX 未找到对应的 PDF 位置。',
  'Could not locate the PDF position.': '无法定位 PDF 位置。',
  'SyncTeX found no matching source line.': 'SyncTeX 未找到对应的源码位置。',
  'Could not locate the source.': '无法定位源码。',
  'Could not open the source file.': '无法打开源文件。',
  'Double-click text in the PDF to choose a location.': '当前区域未找到可定位的内容，请双击 PDF 正文。',
  'The PDF revision changed. Try again.': 'PDF 已更新，请重试。',
  'The PDF changed while opening it. Refreshing the preview.': '打开 PDF 时文件已更新，正在刷新预览。',
  'SyncTeX data is unavailable for this PDF. Compile again to generate it.':
    '此 PDF 没有 SyncTeX 数据，请重新编译。',
  'SyncTeX is unavailable. Check that the synctex tool is installed.':
    'SyncTeX 不可用，请检查是否已安装 synctex。',
  'Could not read the PDF data. Compile again to refresh the preview.':
    '无法读取 PDF 数据，请重新编译以刷新预览。',
  'The PDF file is unavailable. Compile again to refresh the preview.': 'PDF 文件不可用，请重新编译以刷新预览。',
  'The PDF is too large to preview (limit {0} MB).': 'PDF 文件过大，无法预览（上限 {0} MB）。',
  'The PDF data is incomplete or invalid.': 'PDF 数据不完整或无效。',
  'The PDF is too large to preview.': 'PDF 文件过大，无法预览。',
  'The PDF preview failed to load.': 'PDF 预览加载失败。',
  'Invalid SyncTeX location.': 'SyncTeX 位置无效。'
};

export type PreviewTranslator = (key: string, ...args: (string | number)[]) => string;

/** English source strings are the keys. Substitute values after choosing the language. */
export function previewTranslator(locale?: string): PreviewTranslator {
  const chinese = resolveUiLocale(locale) === 'zh-CN';
  return (key: string, ...args: (string | number)[]): string => {
    const template = chinese && Object.hasOwn(ZH_CN, key) ? (ZH_CN[key] as string) : key;
    return template.replace(/\{(\d+)\}/g, (_match, index: string) => {
      const value = args[Number(index)];
      return value === undefined ? '' : String(value);
    });
  };
}
