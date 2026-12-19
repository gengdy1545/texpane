import type { WordCategory } from '../../packages/core/src/word-count-types.js';
import { isChinese } from './locale.js';

/** Every user-facing string in the native panel. Unsupported locales fall back to English. */
export interface PanelMessages {
  // Panel shell
  openWorkspaceFirst: string;
  loadProjectFailed: string;
  loadingProject: string;
  retry: string;
  stopCompile: string;
  compile: string;
  compileMainFile: string;
  enableCompile: string;
  actionFailed: string;
  mainFile: string;
  engine: string;
  compileTiming: string;
  compileModeOnSave: string;
  compileModeAuto: string;
  compileModeManual: string;
  outline: string;
  documentOutline: string;
  diagnosticsTitle: (count: number) => string;
  compileFailed: string;
  // Main-file selector
  autoDetect: string;
  pinFile: (name: string) => string;
  // Word count
  wordCount: string;
  wordCountWithSummary: (summary: string) => string;
  counting: string;
  refresh: string;
  refreshCount: string;
  countSettings: string;
  hideCountSettings: string;
  countScope: string;
  scopeProject: string;
  scopeFile: string;
  scopeSelection: string;
  includedCategories: string;
  show: string;
  categoryBreakdown: string;
  sectionCounts: string;
  countingFailed: string;
  englishWords: string;
  chineseCharacters: string;
  noSelection: string;
  selectionTooLarge: string;
  untitled: string;
  note: string;
  texcountReference: string;
  texcountReferenceValue: (count: number) => string;
  summary: (en: number, zh: number) => string;
  proseValue: (en: number, zh: number) => string;
  unitValue: (count: number) => string;
  categoryLabels: Record<WordCategory, string>;
  unitLabels: {
    inlineMath: string;
    displayMath: string;
    figures: string;
    tables: string;
    citations: string;
    math: string;
  };
}

const ENGLISH: PanelMessages = {
  openWorkspaceFirst: 'Open a project workspace first.',
  loadProjectFailed: 'Could not load project',
  loadingProject: 'Loading project…',
  retry: 'Retry',
  stopCompile: 'Stop compilation',
  compile: 'Compile',
  compileMainFile: 'Compile main file',
  enableCompile: 'Enable compilation',
  actionFailed: 'Action failed',
  mainFile: 'Main file',
  engine: 'Engine',
  compileTiming: 'When to compile',
  compileModeOnSave: 'On save',
  compileModeAuto: 'Auto',
  compileModeManual: 'Manual',
  outline: 'Outline',
  documentOutline: 'Document outline',
  diagnosticsTitle: count => (count ? `Diagnostics (${count})` : 'Diagnostics'),
  compileFailed: 'Compilation failed',
  autoDetect: 'Auto-detect',
  pinFile: name => `Pin as ${name}`,
  wordCount: 'Word count',
  wordCountWithSummary: summary => `Word count (${summary})`,
  counting: 'Counting…',
  refresh: 'Refresh',
  refreshCount: 'Refresh count',
  countSettings: 'Count settings',
  hideCountSettings: 'Hide count settings',
  countScope: 'Count scope',
  scopeProject: 'Whole project',
  scopeFile: 'Current file',
  scopeSelection: 'Selection',
  includedCategories: 'Included categories',
  show: 'Show',
  categoryBreakdown: 'Category breakdown',
  sectionCounts: 'Section counts',
  countingFailed: 'Counting failed',
  englishWords: 'English words',
  chineseCharacters: 'Chinese characters',
  noSelection: 'Select text in the source first.',
  selectionTooLarge: 'The selection is too large. Narrow it or count the current file.',
  untitled: '(Untitled)',
  note: 'Note',
  texcountReference: 'TeXcount reference',
  texcountReferenceValue: count => `${count} (TeXcount default rules)`,
  summary: (en, zh) => `${en} words · ${zh} chars`,
  proseValue: (en, zh) => `${en} words · ${zh} chars`,
  unitValue: count => `${count} items`,
  categoryLabels: {
    body: 'Body',
    abstract: 'Abstract',
    title: 'Title',
    headings: 'Headings',
    captions: 'Captions',
    tables: 'Tables',
    footnotes: 'Footnotes',
    appendix: 'Appendix',
    citations: 'Citations',
    references: 'References',
    math: 'Math'
  },
  unitLabels: {
    inlineMath: 'Inline math',
    displayMath: 'Display math',
    figures: 'Figures',
    tables: 'Tables',
    citations: 'Citations',
    math: 'Math'
  }
};

const CHINESE: PanelMessages = {
  openWorkspaceFirst: '请先打开项目工作区。',
  loadProjectFailed: '无法读取项目',
  loadingProject: '正在读取项目…',
  retry: '重试',
  stopCompile: '停止编译',
  compile: '编译',
  compileMainFile: '编译主文件',
  enableCompile: '启用编译',
  actionFailed: '操作失败',
  mainFile: '主文件',
  engine: '编译引擎',
  compileTiming: '编译时机',
  compileModeOnSave: '保存时',
  compileModeAuto: '自动',
  compileModeManual: '手动',
  outline: '大纲',
  documentOutline: '文档大纲',
  diagnosticsTitle: count => (count ? `诊断（${count}）` : '诊断'),
  compileFailed: '编译失败',
  autoDetect: '自动识别',
  pinFile: name => `固定为 ${name}`,
  wordCount: '字数统计',
  wordCountWithSummary: summary => `字数统计（${summary}）`,
  counting: '正在统计…',
  refresh: '刷新',
  refreshCount: '刷新统计',
  countSettings: '统计设置',
  hideCountSettings: '收起统计设置',
  countScope: '统计范围',
  scopeProject: '整个项目',
  scopeFile: '当前文件',
  scopeSelection: '选区',
  includedCategories: '计入的分类',
  show: '显示',
  categoryBreakdown: '分类明细',
  sectionCounts: '分节统计',
  countingFailed: '统计失败',
  englishWords: '英文单词',
  chineseCharacters: '中文字符',
  noSelection: '请先在源码中选中文字。',
  selectionTooLarge: '选区过大，请缩小选区或统计当前文件。',
  untitled: '（无标题）',
  note: '提示',
  texcountReference: 'TeXcount 参考值',
  texcountReferenceValue: count => `${count}（按 TeXcount 默认规则统计）`,
  summary: (en, zh) => `${en} 词 · ${zh} 字`,
  proseValue: (en, zh) => `${en} 词 · ${zh} 字`,
  unitValue: count => `${count} 处`,
  categoryLabels: {
    body: '正文',
    abstract: '摘要',
    title: '标题',
    headings: '章节标题',
    captions: '图表标题',
    tables: '表格内容',
    footnotes: '脚注',
    appendix: '附录',
    citations: '引用',
    references: '参考文献',
    math: '数学'
  },
  unitLabels: {
    inlineMath: '行内公式',
    displayMath: '行间公式',
    figures: '图',
    tables: '表',
    citations: '引用',
    math: '数学'
  }
};

export const ENGLISH_MESSAGES: PanelMessages = ENGLISH;
export const CHINESE_MESSAGES: PanelMessages = CHINESE;

export function panelMessages(locale?: string): PanelMessages {
  return isChinese(locale) ? CHINESE_MESSAGES : ENGLISH_MESSAGES;
}
