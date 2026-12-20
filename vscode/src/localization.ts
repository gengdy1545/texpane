import type { WordCategory } from '@texpane/core';
import { resolveUiLocale } from '../../packages/editor/src/locale.js';

/** UI strings for the VS Code host. Unsupported locales fall back to English. */
export interface HostMessages {
  outputChannelName: string;
  sidebar: {
    mainFile: string;
    diagnostics: string;
    engine: string;
    compileMode: string;
    chooseProject: string;
    scope: string;
    selection: string;
    noSelection: string;
    oversizedSelection: string;
    categories: string;
    categoryPicker: string;
    sections: string;
    wordTotal: string;
    charTotal: string;
    noProblems: string;
    noSource: string;
    untitled: string;
    counting: string;
  };
  // Workspace trust and project resolution
  trustRequired: string;
  noProject: string;
  projectOpenFailed: (name: string) => string;
  // Compilation consent and commands
  compilationDisabled: string;
  enableCompilationConfirm: (root: string) => string;
  enableCompilationButton: string;
  compilationEnabled: (project: string) => string;
  compilationDisabledNotice: (project: string) => string;
  noMain: string;
  selectProjectPlaceholder: string;
  // Main file, engine and compile mode selection
  selectMainPlaceholder: string;
  autoDetectMain: string;
  currentFileDescription: string;
  selectEnginePlaceholder: string;
  selectCompileModePlaceholder: string;
  compileModeOnSave: string;
  compileModeAuto: string;
  compileModeManual: string;
  // Word count
  wordCountScopePlaceholder: string;
  scopeProject: string;
  scopeFile: string;
  wordCountHeader: (project: string, scope: string) => string;
  wordCountSummary: (en: number, zh: number) => string;
  wordCountSummaryInfo: (summary: string) => string;
  showDetails: string;
  countedSavedContent: string;
  proseValue: (en: number, zh: number) => string;
  unitValue: (count: number) => string;
  categoryLabels: Record<WordCategory, string>;
  unitLabels: {
    inlineMath: string;
    displayMath: string;
    figures: string;
    tables: string;
    sections: string;
    notices: string;
  };
  translateNotice: (notice: string) => string;
  // SyncTeX navigation
  openTexFileFirst: string;
  fileNotInProject: string;
  saveBeforeForward: string;
  // Error messages
  untrusted: string;
  notFound: string;
  forbiddenPath: string;
  notAllowed: string;
  outsideProject: string;
  invalidPath: string;
  symlink: string;
  tooLarge: string;
  badRequest: string;
  syncUnavailable: string;
  toolMissing: string;
  syncFailed: string;
  staleRevision: string;
  compileFailed: string;
  actionFailed: string;
  couldNotOpenSource: string;
}

const ENGLISH_NOTICES: Record<string, string> = {};
const CHINESE_NOTICES: Record<string, string> = {
  'Skipped a circular include.': '已跳过循环引用。',
  'Document limit reached. Counts are partial.': '已达到文档上限，统计结果为部分结果。',
  'Skipped unreadable includes.': '已跳过无法读取的包含文件。',
  'Showing the first 180 sections. Totals include all sections.': '仅显示前 180 个章节，总计包含所有章节。',
  'External references need an up-to-date BibTeX build.': '外部参考文献需要最新的 BibTeX 构建结果。'
};

const ENGLISH: HostMessages = {
  sidebar: {
    mainFile: 'Main file',
    diagnostics: 'Diagnostics',
    engine: 'Engine',
    compileMode: 'Mode',
    chooseProject: 'Select project',
    scope: 'Scope',
    selection: 'Selection',
    noSelection: 'Select text in a .tex file',
    oversizedSelection: 'Select a smaller range',
    categories: 'Category breakdown',
    categoryPicker: 'Choose categories to count',
    sections: 'Section counts',
    wordTotal: 'English words',
    charTotal: 'Chinese characters',
    noProblems: 'No diagnostics',
    noSource: 'No LaTeX project found',
    untitled: 'Untitled',
    counting: 'Counting…'
  },
  outputChannelName: 'TeXPane',
  trustRequired: 'TeXPane requires a trusted workspace. Trust this workspace to use TeXPane.',
  noProject: 'No TeXPane project is open in this workspace.',
  projectOpenFailed: name => `TeXPane could not open the project ${name}.`,
  compilationDisabled:
    'Compilation is disabled for this project. Enable it with the TeXPane: Toggle Compilation command.',
  enableCompilationConfirm: root =>
    `Allow TeXPane to run TeX compilation tools (latexmk and SyncTeX) for the project at "${root}"? Compilation runs on the workspace host.`,
  enableCompilationButton: 'Enable Compilation',
  compilationEnabled: project => `TeXPane compilation is enabled for ${project}.`,
  compilationDisabledNotice: project => `TeXPane compilation is disabled for ${project}.`,
  noMain: 'No compilable main file was found. Select a main file first.',
  selectProjectPlaceholder: 'Select a TeXPane project',
  selectMainPlaceholder: 'Select the main document',
  autoDetectMain: 'Auto-detect',
  currentFileDescription: 'Current file',
  selectEnginePlaceholder: 'Select the TeX engine',
  selectCompileModePlaceholder: 'Select when TeXPane compiles',
  compileModeOnSave: 'On save',
  compileModeAuto: 'Auto',
  compileModeManual: 'Manual',
  wordCountScopePlaceholder: 'Select what to count',
  scopeProject: 'Whole project',
  scopeFile: 'Current file',
  wordCountHeader: (project, scope) => `TeXPane word count — ${project} (${scope})`,
  wordCountSummary: (en, zh) => `${en} words · ${zh} chars`,
  wordCountSummaryInfo: summary => `Word count: ${summary}`,
  showDetails: 'Show Details',
  countedSavedContent: 'Word counts use saved file content.',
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
    sections: 'Sections',
    notices: 'Notices'
  },
  translateNotice: notice => ENGLISH_NOTICES[notice] ?? notice,
  openTexFileFirst: 'Open a .tex file in a TeXPane project first.',
  fileNotInProject: 'The active file is not part of a TeXPane project.',
  saveBeforeForward: 'Save the file before running forward SyncTeX.',
  untrusted: 'Enable compilation for this project first.',
  notFound: 'The file was not found.',
  forbiddenPath: 'That file is not accessible.',
  notAllowed: 'That file type or value is not allowed.',
  outsideProject: 'That file is outside the project.',
  invalidPath: 'The path is invalid.',
  symlink: 'Symbolic links cannot be used here.',
  tooLarge: 'The file is too large.',
  badRequest: 'The request is invalid.',
  syncUnavailable: 'No successfully compiled PDF with SyncTeX data is available.',
  toolMissing: 'A required TeX tool was not found on the workspace host.',
  syncFailed: 'SyncTeX failed. Check the TeX tools and the last build.',
  staleRevision: 'The PDF changed. Run the command again.',
  compileFailed: 'Compilation failed.',
  actionFailed: 'TeXPane could not complete the action.',
  couldNotOpenSource: 'Could not open the source location.'
};

const CHINESE: HostMessages = {
  sidebar: {
    mainFile: '主文件',
    diagnostics: '诊断',
    engine: '编译引擎',
    compileMode: '编译时机',
    chooseProject: '选择项目',
    scope: '统计范围',
    selection: '选区',
    noSelection: '请在 .tex 文件中选择文本',
    oversizedSelection: '选区过大，请缩小范围',
    categories: '分类明细',
    categoryPicker: '选择计入统计的分类',
    sections: '分节统计',
    wordTotal: '英文单词',
    charTotal: '中文字符',
    noProblems: '暂无诊断',
    noSource: '未找到 LaTeX 项目',
    untitled: '无标题',
    counting: '统计中…'
  },
  outputChannelName: 'TeXPane',
  trustRequired: 'TeXPane 需要受信任的工作区。请信任此工作区后再使用 TeXPane。',
  noProject: '此工作区中没有打开的 TeXPane 项目。',
  projectOpenFailed: name => `TeXPane 无法打开项目 ${name}。`,
  compilationDisabled: '此项目已禁用编译。请使用“TeXPane: 启用或停用编译”命令启用。',
  enableCompilationConfirm: root =>
    `允许 TeXPane 为 "${root}" 中的项目运行 TeX 编译工具（latexmk 和 SyncTeX）吗？编译将在工作区主机上运行。`,
  enableCompilationButton: '启用编译',
  compilationEnabled: project => `已为 ${project} 启用 TeXPane 编译。`,
  compilationDisabledNotice: project => `已为 ${project} 禁用 TeXPane 编译。`,
  noMain: '未找到可编译的主文件。请先选择主文件。',
  selectProjectPlaceholder: '选择 TeXPane 项目',
  selectMainPlaceholder: '选择主文档',
  autoDetectMain: '自动识别',
  currentFileDescription: '当前文件',
  selectEnginePlaceholder: '选择 TeX 编译引擎',
  selectCompileModePlaceholder: '选择 TeXPane 编译时机',
  compileModeOnSave: '保存时',
  compileModeAuto: '自动',
  compileModeManual: '手动',
  wordCountScopePlaceholder: '选择统计范围',
  scopeProject: '整个项目',
  scopeFile: '当前文件',
  wordCountHeader: (project, scope) => `TeXPane 字数统计 — ${project}（${scope}）`,
  wordCountSummary: (en, zh) => `${en} 词 · ${zh} 字`,
  wordCountSummaryInfo: summary => `字数统计：${summary}`,
  showDetails: '显示明细',
  countedSavedContent: '字数统计使用已保存的文件内容。',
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
    sections: '分节统计',
    notices: '提示'
  },
  translateNotice: notice => CHINESE_NOTICES[notice] ?? notice,
  openTexFileFirst: '请先在 TeXPane 项目中打开一个 .tex 文件。',
  fileNotInProject: '当前文件不属于任何 TeXPane 项目。',
  saveBeforeForward: '运行正向 SyncTeX 前请先保存文件。',
  untrusted: '请先为此项目启用编译。',
  notFound: '未找到该文件。',
  forbiddenPath: '无法访问该文件。',
  notAllowed: '不允许该文件类型或取值。',
  outsideProject: '该文件位于项目之外。',
  invalidPath: '路径无效。',
  symlink: '此处不能使用符号链接。',
  tooLarge: '文件过大。',
  badRequest: '请求无效。',
  syncUnavailable: '没有可用的已成功编译且包含 SyncTeX 数据的 PDF。',
  toolMissing: '在工作区主机上未找到所需的 TeX 工具。',
  syncFailed: 'SyncTeX 失败。请检查 TeX 工具和上次构建结果。',
  staleRevision: 'PDF 已更新，请重新运行命令。',
  compileFailed: '编译失败。',
  actionFailed: 'TeXPane 无法完成该操作。',
  couldNotOpenSource: '无法打开源码位置。'
};

export const ENGLISH_MESSAGES: HostMessages = ENGLISH;
export const CHINESE_MESSAGES: HostMessages = CHINESE;

export function hostMessages(language: string | undefined): HostMessages {
  return resolveUiLocale(language) === 'zh-CN' ? CHINESE_MESSAGES : ENGLISH_MESSAGES;
}
