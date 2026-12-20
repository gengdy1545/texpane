import type { WordCategory } from '../../packages/core/src/word-count-types.js';
import { resolveUiLocale } from '../../packages/editor/src/locale.js';

export interface NodeHelp {
  summary: string;
  detail: string;
}

/** Every user-facing string in the native panel. Unsupported locales fall back to English. */
export interface PanelMessages {
  // Panel shell
  openWorkspaceFirst: string;
  loadProjectFailed: string;
  workspaceUnavailable: string;
  connectedProjectFailed: string;
  reloadProject: string;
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
  // Remote workspace connection
  remoteConnecting: string;
  remoteEnvironment: string;
  remoteRetry: string;
  remoteReconnecting: string;
  remoteDisconnect: string;
  remoteAuthFailed: string;
  remoteProjectMismatch: string;
  remoteTooManyConnections: string;
  remoteUnreachable: string;
  remoteNotTexPane: string;
  remoteVersionMismatch: string;
  // Managed SSH connection
  managedFinding: string;
  managedInspecting: string;
  managedEnvironment: string;
  managedChoosePlaceholder: string;
  managedConnect: string;
  managedConnecting: string;
  managedConnectTooltip: string;
  managedUnavailable: string;
  managedNoMatch: string;
  managedTargetChanged: string;
  managedInvalidAlias: string;
  managedNodeRequired: NodeHelp;
  managedNodeIncompatible: NodeHelp;
  managedNodeRuntimeInvalid: NodeHelp;
  showNodeHelp: string;
  hideNodeHelp: string;
  managedStartFailed: string;
  managedTunnelFailed: string;
  managedTimeout: string;
  managedCancelled: string;
  // Project selection
  cancel: string;
  workspaceRoot: string;
  project: string;
  projectChoose: string;
  projectChooseMain: string;
  projectRescan: string;
  projectScanning: string;
  projectNone: string;
  folderTruncated: string;
  // Main-file selector
  mainFileNone: string;
  mainBrowse: string;
  mainRestore: string;
  mainTree: string;
  mainLoading: string;
  mainLoadFailed: string;
  mainEmpty: string;
  mainUse: string;
  previousPage: string;
  nextPage: string;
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
  categoryBreakdown: string;
  sectionCounts: string;
  countingFailed: string;
  englishWords: string;
  chineseCharacters: string;
  noSelection: string;
  selectionTooLarge: string;
  untitled: string;
  countNotice: (message: string) => string;
  showCountNotes: string;
  hideCountNotes: string;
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
  workspaceUnavailable: 'The workspace is temporarily unavailable. Try again.',
  connectedProjectFailed: 'Could not load project.',
  reloadProject: 'Reload project',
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
  remoteConnecting: 'Verifying the remote connection…',
  remoteEnvironment: 'Remote environment',
  remoteRetry: 'Connection failed. Try again.',
  remoteReconnecting: 'Reconnecting…',
  remoteDisconnect: 'Disconnect',
  remoteAuthFailed: 'The remote TeXPane service rejected this connection. Try again.',
  remoteProjectMismatch: 'The remote service is serving a different project. Try again.',
  remoteTooManyConnections: 'Too many remote connections are open. Disconnect one and try again.',
  remoteUnreachable: 'Could not reach the remote TeXPane service. Try again.',
  remoteNotTexPane: 'The remote service is not TeXPane.',
  remoteVersionMismatch: 'The remote TeXPane version does not match this plugin.',
  managedFinding: 'Looking for the remote environment…',
  managedInspecting: 'Inspecting environment…',
  managedEnvironment: 'Environment',
  managedChoosePlaceholder: 'Choose an environment…',
  managedConnect: 'Connect',
  managedConnecting: 'Connecting over SSH…',
  managedConnectTooltip: 'Start a temporary TeXPane service over SSH',
  managedUnavailable: 'Managed SSH is not available for this workspace on this host.',
  managedNoMatch: 'No matching remote environment was found for this workspace.',
  managedTargetChanged: 'The workspace changed before the connection completed. Try again.',
  managedInvalidAlias: 'The SSH configuration for this environment is not valid. Check it and try again.',
  managedNodeRequired: {
    summary: 'Node.js was not found.',
    detail: 'Install Node.js 22 or newer on the remote host or add it to the SSH session’s PATH.'
  },
  managedNodeIncompatible: {
    summary: 'The remote Node.js version is too old.',
    detail: 'Upgrade to Node.js 22 or newer and check which version comes first on the SSH session’s PATH.'
  },
  managedNodeRuntimeInvalid: {
    summary: 'Remote Node.js verification failed.',
    detail:
      'Check the installation and permissions or add a trusted Node.js 22 or newer to the SSH session’s PATH.'
  },
  showNodeHelp: 'Show troubleshooting steps',
  hideNodeHelp: 'Hide troubleshooting steps',
  managedStartFailed: 'Could not start the TeXPane service on the remote host.',
  managedTunnelFailed: 'Could not open the SSH connection to the remote host.',
  managedTimeout: 'The managed SSH connection timed out. Try again.',
  managedCancelled: 'Connection cancelled.',
  cancel: 'Cancel',
  workspaceRoot: 'Workspace root',
  project: 'Project',
  projectChoose: 'Choose a project…',
  projectChooseMain: 'Choose main file',
  projectRescan: 'Scan again',
  projectScanning: 'Scanning…',
  projectNone: 'No LaTeX project found',
  folderTruncated: 'Only part of this workspace was scanned. Some folders may be missing.',
  mainFileNone: 'No main file found',
  mainBrowse: 'Choose another .tex file…',
  mainRestore: 'Restore automatic selection',
  mainTree: 'Project .tex files',
  mainLoading: 'Loading files…',
  mainLoadFailed: 'Could not load project files.',
  mainEmpty: 'No .tex files found in this project.',
  mainUse: 'Use this file',
  previousPage: 'Previous',
  nextPage: 'Next',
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
  categoryBreakdown: 'Category breakdown',
  sectionCounts: 'Section counts',
  countingFailed: 'Counting failed',
  englishWords: 'English words',
  chineseCharacters: 'Chinese characters',
  noSelection: 'Select text in the source first.',
  selectionTooLarge: 'The selection is too large. Narrow it or count the current file.',
  untitled: '(Untitled)',
  countNotice: message => message,
  showCountNotes: 'Show count notes',
  hideCountNotes: 'Hide count notes',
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

// The shared word counter sends English notices, including literal LaTeX environment names.
const countNoticesZh = new Map([
  ['Skipped a circular include.', '已跳过循环引用。'],
  ['Document limit reached. Counts are partial.', '文档超过限制，仅统计了部分内容。'],
  ['Nesting limit reached. Counts are partial.', '嵌套层数超过限制，仅统计了部分内容。'],
  ['Skipped unreadable includes.', '已跳过无法读取的引用文件。'],
  ['Showing the first 180 sections. Totals include all sections.', '仅显示前 180 节，总数包含所有章节。'],
  ['External references need an up-to-date BibTeX build.', '请重新运行 BibTeX 以统计外部参考文献。'],
  ['Unclosed inline math.', '行内公式未闭合。'],
  ['Unclosed display math.', '行间公式未闭合。'],
  ['Skipped an ambiguous include.', '已跳过路径不明确的引用文件。'],
  ['Skipped a dynamic include.', '已跳过动态引用的文件。']
]);

const CHINESE: PanelMessages = {
  openWorkspaceFirst: '请先打开项目工作区。',
  loadProjectFailed: '无法读取项目',
  workspaceUnavailable: '工作区暂时不可用，请重试。',
  connectedProjectFailed: '项目读取失败',
  reloadProject: '重新读取',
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
  remoteConnecting: '正在验证远程连接…',
  remoteEnvironment: '远程环境',
  remoteRetry: '连接失败，请重试。',
  remoteReconnecting: '重连中…',
  remoteDisconnect: '断开连接',
  remoteAuthFailed: '远程 TeXPane 服务拒绝了此连接，请重试。',
  remoteProjectMismatch: '远程服务提供的项目不一致，请重试。',
  remoteTooManyConnections: '远程连接过多，请断开一个后重试。',
  remoteUnreachable: '无法连接远程 TeXPane，请重试。',
  remoteNotTexPane: '远程服务不是 TeXPane。',
  remoteVersionMismatch: '远程 TeXPane 版本与当前插件不匹配。',
  managedFinding: '正在查找远程环境…',
  managedInspecting: '正在检查环境…',
  managedEnvironment: '环境',
  managedChoosePlaceholder: '选择环境…',
  managedConnect: '连接',
  managedConnecting: '正在通过 SSH 连接…',
  managedConnectTooltip: '通过 SSH 启动临时 TeXPane 服务',
  managedUnavailable: '当前主机上的此工作区无法使用托管 SSH 连接。',
  managedNoMatch: '未找到与此工作区匹配的远程环境。',
  managedTargetChanged: '连接完成前工作区已变化，请重试。',
  managedInvalidAlias: '此环境的 SSH 配置无效，请检查后重试。',
  managedNodeRequired: {
    summary: '远程主机上未找到 Node.js',
    detail: '请安装 Node.js 22 或更高版本，或将已有的 Node.js 加入 SSH 会话的 PATH。'
  },
  managedNodeIncompatible: {
    summary: '远程 Node.js 版本过低',
    detail: '请升级到 Node.js 22 或更高版本，并检查 SSH 会话的 PATH 中优先使用的版本。'
  },
  managedNodeRuntimeInvalid: {
    summary: '远程 Node.js 校验失败',
    detail: '请检查安装文件和权限，或将可信的 Node.js 22 或更高版本加入 SSH 会话的 PATH。'
  },
  showNodeHelp: '查看解决方法',
  hideNodeHelp: '收起解决方法',
  managedStartFailed: '无法在远程主机上启动 TeXPane 服务。',
  managedTunnelFailed: '无法建立到远程主机的 SSH 连接。',
  managedTimeout: '托管 SSH 连接超时，请重试。',
  managedCancelled: '连接已取消。',
  cancel: '取消',
  workspaceRoot: '工作区根目录',
  project: '项目',
  projectChoose: '选择项目…',
  projectChooseMain: '选择主文件',
  projectRescan: '重新扫描',
  projectScanning: '正在扫描…',
  projectNone: '未找到 LaTeX 项目',
  folderTruncated: '仅扫描了部分工作区，部分文件夹可能未列出。',
  mainFileNone: '未找到主文件',
  mainBrowse: '选择其他 .tex 文件…',
  mainRestore: '恢复自动选择',
  mainTree: '项目中的 .tex 文件',
  mainLoading: '正在读取文件…',
  mainLoadFailed: '无法读取项目文件。',
  mainEmpty: '此项目中未找到 .tex 文件。',
  mainUse: '使用此文件',
  previousPage: '上一页',
  nextPage: '下一页',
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
  categoryBreakdown: '分类明细',
  sectionCounts: '分节统计',
  countingFailed: '统计失败',
  englishWords: '英文单词',
  chineseCharacters: '中文字符',
  noSelection: '请先在源码中选中文字。',
  selectionTooLarge: '选区过大，请缩小选区或统计当前文件。',
  untitled: '（无标题）',
  countNotice: message =>
    countNoticesZh.get(message) ?? message.replace(/^(.+) environment is not closed\.$/, '$1 环境未闭合。'),
  showCountNotes: '展开统计提示',
  hideCountNotes: '收起统计提示',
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
  return resolveUiLocale(locale) === 'zh-CN' ? CHINESE_MESSAGES : ENGLISH_MESSAGES;
}
