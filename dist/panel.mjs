// plugin/src/panel.tsx
import {
  atom as atom2,
  Box,
  Button,
  Callout as Callout2,
  Collapsible as Collapsible2,
  EmptyState,
  env as env2,
  Heading,
  host,
  IconButton as IconButton2,
  List as List2,
  ListItem as ListItem2,
  on,
  plugin as plugin2,
  read as read2,
  Row as Row2,
  Select as Select2,
  Separator,
  set as set2,
  Spinner as Spinner2,
  Stack as Stack2,
  Switch,
  Text as Text2,
  Tree
} from "orca";

// packages/editor/src/locale.ts
function resolveUiLocale(locale) {
  if (typeof locale !== "string") return "en";
  const tag = locale.trim().replaceAll("_", "-");
  return /^zh(?:-(?:CN|SG|Hans(?:-[a-z]{2})?))?$/i.test(tag) ? "zh-CN" : "en";
}

// plugin/src/panel-messages.ts
var ENGLISH = {
  openWorkspaceFirst: "Open a project workspace first.",
  loadProjectFailed: "Could not load project",
  workspaceUnavailable: "The workspace is temporarily unavailable. Try again.",
  connectedProjectFailed: "Could not load project.",
  reloadProject: "Reload project",
  loadingProject: "Loading project\u2026",
  retry: "Retry",
  stopCompile: "Stop compilation",
  compile: "Compile",
  compileMainFile: "Compile main file",
  enableCompile: "Enable compilation",
  actionFailed: "Action failed",
  mainFile: "Main file",
  engine: "Engine",
  compileTiming: "When to compile",
  compileModeOnSave: "On save",
  compileModeAuto: "Auto",
  compileModeManual: "Manual",
  outline: "Outline",
  documentOutline: "Document outline",
  diagnosticsTitle: (count) => count ? `Diagnostics (${count})` : "Diagnostics",
  compileFailed: "Compilation failed",
  remoteConnecting: "Verifying the remote connection\u2026",
  remoteEnvironment: "Remote environment",
  remoteRetry: "Connection failed. Try again.",
  remoteReconnecting: "Reconnecting\u2026",
  remoteDisconnect: "Disconnect",
  remoteAuthFailed: "The remote TeXPane service rejected this connection. Try again.",
  remoteProjectMismatch: "The remote service is serving a different project. Try again.",
  remoteTooManyConnections: "Too many remote connections are open. Disconnect one and try again.",
  remoteUnreachable: "Could not reach the remote TeXPane service. Try again.",
  remoteNotTexPane: "The remote service is not TeXPane.",
  remoteVersionMismatch: "The remote TeXPane version does not match this plugin.",
  managedFinding: "Looking for the remote environment\u2026",
  managedInspecting: "Inspecting environment\u2026",
  managedEnvironment: "Environment",
  managedChoosePlaceholder: "Choose an environment\u2026",
  managedConnect: "Connect",
  managedConnecting: "Connecting over SSH\u2026",
  managedConnectTooltip: "Start a temporary TeXPane service over SSH",
  managedUnavailable: "Managed SSH is not available for this workspace on this host.",
  managedNoMatch: "No matching remote environment was found for this workspace.",
  managedTargetChanged: "The workspace changed before the connection completed. Try again.",
  managedInvalidAlias: "The SSH configuration for this environment is not valid. Check it and try again.",
  managedNodeRequired: {
    summary: "Node.js was not found.",
    detail: "Install Node.js 22 or newer on the remote host or add it to the SSH session\u2019s PATH."
  },
  managedNodeIncompatible: {
    summary: "The remote Node.js version is too old.",
    detail: "Upgrade to Node.js 22 or newer and check which version comes first on the SSH session\u2019s PATH."
  },
  managedNodeRuntimeInvalid: {
    summary: "Remote Node.js verification failed.",
    detail: "Check the installation and permissions or add a trusted Node.js 22 or newer to the SSH session\u2019s PATH."
  },
  showNodeHelp: "Show troubleshooting steps",
  hideNodeHelp: "Hide troubleshooting steps",
  managedStartFailed: "Could not start the TeXPane service on the remote host.",
  managedTunnelFailed: "Could not open the SSH connection to the remote host.",
  managedTimeout: "The managed SSH connection timed out. Try again.",
  managedCancelled: "Connection cancelled.",
  cancel: "Cancel",
  workspaceRoot: "Workspace root",
  project: "Project",
  projectChoose: "Choose a project\u2026",
  projectChooseMain: "Choose main file",
  projectRescan: "Scan again",
  projectScanning: "Scanning\u2026",
  projectNone: "No LaTeX project found",
  folderTruncated: "Only part of this workspace was scanned. Some folders may be missing.",
  mainFileNone: "No main file found",
  mainBrowse: "Choose another .tex file\u2026",
  mainRestore: "Restore automatic selection",
  mainTree: "Project .tex files",
  mainLoading: "Loading files\u2026",
  mainLoadFailed: "Could not load project files.",
  mainEmpty: "No .tex files found in this project.",
  mainUse: "Use this file",
  previousPage: "Previous",
  nextPage: "Next",
  wordCount: "Word count",
  wordCountWithSummary: (summary) => `Word count (${summary})`,
  counting: "Counting\u2026",
  refresh: "Refresh",
  refreshCount: "Refresh count",
  countSettings: "Count settings",
  hideCountSettings: "Hide count settings",
  countScope: "Count scope",
  scopeProject: "Whole project",
  scopeFile: "Current file",
  scopeSelection: "Selection",
  includedCategories: "Included categories",
  categoryBreakdown: "Category breakdown",
  sectionCounts: "Section counts",
  countingFailed: "Counting failed",
  englishWords: "English words",
  chineseCharacters: "Chinese characters",
  noSelection: "Select text in the source first.",
  selectionTooLarge: "The selection is too large. Narrow it or count the current file.",
  untitled: "(Untitled)",
  countNotice: (message) => message,
  showCountNotes: "Show count notes",
  hideCountNotes: "Hide count notes",
  summary: (en, zh) => `${en} words \xB7 ${zh} chars`,
  proseValue: (en, zh) => `${en} words \xB7 ${zh} chars`,
  unitValue: (count) => `${count} items`,
  categoryLabels: {
    body: "Body",
    abstract: "Abstract",
    title: "Title",
    headings: "Headings",
    captions: "Captions",
    tables: "Tables",
    footnotes: "Footnotes",
    appendix: "Appendix",
    citations: "Citations",
    references: "References",
    math: "Math"
  },
  unitLabels: {
    inlineMath: "Inline math",
    displayMath: "Display math",
    figures: "Figures",
    tables: "Tables",
    citations: "Citations",
    math: "Math"
  }
};
var countNoticesZh = /* @__PURE__ */ new Map([
  ["Skipped a circular include.", "\u5DF2\u8DF3\u8FC7\u5FAA\u73AF\u5F15\u7528\u3002"],
  ["Document limit reached. Counts are partial.", "\u6587\u6863\u8D85\u8FC7\u9650\u5236\uFF0C\u4EC5\u7EDF\u8BA1\u4E86\u90E8\u5206\u5185\u5BB9\u3002"],
  ["Nesting limit reached. Counts are partial.", "\u5D4C\u5957\u5C42\u6570\u8D85\u8FC7\u9650\u5236\uFF0C\u4EC5\u7EDF\u8BA1\u4E86\u90E8\u5206\u5185\u5BB9\u3002"],
  ["Skipped unreadable includes.", "\u5DF2\u8DF3\u8FC7\u65E0\u6CD5\u8BFB\u53D6\u7684\u5F15\u7528\u6587\u4EF6\u3002"],
  ["Showing the first 180 sections. Totals include all sections.", "\u4EC5\u663E\u793A\u524D 180 \u8282\uFF0C\u603B\u6570\u5305\u542B\u6240\u6709\u7AE0\u8282\u3002"],
  ["External references need an up-to-date BibTeX build.", "\u8BF7\u91CD\u65B0\u8FD0\u884C BibTeX \u4EE5\u7EDF\u8BA1\u5916\u90E8\u53C2\u8003\u6587\u732E\u3002"],
  ["Unclosed inline math.", "\u884C\u5185\u516C\u5F0F\u672A\u95ED\u5408\u3002"],
  ["Unclosed display math.", "\u884C\u95F4\u516C\u5F0F\u672A\u95ED\u5408\u3002"],
  ["Skipped an ambiguous include.", "\u5DF2\u8DF3\u8FC7\u8DEF\u5F84\u4E0D\u660E\u786E\u7684\u5F15\u7528\u6587\u4EF6\u3002"],
  ["Skipped a dynamic include.", "\u5DF2\u8DF3\u8FC7\u52A8\u6001\u5F15\u7528\u7684\u6587\u4EF6\u3002"]
]);
var CHINESE = {
  openWorkspaceFirst: "\u8BF7\u5148\u6253\u5F00\u9879\u76EE\u5DE5\u4F5C\u533A\u3002",
  loadProjectFailed: "\u65E0\u6CD5\u8BFB\u53D6\u9879\u76EE",
  workspaceUnavailable: "\u5DE5\u4F5C\u533A\u6682\u65F6\u4E0D\u53EF\u7528\uFF0C\u8BF7\u91CD\u8BD5\u3002",
  connectedProjectFailed: "\u9879\u76EE\u8BFB\u53D6\u5931\u8D25",
  reloadProject: "\u91CD\u65B0\u8BFB\u53D6",
  loadingProject: "\u6B63\u5728\u8BFB\u53D6\u9879\u76EE\u2026",
  retry: "\u91CD\u8BD5",
  stopCompile: "\u505C\u6B62\u7F16\u8BD1",
  compile: "\u7F16\u8BD1",
  compileMainFile: "\u7F16\u8BD1\u4E3B\u6587\u4EF6",
  enableCompile: "\u542F\u7528\u7F16\u8BD1",
  actionFailed: "\u64CD\u4F5C\u5931\u8D25",
  mainFile: "\u4E3B\u6587\u4EF6",
  engine: "\u7F16\u8BD1\u5F15\u64CE",
  compileTiming: "\u7F16\u8BD1\u65F6\u673A",
  compileModeOnSave: "\u4FDD\u5B58\u65F6",
  compileModeAuto: "\u81EA\u52A8",
  compileModeManual: "\u624B\u52A8",
  outline: "\u5927\u7EB2",
  documentOutline: "\u6587\u6863\u5927\u7EB2",
  diagnosticsTitle: (count) => count ? `\u8BCA\u65AD\uFF08${count}\uFF09` : "\u8BCA\u65AD",
  compileFailed: "\u7F16\u8BD1\u5931\u8D25",
  remoteConnecting: "\u6B63\u5728\u9A8C\u8BC1\u8FDC\u7A0B\u8FDE\u63A5\u2026",
  remoteEnvironment: "\u8FDC\u7A0B\u73AF\u5883",
  remoteRetry: "\u8FDE\u63A5\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u3002",
  remoteReconnecting: "\u91CD\u8FDE\u4E2D\u2026",
  remoteDisconnect: "\u65AD\u5F00\u8FDE\u63A5",
  remoteAuthFailed: "\u8FDC\u7A0B TeXPane \u670D\u52A1\u62D2\u7EDD\u4E86\u6B64\u8FDE\u63A5\uFF0C\u8BF7\u91CD\u8BD5\u3002",
  remoteProjectMismatch: "\u8FDC\u7A0B\u670D\u52A1\u63D0\u4F9B\u7684\u9879\u76EE\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u8BD5\u3002",
  remoteTooManyConnections: "\u8FDC\u7A0B\u8FDE\u63A5\u8FC7\u591A\uFF0C\u8BF7\u65AD\u5F00\u4E00\u4E2A\u540E\u91CD\u8BD5\u3002",
  remoteUnreachable: "\u65E0\u6CD5\u8FDE\u63A5\u8FDC\u7A0B TeXPane\uFF0C\u8BF7\u91CD\u8BD5\u3002",
  remoteNotTexPane: "\u8FDC\u7A0B\u670D\u52A1\u4E0D\u662F TeXPane\u3002",
  remoteVersionMismatch: "\u8FDC\u7A0B TeXPane \u7248\u672C\u4E0E\u5F53\u524D\u63D2\u4EF6\u4E0D\u5339\u914D\u3002",
  managedFinding: "\u6B63\u5728\u67E5\u627E\u8FDC\u7A0B\u73AF\u5883\u2026",
  managedInspecting: "\u6B63\u5728\u68C0\u67E5\u73AF\u5883\u2026",
  managedEnvironment: "\u73AF\u5883",
  managedChoosePlaceholder: "\u9009\u62E9\u73AF\u5883\u2026",
  managedConnect: "\u8FDE\u63A5",
  managedConnecting: "\u6B63\u5728\u901A\u8FC7 SSH \u8FDE\u63A5\u2026",
  managedConnectTooltip: "\u901A\u8FC7 SSH \u542F\u52A8\u4E34\u65F6 TeXPane \u670D\u52A1",
  managedUnavailable: "\u5F53\u524D\u4E3B\u673A\u4E0A\u7684\u6B64\u5DE5\u4F5C\u533A\u65E0\u6CD5\u4F7F\u7528\u6258\u7BA1 SSH \u8FDE\u63A5\u3002",
  managedNoMatch: "\u672A\u627E\u5230\u4E0E\u6B64\u5DE5\u4F5C\u533A\u5339\u914D\u7684\u8FDC\u7A0B\u73AF\u5883\u3002",
  managedTargetChanged: "\u8FDE\u63A5\u5B8C\u6210\u524D\u5DE5\u4F5C\u533A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5\u3002",
  managedInvalidAlias: "\u6B64\u73AF\u5883\u7684 SSH \u914D\u7F6E\u65E0\u6548\uFF0C\u8BF7\u68C0\u67E5\u540E\u91CD\u8BD5\u3002",
  managedNodeRequired: {
    summary: "\u8FDC\u7A0B\u4E3B\u673A\u4E0A\u672A\u627E\u5230 Node.js",
    detail: "\u8BF7\u5B89\u88C5 Node.js 22 \u6216\u66F4\u9AD8\u7248\u672C\uFF0C\u6216\u5C06\u5DF2\u6709\u7684 Node.js \u52A0\u5165 SSH \u4F1A\u8BDD\u7684 PATH\u3002"
  },
  managedNodeIncompatible: {
    summary: "\u8FDC\u7A0B Node.js \u7248\u672C\u8FC7\u4F4E",
    detail: "\u8BF7\u5347\u7EA7\u5230 Node.js 22 \u6216\u66F4\u9AD8\u7248\u672C\uFF0C\u5E76\u68C0\u67E5 SSH \u4F1A\u8BDD\u7684 PATH \u4E2D\u4F18\u5148\u4F7F\u7528\u7684\u7248\u672C\u3002"
  },
  managedNodeRuntimeInvalid: {
    summary: "\u8FDC\u7A0B Node.js \u6821\u9A8C\u5931\u8D25",
    detail: "\u8BF7\u68C0\u67E5\u5B89\u88C5\u6587\u4EF6\u548C\u6743\u9650\uFF0C\u6216\u5C06\u53EF\u4FE1\u7684 Node.js 22 \u6216\u66F4\u9AD8\u7248\u672C\u52A0\u5165 SSH \u4F1A\u8BDD\u7684 PATH\u3002"
  },
  showNodeHelp: "\u67E5\u770B\u89E3\u51B3\u65B9\u6CD5",
  hideNodeHelp: "\u6536\u8D77\u89E3\u51B3\u65B9\u6CD5",
  managedStartFailed: "\u65E0\u6CD5\u5728\u8FDC\u7A0B\u4E3B\u673A\u4E0A\u542F\u52A8 TeXPane \u670D\u52A1\u3002",
  managedTunnelFailed: "\u65E0\u6CD5\u5EFA\u7ACB\u5230\u8FDC\u7A0B\u4E3B\u673A\u7684 SSH \u8FDE\u63A5\u3002",
  managedTimeout: "\u6258\u7BA1 SSH \u8FDE\u63A5\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5\u3002",
  managedCancelled: "\u8FDE\u63A5\u5DF2\u53D6\u6D88\u3002",
  cancel: "\u53D6\u6D88",
  workspaceRoot: "\u5DE5\u4F5C\u533A\u6839\u76EE\u5F55",
  project: "\u9879\u76EE",
  projectChoose: "\u9009\u62E9\u9879\u76EE\u2026",
  projectChooseMain: "\u9009\u62E9\u4E3B\u6587\u4EF6",
  projectRescan: "\u91CD\u65B0\u626B\u63CF",
  projectScanning: "\u6B63\u5728\u626B\u63CF\u2026",
  projectNone: "\u672A\u627E\u5230 LaTeX \u9879\u76EE",
  folderTruncated: "\u4EC5\u626B\u63CF\u4E86\u90E8\u5206\u5DE5\u4F5C\u533A\uFF0C\u90E8\u5206\u6587\u4EF6\u5939\u53EF\u80FD\u672A\u5217\u51FA\u3002",
  mainFileNone: "\u672A\u627E\u5230\u4E3B\u6587\u4EF6",
  mainBrowse: "\u9009\u62E9\u5176\u4ED6 .tex \u6587\u4EF6\u2026",
  mainRestore: "\u6062\u590D\u81EA\u52A8\u9009\u62E9",
  mainTree: "\u9879\u76EE\u4E2D\u7684 .tex \u6587\u4EF6",
  mainLoading: "\u6B63\u5728\u8BFB\u53D6\u6587\u4EF6\u2026",
  mainLoadFailed: "\u65E0\u6CD5\u8BFB\u53D6\u9879\u76EE\u6587\u4EF6\u3002",
  mainEmpty: "\u6B64\u9879\u76EE\u4E2D\u672A\u627E\u5230 .tex \u6587\u4EF6\u3002",
  mainUse: "\u4F7F\u7528\u6B64\u6587\u4EF6",
  previousPage: "\u4E0A\u4E00\u9875",
  nextPage: "\u4E0B\u4E00\u9875",
  wordCount: "\u5B57\u6570\u7EDF\u8BA1",
  wordCountWithSummary: (summary) => `\u5B57\u6570\u7EDF\u8BA1\uFF08${summary}\uFF09`,
  counting: "\u6B63\u5728\u7EDF\u8BA1\u2026",
  refresh: "\u5237\u65B0",
  refreshCount: "\u5237\u65B0\u7EDF\u8BA1",
  countSettings: "\u7EDF\u8BA1\u8BBE\u7F6E",
  hideCountSettings: "\u6536\u8D77\u7EDF\u8BA1\u8BBE\u7F6E",
  countScope: "\u7EDF\u8BA1\u8303\u56F4",
  scopeProject: "\u6574\u4E2A\u9879\u76EE",
  scopeFile: "\u5F53\u524D\u6587\u4EF6",
  scopeSelection: "\u9009\u533A",
  includedCategories: "\u8BA1\u5165\u7684\u5206\u7C7B",
  categoryBreakdown: "\u5206\u7C7B\u660E\u7EC6",
  sectionCounts: "\u5206\u8282\u7EDF\u8BA1",
  countingFailed: "\u7EDF\u8BA1\u5931\u8D25",
  englishWords: "\u82F1\u6587\u5355\u8BCD",
  chineseCharacters: "\u4E2D\u6587\u5B57\u7B26",
  noSelection: "\u8BF7\u5148\u5728\u6E90\u7801\u4E2D\u9009\u4E2D\u6587\u5B57\u3002",
  selectionTooLarge: "\u9009\u533A\u8FC7\u5927\uFF0C\u8BF7\u7F29\u5C0F\u9009\u533A\u6216\u7EDF\u8BA1\u5F53\u524D\u6587\u4EF6\u3002",
  untitled: "\uFF08\u65E0\u6807\u9898\uFF09",
  countNotice: (message) => countNoticesZh.get(message) ?? message.replace(/^(.+) environment is not closed\.$/, "$1 \u73AF\u5883\u672A\u95ED\u5408\u3002"),
  showCountNotes: "\u5C55\u5F00\u7EDF\u8BA1\u63D0\u793A",
  hideCountNotes: "\u6536\u8D77\u7EDF\u8BA1\u63D0\u793A",
  summary: (en, zh) => `${en} \u8BCD \xB7 ${zh} \u5B57`,
  proseValue: (en, zh) => `${en} \u8BCD \xB7 ${zh} \u5B57`,
  unitValue: (count) => `${count} \u5904`,
  categoryLabels: {
    body: "\u6B63\u6587",
    abstract: "\u6458\u8981",
    title: "\u6807\u9898",
    headings: "\u7AE0\u8282\u6807\u9898",
    captions: "\u56FE\u8868\u6807\u9898",
    tables: "\u8868\u683C\u5185\u5BB9",
    footnotes: "\u811A\u6CE8",
    appendix: "\u9644\u5F55",
    citations: "\u5F15\u7528",
    references: "\u53C2\u8003\u6587\u732E",
    math: "\u6570\u5B66"
  },
  unitLabels: {
    inlineMath: "\u884C\u5185\u516C\u5F0F",
    displayMath: "\u884C\u95F4\u516C\u5F0F",
    figures: "\u56FE",
    tables: "\u8868",
    citations: "\u5F15\u7528",
    math: "\u6570\u5B66"
  }
};
var ENGLISH_MESSAGES = ENGLISH;
var CHINESE_MESSAGES = CHINESE;
function panelMessages(locale) {
  return resolveUiLocale(locale) === "zh-CN" ? CHINESE_MESSAGES : ENGLISH_MESSAGES;
}

// plugin/src/panel-managed.ts
var MANAGED_DISCOVER_TIMEOUT_MS = 6e4;
var MANAGED_CONNECT_TIMEOUT_MS = 12e4;
var MANAGED_CODE_LIST = [
  "managed_unavailable",
  "managed_no_match",
  "managed_target_changed",
  "managed_invalid_alias",
  "managed_node_required",
  "managed_node_incompatible",
  "managed_node_runtime_invalid",
  "managed_start_failed",
  "managed_tunnel_failed",
  "managed_timeout",
  "cancelled"
];
var MANAGED_CODE_SET = new Set(MANAGED_CODE_LIST);
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}
function asManagedConnectionCode(value) {
  return typeof value === "string" && MANAGED_CODE_SET.has(value) ? value : null;
}
function parseManagedDiscoveryResult(value) {
  if (!isRecord(value)) return null;
  if (value.kind === "choose") {
    if (!Array.isArray(value.choices)) return null;
    const choices = [];
    for (const entry of value.choices) {
      if (!isRecord(entry)) return null;
      if (!isNonEmptyString(entry.choiceToken) || !isNonEmptyString(entry.label)) return null;
      choices.push({ choiceToken: entry.choiceToken, label: entry.label });
    }
    if (choices.length === 0) return null;
    const selected = value.selectedChoiceToken;
    if (typeof selected === "string" && choices.some((choice) => choice.choiceToken === selected)) {
      return { kind: "choose", choices, selectedChoiceToken: selected };
    }
    return { kind: "choose", choices };
  }
  if (value.kind === "confirm") {
    if (!isNonEmptyString(value.candidateToken)) return null;
    if (!isNonEmptyString(value.environment)) return null;
    return { kind: "confirm", candidateToken: value.candidateToken, environment: value.environment };
  }
  if (value.kind === "error") {
    const code = asManagedConnectionCode(value.code);
    return code ? { kind: "error", code } : null;
  }
  return null;
}
function managedCodeFromRequestError(error, fallback) {
  let code = null;
  if (isRecord(error)) code = error.code;
  if (typeof code !== "string") return fallback;
  if (code === "timeout") return "managed_timeout";
  if (code === "cancelled" || code === "aborted") return "cancelled";
  if (code === "target_changed") return "managed_target_changed";
  if (code === "invalid_alias") return "managed_invalid_alias";
  if (code === "unavailable") return "managed_unavailable";
  return asManagedConnectionCode(code) ?? fallback;
}

// plugin/src/sidebar-model.ts
var ROOT_DIRECTORY = ".";
function isSelectionChangeError(error) {
  const code = error && typeof error === "object" ? error.code : null;
  return code === "stale_selection" || code === "stale_generation" || code === "no_project";
}
function basename(file) {
  const index = file.lastIndexOf("/");
  return index === -1 ? file : file.slice(index + 1);
}
function mainOptions(state) {
  const paths = new Set(state.mainFiles.map((candidate) => candidate.file));
  if (state.mainFile) paths.add(state.mainFile);
  const counts = /* @__PURE__ */ new Map();
  for (const file of paths) counts.set(basename(file), (counts.get(basename(file)) ?? 0) + 1);
  return Array.from(paths, (file) => ({
    value: file,
    label: (counts.get(basename(file)) ?? 0) > 1 ? file : basename(file)
  }));
}
var BROWSE_MAIN = "browse";
var RESTORE_MAIN = "automatic";
function mainMenu(state, messages) {
  const options = mainOptions(state);
  options.push({ value: BROWSE_MAIN, label: messages.mainBrowse });
  if (state.config.main) options.push({ value: RESTORE_MAIN, label: messages.mainRestore });
  return options;
}
function mainFileTree(files) {
  const items = [];
  const folders = /* @__PURE__ */ new Map();
  for (const file of new Set(files)) {
    const parts = file.split("/");
    const name = parts.pop();
    const labels = parts.length > 3 ? [...parts.slice(0, 2), parts.slice(2).join("/")] : parts;
    let parent = items;
    let key = "";
    for (const label of labels) {
      key += label + "/";
      let children = folders.get(key);
      if (!children) {
        children = [];
        folders.set(key, children);
        parent.push({ key, label, icon: "folder", children });
      }
      parent = children;
    }
    parent.push({ key: file, label: name, icon: "file-text" });
  }
  return items;
}
function compareDirectory(a, b) {
  if (a === b) return 0;
  if (a === ROOT_DIRECTORY) return -1;
  if (b === ROOT_DIRECTORY) return 1;
  return a.localeCompare(b);
}
function directoryLabel(directory, messages) {
  if (directory === ROOT_DIRECTORY) return messages.workspaceRoot;
  return directory === messages.workspaceRoot ? `./${directory}` : directory;
}
function projectDirectories(selection) {
  const all = new Set(selection.projects);
  if (selection.directory !== null) all.add(selection.directory);
  return [...all].sort(compareDirectory);
}
function acceptsEditorLocation(event, workspaceId2, selectedGeneration2) {
  return workspaceId2 !== null && selectedGeneration2 !== null && event.workspaceId === workspaceId2 && event.generation === selectedGeneration2;
}
function projectView(selection, messages) {
  const directories = projectDirectories(selection);
  if (directories.length === 0) return { kind: "empty" };
  const { directory } = selection;
  if (directories.length === 1 && directory !== null) return { kind: "hidden" };
  return {
    kind: "select",
    options: directories.map((value) => ({ value, label: directoryLabel(value, messages) })),
    value: directory ?? ""
  };
}
function outlineTree(items) {
  const roots = [];
  const stack = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    while (stack.length > 0 && stack[stack.length - 1].level >= item.level) stack.pop();
    const node = { key: String(index), label: item.title };
    const parent = stack[stack.length - 1];
    if (parent) {
      if (!parent.node.children) parent.node.children = [];
      parent.node.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push({ level: item.level, node });
  }
  return roots;
}
function currentSection(items, file, line) {
  let bestIndex = -1;
  let bestLine = -Infinity;
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (item.file !== file) continue;
    if (item.line > line) continue;
    if (bestIndex === -1 || item.line >= bestLine) {
      bestIndex = index;
      bestLine = item.line;
    }
  }
  return bestIndex === -1 ? void 0 : String(bestIndex);
}

// plugin/src/word-panel.tsx
import {
  atom,
  Callout,
  Checkbox,
  Collapsible,
  env,
  Grid,
  IconButton,
  List,
  ListItem,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Text
} from "orca";
import { jsx, jsxs } from "orca/jsx-runtime";
var CATEGORIES = [
  "body",
  "abstract",
  "title",
  "headings",
  "captions",
  "tables",
  "footnotes",
  "appendix",
  "citations",
  "references",
  "math"
];
var UNIT_CATEGORIES = /* @__PURE__ */ new Set(["citations", "math"]);
function defaultPrefs() {
  return {
    scope: "project",
    categories: Object.fromEntries(
      CATEGORIES.map((category) => [category, category === "body" || category === "abstract"])
    ),
    showBreakdown: true,
    showSections: true
  };
}
function normalizePrefs(raw) {
  const base = defaultPrefs();
  if (!raw || typeof raw !== "object") return base;
  const value = raw;
  base.scope = value.scope === "project" || value.scope === "file" || value.scope === "selection" ? value.scope : base.scope;
  if (value.categories && typeof value.categories === "object") {
    for (const category of CATEGORIES) {
      const flag = value.categories[category];
      if (typeof flag === "boolean") base.categories[category] = flag;
    }
  }
  if (typeof value.showBreakdown === "boolean") base.showBreakdown = value.showBreakdown;
  if (typeof value.showSections === "boolean") base.showSections = value.showSections;
  return base;
}
function emptyTally() {
  return { en: 0, zh: 0, units: [] };
}
function tallyStats(stats, prefs, locale) {
  const tally = emptyTally();
  if (!stats) return tally;
  const { categoryLabels, unitLabels } = panelMessages(locale);
  for (const category of CATEGORIES) {
    if (!prefs.categories[category]) continue;
    const record = stats.words[category];
    if (!record) continue;
    if (UNIT_CATEGORIES.has(category)) continue;
    tally.en += record.en;
    tally.zh += record.zh;
  }
  const units = [];
  units.push({ label: unitLabels.inlineMath, count: stats.inlineMath });
  units.push({ label: unitLabels.displayMath, count: stats.displayMath });
  units.push({ label: unitLabels.figures, count: stats.figures });
  units.push({ label: unitLabels.tables, count: stats.tables });
  if (prefs.categories.citations) {
    units.push({ label: categoryLabels.citations, count: stats.words.citations?.en ?? 0 });
  }
  if (prefs.categories.math) {
    units.push({ label: categoryLabels.math, count: stats.words.math?.en ?? 0 });
  }
  tally.units = units;
  return tally;
}
function summaryText(tally, locale) {
  return panelMessages(locale).summary(tally.en, tally.zh);
}
function categoryValue(category, stats, locale) {
  const record = stats.words[category];
  if (!record) return "0";
  const messages = panelMessages(locale);
  if (category === "citations" || category === "math") return messages.unitValue(record.en);
  return messages.proseValue(record.en, record.zh);
}
function unitText(unit) {
  return `${unit.label} ${unit.count}`;
}
var workspaceAtom = atom(null);
var generationAtom = atom(null);
var wordOpenAtom = atom("texpane.wordCount.open", false, { persist: "workspace", version: 1 });
var settingsOpenAtom = atom("texpane.wordCount.settings", false);
var reportAtom = atom(null);
var notesOpenAtom = atom(false);
var breakdownOpenAtom = atom(false);
var sectionsOpenAtom = atom(false);
var wordInputs = null;
var busyAtom = atom(false);
var errorAtom = atom(null);
var prefsAtom = atom("texpane.wordCount.prefs", defaultPrefs(), {
  persist: "workspace",
  version: 1
});
function clearReport() {
  set(reportAtom, null);
  set(notesOpenAtom, false);
}
function setWordScope(id, state) {
  const nextGeneration = state.selection.directory === null ? null : state.selection.generation;
  const previous = wordInputs;
  const pdf = state.pdf;
  const bibliography = pdf && !pdf.stale && !state.compile.running && pdf.mainFile === state.mainFile && pdf.engine === state.config.engine ? `${pdf.mainFile}:${pdf.engine}:${pdf.rev}:${pdf.builtAt}` : null;
  wordInputs = { revision: state.wordSourceRevision, main: state.mainFile, bibliography };
  if (read(workspaceAtom) === id && read(generationAtom) === nextGeneration) {
    const scope = currentPrefs().scope;
    if (nextGeneration === null || scope === "selection") return;
    const projectChanged = scope === "project" && (previous?.main !== state.mainFile || read(reportAtom)?.report.usesBibliography && previous?.bibliography !== bibliography);
    if (projectChanged || state.wordSourceRevision === void 0 || previous?.revision !== state.wordSourceRevision) {
      stale = true;
      scheduleLoad();
    }
    return;
  }
  cancelPending();
  ++requestSeq;
  set(breakdownOpenAtom, false);
  set(sectionsOpenAtom, false);
  set(workspaceAtom, id);
  set(generationAtom, nextGeneration);
  clearReport();
  set(errorAtom, null);
  set(busyAtom, false);
  lastFile = null;
  stale = false;
  if (nextGeneration === null || !read(wordOpenAtom)) return;
  if (panelVisible()) scheduleLoad();
  else stale = true;
}
function notifyWordCountVisible() {
  if (!visibleReader || !panelVisible()) return;
  if (!read(wordOpenAtom) || !stale) return;
  if (!read(workspaceAtom) || read(generationAtom) === null) return;
  cancelPending();
  void loadReport(currentPrefs().scope, false);
}
function resetWordCount() {
  cancelPending();
  ++requestSeq;
  wordInputs = null;
  set(breakdownOpenAtom, false);
  set(sectionsOpenAtom, false);
  set(workspaceAtom, null);
  set(generationAtom, null);
  clearReport();
  set(errorAtom, null);
  set(busyAtom, false);
  set(settingsOpenAtom, false);
  lastFile = null;
  stale = false;
}
var requestSeq = 0;
var wordTimer = null;
var stale = false;
var lastFile = null;
var visibleReader = null;
function panelVisible() {
  if (!visibleReader) return true;
  try {
    return visibleReader();
  } catch {
    return true;
  }
}
function cancelPending() {
  if (wordTimer) {
    clearTimeout(wordTimer);
    wordTimer = null;
  }
}
function currentPrefs() {
  return normalizePrefs(read(prefsAtom));
}
async function loadReport(scope, refresh = false) {
  const ws = read(workspaceAtom);
  const selectionGeneration = read(generationAtom);
  if (!ws || selectionGeneration === null) return;
  const seq = ++requestSeq;
  const inputs = wordInputs;
  stale = false;
  set(busyAtom, true);
  set(errorAtom, null);
  try {
    const input = {
      workspaceId: ws,
      scope,
      generation: selectionGeneration,
      ...refresh ? { refresh: true } : {}
    };
    const report = await plugin.request("texpane.wordCount", input);
    if (seq !== requestSeq) return;
    if (read(workspaceAtom) !== ws || read(generationAtom) !== selectionGeneration) return;
    if (currentPrefs().scope !== scope) return;
    set(reportAtom, { workspaceId: ws, scope, report });
    if (!report.notices.length) set(notesOpenAtom, false);
    set(busyAtom, false);
    if (report.usesBibliography && inputs?.bibliography !== wordInputs?.bibliography) scheduleLoad();
  } catch (err) {
    if (seq !== requestSeq) return;
    if (read(workspaceAtom) !== ws || read(generationAtom) !== selectionGeneration) return;
    if (currentPrefs().scope !== scope) return;
    set(busyAtom, false);
    clearReport();
    stale = true;
    if (!isSelectionChangeError(err)) set(errorAtom, describeError(err));
  }
}
function scheduleLoad() {
  if (!read(wordOpenAtom) || !panelVisible()) {
    stale = true;
    return;
  }
  if (wordTimer) clearTimeout(wordTimer);
  wordTimer = setTimeout(() => {
    wordTimer = null;
    if (!read(wordOpenAtom) || !panelVisible()) {
      stale = true;
      return;
    }
    void loadReport(currentPrefs().scope, false);
  }, 360);
}
function describeError(err) {
  if (err && typeof err === "object") {
    const e = err;
    if (e.message) return { message: e.message, code: e.code };
    if (e.code) return { message: e.code, code: e.code };
  }
  return { message: String(err) };
}
function selectionNotice(error, scope, messages) {
  if (scope !== "selection") return null;
  if (error.code === "no_selection") return messages.noSelection;
  if (error.code === "selection_too_large") return messages.selectionTooLarge;
  return null;
}
function openChanged(open) {
  set(wordOpenAtom, open);
  if (!open) {
    set(notesOpenAtom, false);
    cancelPending();
    return;
  }
  const ws = read(workspaceAtom);
  if (!ws || read(generationAtom) === null) return;
  const prefs = currentPrefs();
  const cached = read(reportAtom);
  const valid = cached && cached.workspaceId === ws && cached.scope === prefs.scope;
  if (!valid || stale) {
    stale = false;
    if (panelVisible()) void loadReport(prefs.scope, false);
    else stale = true;
  }
}
function changePrefs(next) {
  const previous = currentPrefs();
  set(prefsAtom, next);
  if (previous.scope !== next.scope) {
    cancelPending();
    ++requestSeq;
    clearReport();
    set(errorAtom, null);
    set(busyAtom, false);
    stale = false;
    if (read(wordOpenAtom) && panelVisible()) void loadReport(next.scope, false);
    else if (read(wordOpenAtom)) stale = true;
  }
}
function setupWordCount(ctx) {
  visibleReader = () => read(ctx.visible);
  ctx.subscriptions.push(
    plugin.on("texpane.editorLocation", (event) => {
      if (!acceptsEditorLocation(event, read(workspaceAtom), read(generationAtom))) return;
      const scope = currentPrefs().scope;
      if (scope === "project") return;
      if (scope === "file") {
        if (event.file === lastFile) return;
        lastFile = event.file;
        stale = true;
        if (read(wordOpenAtom) && panelVisible()) scheduleLoad();
        return;
      }
      if (event.selectionChanged === false) return;
      stale = true;
      if (read(wordOpenAtom) && panelVisible()) scheduleLoad();
    })
  );
  ctx.subscriptions.push({
    dispose() {
      visibleReader = null;
      cancelPending();
      ++requestSeq;
    }
  });
}
function revealSection(workspaceId2, selectionGeneration, file, line) {
  const seq = requestSeq;
  void (async () => {
    try {
      const result = await plugin.request("texpane.reveal", {
        workspaceId: workspaceId2,
        generation: selectionGeneration,
        file,
        line: line || 1,
        column: null
      });
      if (result?.error) throw new Error(result.error);
    } catch (err) {
      if (seq === requestSeq && read(workspaceAtom) === workspaceId2 && !isSelectionChangeError(err)) {
        set(errorAtom, describeError(err));
      }
    }
  })();
}
function scopeOptions(messages) {
  return [
    { value: "project", label: messages.scopeProject },
    { value: "file", label: messages.scopeFile },
    { value: "selection", label: messages.scopeSelection }
  ];
}
function WordCountSection() {
  const m = panelMessages(env.locale);
  const scopeOptionsList = scopeOptions(m);
  const workspaceId2 = read(workspaceAtom);
  const selectionGeneration = read(generationAtom);
  const open = read(wordOpenAtom);
  const prefs = normalizePrefs(read(prefsAtom));
  const cached = read(reportAtom);
  const busy = read(busyAtom);
  const error = read(errorAtom);
  const settingsOpen = read(settingsOpenAtom);
  const current = cached && workspaceId2 && cached.workspaceId === workspaceId2 && cached.scope === prefs.scope ? cached : null;
  const report = current?.report ?? null;
  const hasNotes = !!report?.notices.length;
  const notesOpen = hasNotes && read(notesOpenAtom);
  const breakdownOpen = read(breakdownOpenAtom);
  const sectionsOpen = read(sectionsOpenAtom);
  const notesLabel = notesOpen ? m.hideCountNotes : m.showCountNotes;
  const tally = tallyStats(report?.stats, prefs, env.locale);
  const title = current && !open ? m.wordCountWithSummary(summaryText(tally, env.locale)) : m.wordCount;
  const notice = error ? selectionNotice(error, prefs.scope, m) : null;
  const updatePrefs = (patch) => {
    changePrefs({ ...prefs, ...patch });
  };
  const toggleCategory = (category, checked) => {
    changePrefs({ ...prefs, categories: { ...prefs.categories, [category]: checked } });
  };
  return /* @__PURE__ */ jsx(Collapsible, { title, open, onChange: (value) => openChanged(value), children: open && /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
    /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", justify: prefs.scope === "project" ? "end" : "between", children: [
      prefs.scope !== "project" && /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: scopeOptionsList.find((item) => item.value === prefs.scope)?.label }),
      /* @__PURE__ */ jsxs(Row, { gap: "xs", align: "center", children: [
        busy && report && /* @__PURE__ */ jsx(Spinner, { label: m.counting, labelHidden: true }),
        hasNotes && /* @__PURE__ */ jsx(
          IconButton,
          {
            icon: "info",
            label: notesLabel,
            tooltip: notesLabel,
            size: "sm",
            variant: "ghost",
            onPress: () => set(notesOpenAtom, !notesOpen)
          }
        ),
        /* @__PURE__ */ jsx(
          IconButton,
          {
            label: m.refresh,
            tooltip: m.refreshCount,
            size: "sm",
            variant: "ghost",
            icon: "refresh",
            disabled: busy,
            onPress: () => {
              cancelPending();
              if (panelVisible()) void loadReport(prefs.scope, true);
            }
          }
        ),
        /* @__PURE__ */ jsx(
          IconButton,
          {
            size: "sm",
            variant: "ghost",
            icon: "settings",
            label: settingsOpen ? m.hideCountSettings : m.countSettings,
            tooltip: settingsOpen ? m.hideCountSettings : m.countSettings,
            onPress: () => set(settingsOpenAtom, !settingsOpen)
          }
        )
      ] })
    ] }),
    notesOpen && report && /* @__PURE__ */ jsx(Stack, { gap: "xs", children: report.notices.map((note, idx) => /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: m.countNotice(note) }, idx)) }),
    settingsOpen && /* @__PURE__ */ jsxs(Stack, { gap: "md", children: [
      /* @__PURE__ */ jsx(
        Select,
        {
          label: m.countScope,
          value: prefs.scope,
          options: scopeOptionsList,
          onChange: (value) => updatePrefs({ scope: value })
        }
      ),
      /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
        /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: m.includedCategories }),
        /* @__PURE__ */ jsx(Grid, { columns: 2, gap: "sm", children: CATEGORIES.map((category) => /* @__PURE__ */ jsx(
          Checkbox,
          {
            label: m.categoryLabels[category],
            checked: prefs.categories[category],
            onChange: (checked) => toggleCategory(category, checked)
          },
          category
        )) })
      ] }),
      /* @__PURE__ */ jsxs(Stack, { gap: "sm", children: [
        /* @__PURE__ */ jsx(
          Checkbox,
          {
            label: m.categoryBreakdown,
            checked: prefs.showBreakdown,
            onChange: (checked) => updatePrefs({ showBreakdown: checked })
          }
        ),
        /* @__PURE__ */ jsx(
          Checkbox,
          {
            label: m.sectionCounts,
            checked: prefs.showSections,
            onChange: (checked) => updatePrefs({ showSections: checked })
          }
        )
      ] })
    ] }),
    error && (notice !== null ? /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: notice }) : /* @__PURE__ */ jsx(Callout, { tone: "danger", title: m.countingFailed, children: error.message })),
    !report && busy && /* @__PURE__ */ jsx(Spinner, { label: m.counting }),
    report && /* @__PURE__ */ jsxs(Stack, { gap: "md", children: [
      /* @__PURE__ */ jsx(Stack, { gap: "sm", children: /* @__PURE__ */ jsxs(Grid, { columns: 2, gap: "sm", children: [
        /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
          /* @__PURE__ */ jsx(Text, { weight: "semibold", children: String(tally.en) }),
          /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: m.englishWords })
        ] }),
        /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
          /* @__PURE__ */ jsx(Text, { weight: "semibold", children: String(tally.zh) }),
          /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: m.chineseCharacters })
        ] })
      ] }) }),
      prefs.showBreakdown && /* @__PURE__ */ jsx(
        Collapsible,
        {
          title: m.categoryBreakdown,
          open: breakdownOpen,
          onChange: (value) => set(breakdownOpenAtom, value),
          children: breakdownOpen && /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
            /* @__PURE__ */ jsx(Grid, { columns: 2, gap: "xs", children: tally.units.map((unit) => /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: unitText(unit) }, unit.label)) }),
            CATEGORIES.filter(
              (category) => prefs.categories[category] && !UNIT_CATEGORIES.has(category)
            ).map((category) => /* @__PURE__ */ jsxs(Row, { justify: "between", gap: "sm", children: [
              /* @__PURE__ */ jsx(Text, { size: "sm", children: m.categoryLabels[category] }),
              /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: categoryValue(category, report.stats, env.locale) })
            ] }, category))
          ] })
        }
      ),
      prefs.showSections && report.sections.length > 0 && /* @__PURE__ */ jsx(
        Collapsible,
        {
          title: m.sectionCounts,
          open: sectionsOpen,
          onChange: (value) => set(sectionsOpenAtom, value),
          children: sectionsOpen && /* @__PURE__ */ jsx(List, { children: report.sections.map((section, idx) => {
            const part = tallyStats(section.stats, prefs, env.locale);
            return /* @__PURE__ */ jsx(
              ListItem,
              {
                title: section.title || m.untitled,
                description: summaryText(part, env.locale),
                onPress: () => {
                  if (workspaceId2 && selectionGeneration !== null) {
                    revealSection(workspaceId2, selectionGeneration, section.file, section.line);
                  }
                }
              },
              `${section.file}:${section.line}:${idx}`
            );
          }) })
        }
      )
    ] })
  ] }) });
}

// plugin/src/panel.tsx
import { jsx as jsx2, jsxs as jsxs2 } from "orca/jsx-runtime";
var cursorLocation = null;
var selectedSectionAtom = atom2("");
var cachedOutline = null;
var outlineOpenAtom = atom2("texpane.outline.open", true, { persist: "workspace", version: 1 });
var slowLoadAtom = atom2(false);
var progressTimer;
var outlineExpandedAtom = atom2("texpane.outline.expanded", null, {
  persist: "workspace",
  version: 1
});
var diagnosticsAtom = atom2("texpane.diagnostics.open", null, {
  persist: "workspace",
  version: 1
});
var layoutAtom = atom2("texpane.panel.layout", null, { persist: "workspace", version: 1 });
function viewPreferences() {
  return {
    layout: read2(layoutAtom),
    outline: read2(outlineOpenAtom),
    expanded: read2(outlineExpandedAtom),
    diagnostics: read2(diagnosticsAtom),
    words: read2(wordOpenAtom)
  };
}
var views = /* @__PURE__ */ new Map();
function switchView(previous, next) {
  if (previous) {
    views.delete(previous);
    views.set(previous, viewPreferences());
    if (views.size > 16) views.delete(views.keys().next().value);
  }
  const view = next ? views.get(next) : void 0;
  set2(layoutAtom, view?.layout ?? null);
  set2(outlineOpenAtom, view?.outline ?? true);
  set2(outlineExpandedAtom, view?.expanded ?? null);
  set2(diagnosticsAtom, view?.diagnostics ?? null);
  set2(wordOpenAtom, view?.words ?? false);
}
var stateAtom = atom2(null);
var errorAtom2 = atom2(null);
var busyAtom2 = atom2(null);
var remoteStatusAtom = atom2(null);
var remoteTargetTokenAtom = atom2(null);
var remoteErrorAtom = atom2(null);
var nodeHelpAtom = atom2(null);
var remoteBusyAtom = atom2(false);
var managedBusyAtom = atom2(null);
var managedChoicesAtom = atom2(null);
var managedChoiceAtom = atom2("");
var managedCandidateAtom = atom2(null);
var refreshTimer = null;
var retryTimer = null;
var focusTimer = null;
var focusCheck = 0;
var READ_BACKOFF_MS = [250, 750];
var CONNECTION_ERROR_CODES = /* @__PURE__ */ new Set([
  "remote_not_connected",
  "target_changed",
  "cancelled",
  "workspace_unlisted",
  "workspace_unavailable",
  "unauthorized",
  "forbidden",
  "bad_token",
  "project_mismatch",
  "version_mismatch",
  "protocol_unsupported",
  "not_texpane",
  "unreachable",
  "timeout",
  "invalid_response",
  "response_too_large",
  "unexpected_redirect",
  "too_many_connections",
  "managed_unavailable",
  "managed_no_match",
  "managed_target_changed",
  "managed_invalid_alias",
  "managed_node_required",
  "managed_node_incompatible",
  "managed_node_runtime_invalid",
  "managed_start_failed",
  "managed_tunnel_failed",
  "managed_timeout"
]);
function describeError2(err) {
  if (err && typeof err === "object") {
    const e = err;
    if (e.message) return e.message;
    if (e.code) return e.code;
  }
  return String(err);
}
function remoteErrorCode(err) {
  if (err && typeof err === "object") {
    const code = err.code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return null;
}
function isConnectionError(err) {
  const code = remoteErrorCode(err);
  return code !== null && CONNECTION_ERROR_CODES.has(code);
}
function isBriefUnavailable(err) {
  return BRIEF_UNAVAILABLE_CODES.has(remoteErrorCode(err) ?? "");
}
var BRIEF_UNAVAILABLE_CODES = /* @__PURE__ */ new Set([
  "unavailable",
  "workspace_unavailable",
  "workspace_unlisted",
  "timeout",
  "busy"
]);
function isBriefUnavailableStatus(status) {
  return status.target === "none" && typeof status.code === "string" && BRIEF_UNAVAILABLE_CODES.has(status.code);
}
var workspaceId = null;
var contextWorkspaceId = null;
var generation = 0;
var scopeEpoch = 0;
var scopeKey = null;
var actionId = 0;
var refreshId = 0;
var remoteGeneration = 0;
var remoteRequestId = 0;
var managedRequestId = 0;
var managedAbort = null;
var managedToken = null;
var autoDiscoverToken = null;
var setupRequestsDone = false;
var setupEpoch = 0;
var recheckedContextId = null;
var panelStale = false;
var visibleAtom = null;
var observedVisible = true;
var visibilityCheckQueued = false;
function resetProjectScope() {
  ++scopeEpoch;
  closeMainPicker();
  cachedOutline = null;
  setCursorLocation(null);
  set2(diagnosticsAtom, null);
  set2(outlineOpenAtom, true);
  set2(outlineExpandedAtom, null);
  set2(errorAtom2, null);
  set2(busyAtom2, null);
}
function applyState(next, id) {
  const key = `${id}\0${next.selection.directory ?? ""}\0${next.selection.generation}`;
  const changed = scopeKey !== null && scopeKey !== key;
  if (changed) resetProjectScope();
  const previous = read2(stateAtom);
  if (!changed && previous && JSON.stringify(previous) === JSON.stringify(next)) return false;
  const view = projectView(next.selection, panelMessages(env2.locale));
  const layout = view.kind === "empty" ? "empty" : next.selection.directory === null ? "choose" : view.kind === "select" ? "picker" : "single";
  if (layout !== read2(layoutAtom)) set2(layoutAtom, layout);
  scopeKey = key;
  if (!cachedOutline || !sameOutline(cachedOutline.items, next.outline)) {
    cachedOutline = buildOutline(next.outline);
    setCursorLocation(cursorLocation);
  }
  clearTimeout(progressTimer);
  set2(stateAtom, next);
  setWordScope(id, next);
  return changed;
}
function clearPanelState() {
  cancelReadRetry();
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  closeMainPicker();
  ++refreshId;
  workspaceId = null;
  scopeKey = null;
  ++scopeEpoch;
  cachedOutline = null;
  setCursorLocation(null);
  set2(stateAtom, null);
  set2(busyAtom2, null);
  set2(errorAtom2, null);
  resetWordCount();
}
function invalidatePanelForConnectionChange() {
  ++generation;
  clearPanelState();
}
function cancelReadRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}
function retryRead(attempt, staleFocus = false) {
  const delay = staleFocus && attempt === 0 ? 0 : READ_BACKOFF_MS[attempt];
  if (delay === void 0) return false;
  cancelReadRetry();
  const id = refreshId;
  const epoch = scopeEpoch;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (id !== refreshId || epoch !== scopeEpoch) return;
    if (!isPanelVisible()) {
      panelStale = true;
      return;
    }
    void refreshPanel(attempt + 1);
  }, delay);
  return true;
}
async function refreshPanel(attempt = 0) {
  cancelReadRetry();
  const start = false ? Date.now() : 0;
  const scope = scopeEpoch;
  const version = remoteGeneration;
  const pending = refreshRemoteStatus(true);
  const request = remoteRequestId;
  const status = await pending;
  if (false)
    console.log(`[texpane.focus] panel start=${start} attempt=${attempt} reply=${Date.now() - start}ms`);
  if (version !== remoteGeneration || scope !== scopeEpoch || request !== remoteRequestId) return;
  if (status?.target === "remote" && status.phase !== "connected") {
    if (workspaceId) invalidatePanelForConnectionChange();
    return;
  }
  if (status && isBriefUnavailableStatus(status)) {
    const stale2 = !!status.focusedWorkspaceId && status.focusedWorkspaceId !== contextWorkspaceId;
    if (retryRead(attempt, stale2)) return;
  }
  if (status && (status.localState || status.remoteState)) {
    const { localState, remoteState, focusedWorkspaceId: _focus, ...connection } = status;
    applyRemoteStatus(connection);
    await refreshState(attempt, connection.target === "local" ? localState : remoteState);
  } else {
    await refreshState(attempt);
  }
  if (false) {
    console.log(`[texpane.focus] panel start=${start} ready=${Date.now() - start}ms`);
  }
}
async function refreshState(attempt = 0, snapshot) {
  cancelReadRetry();
  const id = ++refreshId;
  const epoch = scopeEpoch;
  try {
    const pinned = workspaceId ?? contextWorkspaceId;
    const next = snapshot ?? await plugin2.request("texpane.getState", pinned ? { workspaceId: pinned } : {});
    if (id !== refreshId || epoch !== scopeEpoch) return;
    if (contextWorkspaceId !== null && next.workspaceId !== contextWorkspaceId) {
      if (!retryRead(attempt, true)) set2(errorAtom2, panelMessages(env2.locale).workspaceUnavailable);
      return;
    }
    const switched = workspaceId !== next.workspaceId;
    workspaceId = next.workspaceId;
    contextWorkspaceId = next.workspaceId;
    const { workspaceId: resolvedId, editorLocation, ...state } = next;
    const changed = applyState(state, resolvedId);
    if (switched || changed) setCursorLocation(editorLocation ?? null);
    set2(errorAtom2, null);
  } catch (err) {
    if (id !== refreshId || epoch !== scopeEpoch) return;
    const status = read2(remoteStatusAtom);
    const code = remoteErrorCode(err);
    const retryable = isBriefUnavailable(err) || status?.phase === "connected" && (code === "action_failed" || code === "no_workspace" || code === "remote_not_connected");
    if (retryable && retryRead(attempt)) return;
    invalidatePanelForConnectionChange();
    const m = panelMessages(env2.locale);
    set2(
      errorAtom2,
      code === "no_workspace" ? m.openWorkspaceFirst : isBriefUnavailable(err) || status?.target === "remote" ? m.workspaceUnavailable : describeError2(err)
    );
    if (status?.target === "remote" && !retryable) void refreshRemoteStatus();
  }
}
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (isPanelVisible()) void refreshState();
    else panelStale = true;
  }, 140);
}
async function recoverStaleAction(err, version) {
  if (remoteErrorCode(err) !== "action_failed") return false;
  const beforeWorkspace = workspaceId;
  const selection = read2(stateAtom)?.selection;
  if (!beforeWorkspace || !selection || selection.directory === null) return false;
  const before = `${beforeWorkspace}\0${selection.directory}\0${selection.generation}`;
  await refreshState();
  if (version !== generation) return true;
  const next = read2(stateAtom)?.selection;
  const after = next && workspaceId !== null ? `${workspaceId}\0${next.directory ?? ""}\0${next.generation}` : "";
  return workspaceId !== beforeWorkspace || after !== before;
}
async function handleActionFailure(err, version) {
  if (version !== generation) return;
  if (isSelectionChangeError(err)) {
    await refreshState();
    return;
  }
  const connection = isConnectionError(err);
  const remoteBefore = read2(remoteStatusAtom);
  if (!connection && remoteBefore?.target !== "remote") {
    if (await recoverStaleAction(err, version)) return;
    set2(errorAtom2, describeError2(err));
    return;
  }
  const status = await refreshRemoteStatus();
  if (version !== generation) return;
  if (connection || !status || status.target !== "remote" || status.phase !== "connected") {
    ++generation;
    clearPanelState();
    set2(errorAtom2, describeError2(err));
    return;
  }
  set2(errorAtom2, describeError2(err));
}
async function perform(label, request) {
  const id = workspaceId;
  if (!id) return;
  const action = ++actionId;
  const version = generation;
  const epoch = scopeEpoch;
  const current = () => action === actionId && version === generation && epoch === scopeEpoch && workspaceId === id;
  ++refreshId;
  set2(busyAtom2, label);
  set2(errorAtom2, null);
  try {
    const next = await request(id);
    if (current()) applyState(next, id);
  } catch (err) {
    if (current()) await handleActionFailure(err, version);
  } finally {
    if (action === actionId && version === generation) set2(busyAtom2, null);
  }
}
function selectedGeneration() {
  const selection = read2(stateAtom)?.selection;
  return selection && selection.directory !== null ? selection.generation : null;
}
function projectAction(label, name, input = {}) {
  const expected = selectedGeneration();
  if (expected === null) return Promise.resolve();
  return perform(label, (id) => plugin2.request(name, { ...input, workspaceId: id, generation: expected }));
}
function updateConfig(patch) {
  return projectAction("config", "texpane.updateConfig", patch);
}
function compile() {
  return projectAction("compile", "texpane.compile");
}
function stop() {
  return projectAction("stop", "texpane.stop");
}
function chooseProject(directory, main) {
  const selection = read2(stateAtom)?.selection;
  if (!selection) return Promise.resolve();
  if (selection.directory === directory) return main ? updateConfig({ main }) : Promise.resolve();
  const expected = selection.generation;
  return perform(
    "project",
    (id) => plugin2.request("texpane.selectProject", {
      workspaceId: id,
      directory,
      generation: expected,
      ...main ? { main } : {}
    })
  );
}
function rescanProjects() {
  return perform("scan", (id) => plugin2.request("texpane.refresh", { workspaceId: id }));
}
function clearManagedInputs() {
  set2(managedChoicesAtom, null);
  set2(managedChoiceAtom, "");
  set2(managedCandidateAtom, null);
}
function resetManagedFlow() {
  set2(nodeHelpAtom, null);
  ++managedRequestId;
  managedAbort?.abort();
  managedAbort = null;
  managedToken = null;
  set2(managedBusyAtom, null);
  clearManagedInputs();
}
function resetRemoteConnection() {
  ++remoteGeneration;
  ++remoteRequestId;
  resetManagedFlow();
  autoDiscoverToken = null;
  set2(remoteErrorAtom, null);
  set2(remoteBusyAtom, false);
  set2(remoteStatusAtom, null);
  set2(remoteTargetTokenAtom, null);
}
function maybeAutoDiscover(status) {
  if (status.target !== "remote") return;
  const token = status.targetToken;
  if (!token) return;
  if (!status.canConnect || status.phase !== "idle" && status.phase !== "disconnected") return;
  if (status.code) return;
  if (autoDiscoverToken === token) return;
  if (read2(managedBusyAtom) || read2(remoteBusyAtom)) return;
  if (read2(managedCandidateAtom) || read2(managedChoicesAtom)) return;
  if (read2(remoteErrorAtom) !== null) return;
  autoDiscoverToken = token;
  void discoverManaged();
}
function applyRemoteStatus(next) {
  const previousToken = read2(remoteTargetTokenAtom);
  const nextToken = next.target === "remote" ? next.targetToken ?? null : null;
  const code = typeof next.code === "string" ? next.code : void 0;
  const lostCode = code === "target_changed" || code === "managed_target_changed";
  const targetLost = next.target !== "remote" || lostCode;
  const tokenChanged = next.target === "remote" && previousToken !== null && nextToken !== previousToken;
  const connected = next.target === "remote" && next.phase === "connected";
  if (targetLost || tokenChanged || connected) {
    resetManagedFlow();
    autoDiscoverToken = null;
    set2(remoteErrorAtom, null);
  }
  if (JSON.stringify(read2(remoteStatusAtom)) !== JSON.stringify(next)) set2(remoteStatusAtom, next);
  set2(remoteTargetTokenAtom, nextToken);
  maybeAutoDiscover(next);
}
async function refreshRemoteStatus(includeLocalState = false) {
  const id = ++remoteRequestId;
  const version = remoteGeneration;
  try {
    const response = await plugin2.request(
      "texpane.remoteStatus",
      includeLocalState ? { includeLocalState: true } : {}
    );
    const { localState, remoteState, focusedWorkspaceId, ...next } = response;
    if (id !== remoteRequestId || version !== remoteGeneration) return null;
    const resolved = focusedWorkspaceId ?? localState?.workspaceId ?? remoteState?.workspaceId;
    if (resolved && contextWorkspaceId && resolved !== contextWorkspaceId) {
      return {
        focusedWorkspaceId: resolved,
        target: "none",
        phase: "idle",
        code: "workspace_unavailable",
        canConnect: false,
        canDisconnect: false
      };
    }
    if (resolved) contextWorkspaceId = resolved;
    const existing = read2(remoteStatusAtom);
    if (existing !== null && existing.target !== "none" && isBriefUnavailableStatus(next)) return next;
    if (includeLocalState && (next.target === "local" ? localState : next.phase === "connected" && remoteState)) {
      return response;
    }
    applyRemoteStatus(next);
    return next;
  } catch (err) {
    if (id !== remoteRequestId || version !== remoteGeneration) return null;
    const existing = read2(remoteStatusAtom);
    if (isBriefUnavailable(err) && existing !== null) return existing;
    resetManagedFlow();
    autoDiscoverToken = null;
    set2(remoteStatusAtom, null);
    set2(remoteTargetTokenAtom, null);
    return null;
  }
}
function clearStaleRemoteError() {
  set2(nodeHelpAtom, null);
  set2(remoteErrorAtom, null);
  const current = read2(remoteStatusAtom);
  if (!current || current.target !== "remote" || !current.code) return;
  const { code: _code, ...rest } = current;
  set2(remoteStatusAtom, {
    ...rest,
    phase: rest.phase === "retry" ? "idle" : rest.phase
  });
}
function retryManaged() {
  if (read2(managedBusyAtom) || read2(remoteBusyAtom)) return;
  set2(remoteErrorAtom, null);
  clearStaleRemoteError();
  autoDiscoverToken = null;
  const current = read2(remoteStatusAtom);
  const token = read2(remoteTargetTokenAtom);
  if (current && current.target === "remote" && current.canConnect && token) {
    autoDiscoverToken = token;
    void discoverManaged();
  } else {
    void refreshRemoteStatus();
  }
}
function selectManagedChoice(value) {
  if (read2(remoteBusyAtom) || read2(managedBusyAtom) === "connect") return;
  const choices = read2(managedChoicesAtom);
  const index = Number(value);
  if (!choices || value === "" || !Number.isInteger(index) || index < 0 || index >= choices.length) return;
  const choice = choices[index];
  if (!choice) return;
  set2(managedChoiceAtom, value);
  set2(remoteErrorAtom, null);
  clearStaleRemoteError();
  void discoverManaged(choice.choiceToken);
}
function cancelManaged() {
  const busy = read2(managedBusyAtom);
  if (!busy) return;
  ++managedRequestId;
  managedAbort?.abort();
  managedAbort = null;
  set2(managedBusyAtom, null);
  if (busy !== "inspect") {
    managedToken = null;
    clearManagedInputs();
    const token = read2(remoteTargetTokenAtom);
    if (token) autoDiscoverToken = token;
  }
  set2(remoteErrorAtom, "cancelled");
}
async function discoverManaged(choiceToken, silent = false) {
  const current = read2(remoteStatusAtom);
  const targetToken = read2(remoteTargetTokenAtom);
  if (!current || current.target !== "remote" || !current.canConnect || !targetToken) {
    set2(remoteErrorAtom, "managed_target_changed");
    void refreshRemoteStatus();
    return;
  }
  if (choiceToken === void 0) {
    managedToken = targetToken;
    autoDiscoverToken = targetToken;
  } else if (managedToken !== targetToken) {
    set2(remoteErrorAtom, "managed_target_changed");
    void refreshRemoteStatus();
    return;
  }
  if (managedAbort) managedAbort.abort();
  const controller = new AbortController();
  managedAbort = controller;
  const id = ++managedRequestId;
  const version = remoteGeneration;
  set2(managedBusyAtom, choiceToken === void 0 ? "discover" : "inspect");
  clearStaleRemoteError();
  if (choiceToken === void 0) {
    clearManagedInputs();
  } else {
    set2(managedCandidateAtom, null);
  }
  try {
    const input = choiceToken === void 0 ? { targetToken } : { targetToken, choiceToken };
    const raw = await plugin2.request("texpane.managedDiscover", input, {
      timeoutMs: MANAGED_DISCOVER_TIMEOUT_MS,
      signal: controller.signal
    });
    if (id !== managedRequestId || version !== remoteGeneration) return;
    if (read2(remoteTargetTokenAtom) !== targetToken) {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set2(remoteErrorAtom, "managed_target_changed");
      void refreshRemoteStatus();
      return;
    }
    const parsed = parseManagedDiscoveryResult(raw);
    if (!parsed) {
      failManagedInspection(choiceToken === void 0 ? "managed_unavailable" : "managed_no_match", silent);
      return;
    }
    if (parsed.kind === "error") {
      if (parsed.code === "managed_target_changed") {
        set2(remoteErrorAtom, parsed.code);
        resetManagedFlow();
        autoDiscoverToken = targetToken;
        void refreshRemoteStatus();
      } else {
        failManagedInspection(parsed.code, silent);
      }
      return;
    }
    if (parsed.kind === "choose") {
      set2(managedChoicesAtom, parsed.choices);
      set2(managedCandidateAtom, null);
      const restored = choiceToken === void 0 && parsed.selectedChoiceToken !== void 0 ? parsed.choices.findIndex((choice) => choice.choiceToken === parsed.selectedChoiceToken) : -1;
      const restoredChoice = restored >= 0 ? parsed.choices[restored] : void 0;
      if (restoredChoice) {
        set2(managedChoiceAtom, String(restored));
        void discoverManaged(restoredChoice.choiceToken, true);
        return;
      }
      const previous = read2(managedChoiceAtom);
      const index = Number(previous);
      if (silent || previous === "" || !Number.isInteger(index) || index < 0 || index >= parsed.choices.length) {
        set2(managedChoiceAtom, "");
      }
      return;
    }
    set2(managedCandidateAtom, { candidateToken: parsed.candidateToken, environment: parsed.environment });
    set2(remoteErrorAtom, null);
  } catch (err) {
    if (id !== managedRequestId || version !== remoteGeneration) return;
    const code = managedCodeFromRequestError(
      err,
      choiceToken === void 0 ? "managed_unavailable" : "managed_start_failed"
    );
    if (code === "managed_target_changed") {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set2(remoteErrorAtom, code);
      void refreshRemoteStatus();
      return;
    }
    failManagedInspection(code, silent);
  } finally {
    if (id === managedRequestId) {
      managedAbort = null;
      set2(managedBusyAtom, null);
    }
  }
}
function failManagedInspection(code, silent) {
  if (silent) {
    set2(managedChoiceAtom, "");
    set2(managedCandidateAtom, null);
    return;
  }
  set2(remoteErrorAtom, code);
}
async function connectManaged() {
  if (read2(managedBusyAtom) || read2(remoteBusyAtom)) return;
  const current = read2(remoteStatusAtom);
  const candidate = read2(managedCandidateAtom);
  const targetToken = read2(remoteTargetTokenAtom);
  if (!current || current.target !== "remote" || !candidate || !targetToken || managedToken !== targetToken) {
    set2(remoteErrorAtom, "managed_target_changed");
    void refreshRemoteStatus();
    return;
  }
  if (managedAbort) managedAbort.abort();
  const controller = new AbortController();
  managedAbort = controller;
  const id = ++managedRequestId;
  const version = remoteGeneration;
  set2(managedBusyAtom, "connect");
  clearStaleRemoteError();
  try {
    const next = await plugin2.request(
      "texpane.managedConnect",
      { targetToken, candidateToken: candidate.candidateToken, approved: true },
      { timeoutMs: MANAGED_CONNECT_TIMEOUT_MS, signal: controller.signal }
    );
    if (id !== managedRequestId || version !== remoteGeneration) return;
    if (!next || typeof next !== "object") {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set2(remoteErrorAtom, "managed_target_changed");
      void refreshRemoteStatus();
      return;
    }
    const statusCode = typeof next.code === "string" ? next.code : "";
    if (next.target !== "remote") {
      const code = statusCode === "target_changed" ? "managed_target_changed" : managedCodeFromRequestError(next, "managed_target_changed");
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set2(remoteErrorAtom, code);
      void refreshRemoteStatus();
      return;
    }
    if (statusCode === "target_changed" || statusCode === "managed_target_changed") {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set2(remoteErrorAtom, "managed_target_changed");
      void refreshRemoteStatus();
      return;
    }
    set2(remoteStatusAtom, next);
    set2(remoteTargetTokenAtom, next.targetToken ?? targetToken);
    if (next.phase !== "connected" && next.targetToken && next.targetToken !== targetToken) {
      resetManagedFlow();
      autoDiscoverToken = next.targetToken;
      maybeAutoDiscover(next);
      return;
    }
    if (next.phase === "connected") {
      resetManagedFlow();
      autoDiscoverToken = null;
      set2(remoteErrorAtom, null);
      invalidatePanelForConnectionChange();
      await refreshState();
    } else if (statusCode) {
      set2(remoteErrorAtom, null);
    }
  } catch (err) {
    if (id !== managedRequestId || version !== remoteGeneration) return;
    const code = managedCodeFromRequestError(err, "managed_start_failed");
    if (code === "managed_target_changed") {
      resetManagedFlow();
      autoDiscoverToken = targetToken;
      set2(remoteErrorAtom, code);
      void refreshRemoteStatus();
      return;
    }
    set2(remoteErrorAtom, code);
  } finally {
    if (id === managedRequestId) {
      managedAbort = null;
      set2(managedBusyAtom, null);
    }
  }
}
async function disconnectRemote() {
  const targetToken = read2(remoteTargetTokenAtom);
  if (!targetToken) {
    set2(remoteErrorAtom, "target_changed");
    void refreshRemoteStatus();
    return;
  }
  const version = remoteGeneration;
  resetManagedFlow();
  autoDiscoverToken = null;
  set2(remoteErrorAtom, null);
  set2(remoteBusyAtom, true);
  let discoveredAfterDisconnect = null;
  try {
    const next = await plugin2.request("texpane.remoteDisconnect", {
      targetToken
    });
    if (version !== remoteGeneration) return;
    if (!next || next.target !== "remote") {
      resetManagedFlow();
      autoDiscoverToken = null;
      set2(remoteStatusAtom, null);
      set2(remoteTargetTokenAtom, null);
      set2(remoteErrorAtom, next?.code ?? "target_changed");
      void refreshRemoteStatus();
    } else {
      resetManagedFlow();
      autoDiscoverToken = null;
      set2(remoteStatusAtom, next);
      set2(remoteTargetTokenAtom, next.targetToken ?? targetToken);
      discoveredAfterDisconnect = next;
    }
    invalidatePanelForConnectionChange();
    void refreshRemoteStatus();
  } catch (err) {
    if (version !== remoteGeneration) return;
    set2(remoteErrorAtom, remoteErrorCode(err) ?? "connect_failed");
    void refreshRemoteStatus();
  } finally {
    if (version === remoteGeneration) {
      set2(remoteBusyAtom, false);
      if (discoveredAfterDisconnect) {
        maybeAutoDiscover(read2(remoteStatusAtom) ?? discoveredAfterDisconnect);
      }
    }
  }
}
function connectionCodeMessage(code, m) {
  switch (code) {
    case "unauthorized":
    case "forbidden":
    case "bad_token":
    case "invalid_token":
      return m.remoteAuthFailed;
    case "project_mismatch":
      return m.remoteProjectMismatch;
    case "not_texpane":
      return m.remoteNotTexPane;
    case "version_mismatch":
    case "protocol_unsupported":
      return m.remoteVersionMismatch;
    case "unreachable":
    case "timeout":
    case "aborted":
      return m.remoteUnreachable;
    case "too_many_connections":
      return m.remoteTooManyConnections;
    case "target_changed":
    case "managed_target_changed":
      return m.managedTargetChanged;
    case "managed_unavailable":
      return m.managedUnavailable;
    case "managed_no_match":
      return m.managedNoMatch;
    case "managed_invalid_alias":
      return m.managedInvalidAlias;
    case "managed_node_required":
      return m.managedNodeRequired;
    case "managed_node_incompatible":
      return m.managedNodeIncompatible;
    case "managed_node_runtime_invalid":
      return m.managedNodeRuntimeInvalid;
    case "managed_start_failed":
      return m.managedStartFailed;
    case "managed_tunnel_failed":
      return m.managedTunnelFailed;
    case "managed_timeout":
      return m.managedTimeout;
    case "cancelled":
      return m.managedCancelled;
    default:
      return m.remoteRetry;
  }
}
function connectionError(code, m) {
  const message = connectionCodeMessage(code, m);
  if (typeof message === "string") return /* @__PURE__ */ jsx2(Text2, { tone: "danger", children: message });
  const open = read2(nodeHelpAtom) === code;
  const label = open ? m.hideNodeHelp : m.showNodeHelp;
  return /* @__PURE__ */ jsxs2(Stack2, { gap: "xs", children: [
    /* @__PURE__ */ jsxs2(Row2, { align: "center", gap: "xs", children: [
      /* @__PURE__ */ jsx2(Box, { grow: true, minWidth: 0, children: /* @__PURE__ */ jsx2(Text2, { tone: "danger", children: message.summary }) }),
      /* @__PURE__ */ jsx2(
        IconButton2,
        {
          icon: "info",
          label,
          tooltip: label,
          size: "sm",
          variant: "ghost",
          onPress: () => set2(nodeHelpAtom, open ? null : code)
        }
      )
    ] }),
    open && /* @__PURE__ */ jsx2(Text2, { size: "sm", muted: true, children: message.detail })
  ] });
}
async function reveal(file, line, column) {
  const id = workspaceId;
  const expected = read2(stateAtom)?.selection.generation;
  if (!id || expected === void 0) return;
  const version = generation;
  const epoch = scopeEpoch;
  try {
    const result = await plugin2.request("texpane.reveal", {
      workspaceId: id,
      generation: expected,
      file,
      line: line ?? 1,
      column: column ?? null
    });
    if (result.error) throw new Error(result.error);
  } catch (err) {
    if (epoch !== scopeEpoch) return;
    await handleActionFailure(err, version);
  }
}
function handleRemoteChanged(event) {
  if (!event || typeof event.workspaceId !== "string" || typeof event.connected !== "boolean") return;
  const contextId = contextWorkspaceId ?? workspaceId;
  if (contextId && event.workspaceId !== contextId) return;
  if (event.connected && read2(managedBusyAtom) === "connect" || !event.connected && read2(remoteBusyAtom))
    return;
  if (!isPanelVisible()) {
    panelStale = true;
    return;
  }
  const current = read2(remoteStatusAtom);
  if (!event.connected) {
    resetManagedFlow();
    autoDiscoverToken = null;
    set2(remoteErrorAtom, null);
    if (workspaceId || current && current.target === "remote") {
      invalidatePanelForConnectionChange();
    }
    void refreshPanel();
    return;
  }
  resetManagedFlow();
  autoDiscoverToken = null;
  set2(remoteErrorAtom, null);
  void refreshPanel();
}
function workspaceChangedContextId(event) {
  if (!event || typeof event !== "object") return null;
  const context = event.context;
  if (!context || typeof context !== "object" || Array.isArray(context)) return null;
  const id = context.workspaceId;
  return typeof id === "string" && id.trim().length > 0 ? id : null;
}
function recheckMissingContext() {
  const id = contextWorkspaceId;
  if (id === null || recheckedContextId === id) return;
  if (workspaceId !== null || read2(stateAtom) !== null) return;
  const remote = read2(remoteStatusAtom);
  if (remote !== null && remote.target !== "none") return;
  recheckedContextId = id;
  void refreshPanel();
}
function switchWorkspace(previous = workspaceId) {
  switchView(previous, contextWorkspaceId);
  ++generation;
  clearPanelState();
  resetRemoteConnection();
  recheckedContextId = null;
  panelStale = !isPanelVisible();
  if (!panelStale) void initialRead(setupEpoch);
}
function handleWorkspaceChanged(event) {
  ++focusCheck;
  const nextId = workspaceChangedContextId(event);
  const previousId = contextWorkspaceId ?? workspaceId;
  if (nextId === null) {
    if (previousId === null || focusTimer) return;
    focusTimer = setTimeout(() => {
      focusTimer = null;
      ++focusCheck;
      contextWorkspaceId = null;
      switchWorkspace(previousId);
    }, 180);
    return;
  }
  if (focusTimer) clearTimeout(focusTimer);
  focusTimer = null;
  if (previousId === null) {
    contextWorkspaceId = nextId;
    const remote = read2(remoteStatusAtom);
    if (remote?.target === "remote" && (remote.code || read2(managedCandidateAtom) && read2(remoteErrorAtom) || read2(managedBusyAtom) === "connect")) {
      switchWorkspace();
    } else if (setupRequestsDone) recheckMissingContext();
    return;
  }
  if (nextId === previousId) {
    contextWorkspaceId = nextId;
    return;
  }
  contextWorkspaceId = nextId;
  switchWorkspace(previousId);
}
function isPanelVisible() {
  if (!visibleAtom) return true;
  try {
    return read2(visibleAtom);
  } catch {
    return true;
  }
}
async function handlePanelVisible() {
  if (!setupRequestsDone && panelStale && !workspaceId) {
    panelStale = false;
    await initialRead(setupEpoch);
    return;
  }
  const check = ++focusCheck;
  const epoch = setupEpoch;
  let context;
  try {
    context = await host.call("workspace.readContext");
  } catch {
  }
  if (epoch !== setupEpoch || !isPanelVisible()) return;
  const next = check === focusCheck ? workspaceChangedContextId({ context }) : null;
  if (next) {
    if (focusTimer) clearTimeout(focusTimer);
    focusTimer = null;
    if (next !== (contextWorkspaceId ?? workspaceId)) {
      const previous = contextWorkspaceId ?? workspaceId;
      contextWorkspaceId = next;
      switchWorkspace(previous);
      return;
    }
  }
  try {
    notifyWordCountVisible();
  } catch {
  }
  if (panelStale) {
    panelStale = false;
    void initialRead(epoch);
  }
}
function scheduleVisibilityCheck() {
  if (!visibleAtom || visibilityCheckQueued) return;
  visibilityCheckQueued = true;
  queueMicrotask(() => {
    visibilityCheckQueued = false;
    const current = isPanelVisible();
    if (current === observedVisible) return;
    const becameVisible = current && !observedVisible;
    observedVisible = current;
    if (becameVisible) void handlePanelVisible();
    else ++focusCheck;
  });
}
async function initialRead(epoch) {
  const initialFocus = contextWorkspaceId;
  if (read2(stateAtom) === null) {
    clearTimeout(progressTimer);
    set2(slowLoadAtom, false);
    progressTimer = setTimeout(() => {
      if (epoch === setupEpoch && isPanelVisible() && !read2(stateAtom)) set2(slowLoadAtom, true);
    }, 180);
  }
  await refreshPanel();
  if (epoch !== setupEpoch || initialFocus && initialFocus !== contextWorkspaceId) return;
  setupRequestsDone = true;
  recheckMissingContext();
}
async function retryPanel() {
  set2(errorAtom2, null);
  await refreshPanel();
}
function defaultOutlineExpanded(outline) {
  return outline.flatMap((item, i) => (outline[i + 1]?.level ?? item.level) > item.level ? [String(i)] : []);
}
function sameOutline(a, b) {
  return a === b || a.length === b.length && a.every((item, index) => {
    const other = b[index];
    return item.file === other.file && item.line === other.line && item.level === other.level && item.title === other.title;
  });
}
function buildOutline(items) {
  const tree = outlineTree(items);
  const defaults = defaultOutlineExpanded(items);
  const validKeys = new Set(items.map((_, index) => String(index)));
  let previous = null;
  let expanded = defaults;
  return {
    items,
    tree,
    expandedKeys(stored) {
      if (previous !== stored) {
        previous = stored;
        expanded = Array.isArray(stored) ? stored.filter((key) => validKeys.has(key)) : defaults;
      }
      return expanded;
    }
  };
}
function setCursorLocation(cursor) {
  cursorLocation = cursor;
  const key = cursor && cachedOutline ? currentSection(cachedOutline.items, cursor.file, cursor.line) ?? "" : "";
  if (key !== read2(selectedSectionAtom)) set2(selectedSectionAtom, key);
}
function toggleOutlineItem(key, expanded) {
  if (!cachedOutline) return;
  const base = new Set(cachedOutline.expandedKeys(read2(outlineExpandedAtom)));
  if (expanded) base.add(key);
  else base.delete(key);
  set2(outlineExpandedAtom, [...base]);
}
function setup(ctx) {
  views.clear();
  ++generation;
  workspaceId = null;
  contextWorkspaceId = null;
  visibleAtom = ctx.visible;
  observedVisible = read2(ctx.visible);
  panelStale = false;
  visibilityCheckQueued = false;
  setupRequestsDone = false;
  recheckedContextId = null;
  const epoch = ++setupEpoch;
  clearTimeout(progressTimer);
  set2(slowLoadAtom, false);
  if (focusTimer) clearTimeout(focusTimer);
  focusTimer = null;
  clearPanelState();
  resetRemoteConnection();
  ctx.subscriptions.push(
    plugin2.on("texpane.stateChanged", (event) => {
      if (workspaceId && event.workspaceId === workspaceId) {
        if (!isPanelVisible()) {
          panelStale = true;
          return;
        }
        const current = read2(stateAtom);
        const status = read2(remoteStatusAtom);
        if ((status?.target === "local" || status?.target === "remote" && status.phase === "connected") && current && event.state?.selection?.generation === current.selection.generation && event.state.selection.directory === current.selection.directory && !read2(busyAtom2)) {
          ++refreshId;
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = null;
          applyState(event.state, workspaceId);
        } else {
          scheduleRefresh();
        }
      }
    })
  );
  ctx.subscriptions.push(
    plugin2.on("texpane.editorLocation", (event) => {
      if (acceptsEditorLocation(event, workspaceId, selectedGeneration())) {
        setCursorLocation({ file: event.file, line: event.line });
      }
    })
  );
  ctx.subscriptions.push(
    plugin2.on("texpane.remoteChanged", (event) => handleRemoteChanged(event))
  );
  ctx.subscriptions.push(on("workspace.changed", (event) => handleWorkspaceChanged(event)));
  setupWordCount(ctx);
  ctx.subscriptions.push({
    dispose() {
      ++generation;
      ++refreshId;
      ++setupEpoch;
      clearTimeout(progressTimer);
      cancelReadRetry();
      if (focusTimer) clearTimeout(focusTimer);
      focusTimer = null;
      workspaceId = null;
      contextWorkspaceId = null;
      visibleAtom = null;
      autoDiscoverToken = null;
      panelStale = false;
      resetRemoteConnection();
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
    }
  });
  if (observedVisible) void initialRead(epoch);
  else panelStale = true;
}
var shownPathAtom = atom2(null);
var mainPickerAtom = atom2(null);
var mainRequest = 0;
function closeMainPicker() {
  ++mainRequest;
  set2(shownPathAtom, null);
  set2(mainPickerAtom, null);
}
async function loadMainPage(offsets) {
  const id = workspaceId;
  const expected = read2(stateAtom)?.selection.generation;
  if (!id || expected === void 0) return;
  const version = generation;
  const epoch = scopeEpoch;
  const request = ++mainRequest;
  const current = () => request === mainRequest && version === generation && epoch === scopeEpoch && id === workspaceId;
  const offset = offsets.at(-1);
  const pending = { epoch, request, offsets, page: null, failed: false, choice: null };
  set2(mainPickerAtom, pending);
  try {
    const page = await plugin2.request("texpane.listMainFiles", {
      workspaceId: id,
      generation: expected,
      offset
    });
    if (!current()) return;
    const { files, nextOffset } = page;
    if (!Array.isArray(files) || !files.every((file) => typeof file === "string" && file.toLowerCase().endsWith(".tex")) || nextOffset !== null && (!Number.isSafeInteger(nextOffset) || nextOffset <= offset || !files.length)) {
      set2(mainPickerAtom, { ...pending, failed: true });
      return;
    }
    set2(mainPickerAtom, { ...pending, page });
  } catch (err) {
    if (!current()) return;
    if (isSelectionChangeError(err) || remoteErrorCode(err) === "action_failed") await refreshState();
    if (current()) set2(mainPickerAtom, { ...pending, failed: true });
  }
}
function field(label, control, path) {
  return /* @__PURE__ */ jsxs2(Box, { minWidth: 0, gap: "sm", children: [
    path && (path.includes("/") || path.length > 16) ? /* @__PURE__ */ jsxs2(Row2, { align: "center", justify: "between", gap: "sm", children: [
      /* @__PURE__ */ jsx2(Text2, { weight: "medium", children: label }),
      /* @__PURE__ */ jsx2(
        IconButton2,
        {
          label: path,
          tooltip: path,
          variant: "ghost",
          icon: "info",
          size: "sm",
          onPress: () => set2(shownPathAtom, read2(shownPathAtom) === path ? null : path)
        }
      )
    ] }) : /* @__PURE__ */ jsx2(Text2, { weight: "medium", children: label }),
    path && read2(shownPathAtom) === path && /* @__PURE__ */ jsx2(Text2, { size: "sm", muted: true, children: path }),
    control
  ] });
}
function mainFileControl(state, disabled, m) {
  const epoch = scopeEpoch;
  const options = mainMenu(state, m);
  const picker = read2(mainPickerAtom);
  const change = (value) => {
    if (!workspaceId || epoch !== scopeEpoch || read2(busyAtom2) || !options.some((option) => option.value === value))
      return;
    if (value === BROWSE_MAIN) {
      void loadMainPage([0]);
    } else {
      closeMainPicker();
      void updateConfig({ main: value === RESTORE_MAIN ? null : value });
    }
  };
  const select = state.selection.directory === null ? /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "outline", disabled, onPress: () => void loadMainPage([0]), children: m.projectChooseMain }) : field(
    m.mainFile,
    /* @__PURE__ */ jsx2(
      Select2,
      {
        label: m.mainFile,
        labelHidden: true,
        value: state.mainFile ?? "",
        placeholder: m.mainFileNone,
        options,
        disabled,
        onChange: change
      }
    ),
    state.mainFile
  );
  if (!picker || picker.epoch !== epoch) return select;
  const { page, failed, choice, offsets, request } = picker;
  const active = () => epoch === scopeEpoch && request === mainRequest && !!workspaceId;
  const useFile = (key) => {
    if (!active() || read2(busyAtom2) || !key || !page?.files.includes(key)) return;
    closeMainPicker();
    if (page.workspaceRelative) {
      const slash = key.lastIndexOf("/");
      void chooseProject(slash < 0 ? "." : key.slice(0, slash), key.slice(slash + 1));
    } else {
      void updateConfig({ main: key });
    }
  };
  const load = (next2) => {
    if (active()) void loadMainPage(next2);
  };
  const next = page?.nextOffset ?? null;
  return /* @__PURE__ */ jsxs2(Stack2, { gap: "sm", children: [
    state.selection.directory !== null && select,
    /* @__PURE__ */ jsxs2(Box, { minWidth: 0, gap: "sm", padding: "sm", border: true, radius: "md", children: [
      page ? page.files.length ? /* @__PURE__ */ jsx2(
        Tree,
        {
          label: m.mainTree,
          items: mainFileTree(page.files),
          maxHeight: "md",
          selected: choice ?? "",
          onSelect: ({ key }) => {
            if (active()) set2(mainPickerAtom, { ...picker, choice: page.files.includes(key) ? key : null });
          },
          onAction: ({ key }) => useFile(key)
        }
      ) : /* @__PURE__ */ jsx2(Text2, { size: "sm", muted: true, children: m.mainEmpty }) : failed ? /* @__PURE__ */ jsx2(Text2, { size: "sm", tone: "danger", children: m.mainLoadFailed }) : /* @__PURE__ */ jsx2(Spinner2, { label: m.mainLoading }),
      (page || failed) && (offsets.length > 1 || next !== null) && /* @__PURE__ */ jsxs2(Row2, { align: "center", justify: "between", gap: "xs", children: [
        /* @__PURE__ */ jsx2(
          Button,
          {
            size: "sm",
            variant: "ghost",
            disabled: offsets.length === 1,
            onPress: () => load(offsets.slice(0, -1)),
            children: m.previousPage
          }
        ),
        /* @__PURE__ */ jsx2(Text2, { size: "sm", muted: true, children: String(offsets.length) }),
        /* @__PURE__ */ jsx2(
          Button,
          {
            size: "sm",
            variant: "ghost",
            disabled: next === null,
            onPress: () => next !== null && load([...offsets, next]),
            children: m.nextPage
          }
        )
      ] }),
      /* @__PURE__ */ jsxs2(Row2, { justify: "end", gap: "xs", children: [
        /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "ghost", onPress: closeMainPicker, children: m.cancel }),
        failed && /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "outline", onPress: () => load(offsets), children: m.retry }),
        page && page.files.length > 0 && /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "solid", disabled: disabled || !choice, onPress: () => useFile(choice), children: m.mainUse })
      ] })
    ] })
  ] });
}
function compileControls(state, disabled, m) {
  const canStop = state.compile.running || state.compile.queued;
  const canStart = state.trusted && state.mainFile && state.config.compileMode === "manual";
  return /* @__PURE__ */ jsxs2(Row2, { gap: "sm", align: "center", justify: "between", children: [
    /* @__PURE__ */ jsx2(Box, { grow: true, minWidth: 0, children: /* @__PURE__ */ jsx2(
      Switch,
      {
        label: m.enableCompile,
        checked: state.trusted,
        disabled,
        onChange: (trusted) => void updateConfig({ trusted })
      }
    ) }),
    (canStop || canStart) && /* @__PURE__ */ jsx2(
      IconButton2,
      {
        size: "sm",
        variant: canStop ? "outline" : "solid",
        label: canStop ? m.stopCompile : m.compile,
        tooltip: canStop ? m.stopCompile : m.compileMainFile,
        icon: canStop ? "stop" : "play",
        disabled,
        onPress: () => void (canStop ? stop() : compile())
      }
    )
  ] });
}
function projectBody(state, disabled, m) {
  const c = state.compile;
  const outline = state.outline;
  const selected = read2(selectedSectionAtom);
  const model = cachedOutline ?? buildOutline(outline);
  const tree = model.tree;
  const expanded = model.expandedKeys(read2(outlineExpandedAtom));
  const toggleOutline = ({ key, expanded: open2 }) => toggleOutlineItem(key, open2);
  const jump = ({ key }) => {
    const item = outline[Number(key)];
    if (!item) return;
    setCursorLocation({ file: item.file, line: item.line });
    void reveal(item.file, item.line);
  };
  const diagnostics = c.diagnostics;
  const summary = c.status === "error" && !diagnostics.some((d) => d.severity === "error") ? c.errorSummary || m.compileFailed : null;
  const count = diagnostics.length + (summary ? 1 : 0);
  const disclosure = read2(diagnosticsAtom);
  const open = disclosure && disclosure.run === c.runCount ? disclosure.open : Boolean(summary) || diagnostics.some((d) => d.severity === "error");
  return /* @__PURE__ */ jsxs2(Stack2, { gap: "lg", children: [
    compileControls(state, disabled, m),
    mainFileControl(state, disabled, m),
    field(
      m.engine,
      /* @__PURE__ */ jsx2(
        Select2,
        {
          label: m.engine,
          labelHidden: true,
          value: state.config.engine,
          options: [
            { value: "pdflatex", label: "pdfLaTeX" },
            { value: "xelatex", label: "XeLaTeX" },
            { value: "lualatex", label: "LuaLaTeX" }
          ],
          disabled,
          onChange: (value) => void updateConfig({ engine: value })
        }
      )
    ),
    field(
      m.compileTiming,
      /* @__PURE__ */ jsx2(
        Select2,
        {
          label: m.compileTiming,
          labelHidden: true,
          value: state.config.compileMode,
          options: [
            { value: "on-save", label: m.compileModeOnSave },
            { value: "auto", label: m.compileModeAuto },
            { value: "manual", label: m.compileModeManual }
          ],
          disabled,
          onChange: (value) => void updateConfig({ compileMode: value })
        }
      )
    ),
    /* @__PURE__ */ jsx2(Separator, {}),
    /* @__PURE__ */ jsxs2(Stack2, { gap: "xs", children: [
      /* @__PURE__ */ jsx2(
        Collapsible2,
        {
          title: m.outline,
          disabled: !outline.length,
          open: outline.length > 0 && read2(outlineOpenAtom),
          onChange: (value) => set2(outlineOpenAtom, value),
          children: outline.length > 0 && /* @__PURE__ */ jsx2(
            Tree,
            {
              label: m.documentOutline,
              items: tree,
              selected,
              expanded,
              onToggle: toggleOutline,
              maxHeight: "lg",
              onSelect: jump,
              onAction: jump
            }
          )
        }
      ),
      /* @__PURE__ */ jsx2(WordCountSection, {}),
      /* @__PURE__ */ jsx2(
        Collapsible2,
        {
          title: m.diagnosticsTitle(count),
          disabled: !count,
          open: count > 0 && open,
          onChange: (value) => set2(diagnosticsAtom, { run: c.runCount, open: value }),
          children: count > 0 && /* @__PURE__ */ jsxs2(List2, { children: [
            summary && /* @__PURE__ */ jsx2(ListItem2, { title: summary, icon: "error" }),
            diagnostics.map((d, idx) => /* @__PURE__ */ jsx2(
              ListItem2,
              {
                icon: d.severity === "error" ? "error" : "warning",
                onPress: d.file?.toLowerCase().endsWith(".tex") ? () => void reveal(d.file, d.line, d.column) : void 0,
                children: /* @__PURE__ */ jsxs2(Stack2, { gap: "xs", children: [
                  /* @__PURE__ */ jsx2(Text2, { tone: d.severity === "error" ? "danger" : "warning", children: d.message }),
                  d.file && /* @__PURE__ */ jsx2(Text2, { size: "sm", muted: true, children: `${d.file}:${d.line ?? 1}` })
                ] })
              },
              `d-${idx}-${d.file ?? ""}-${d.line ?? 0}`
            ))
          ] })
        }
      )
    ] })
  ] });
}
function Panel() {
  return /* @__PURE__ */ jsx2(Box, { minWidth: 0, paddingX: "sm", paddingY: "xs", children: panelContents() });
}
function pendingProject(m, layout) {
  const row = (label) => field(label, /* @__PURE__ */ jsx2(Select2, { label, labelHidden: true, disabled: true, options: [], placeholder: "\u2014" }));
  const header = /* @__PURE__ */ jsxs2(Row2, { justify: "between", align: "center", gap: "sm", children: [
    /* @__PURE__ */ jsx2(Heading, { level: 2, children: "TeXPane" }),
    /* @__PURE__ */ jsx2(IconButton2, { size: "sm", variant: "ghost", icon: "refresh", label: m.projectRescan, disabled: true })
  ] });
  if (layout === "empty" || layout === "choose") {
    return /* @__PURE__ */ jsxs2(Stack2, { gap: "lg", children: [
      header,
      layout === "empty" ? /* @__PURE__ */ jsx2(EmptyState, { icon: "folder", title: m.projectNone }) : row(m.project)
    ] });
  }
  return /* @__PURE__ */ jsxs2(Stack2, { gap: "lg", children: [
    header,
    layout === "picker" && row(m.project),
    /* @__PURE__ */ jsxs2(Stack2, { gap: "lg", children: [
      /* @__PURE__ */ jsx2(Text2, { children: m.enableCompile }),
      row(m.mainFile),
      row(m.engine),
      row(m.compileTiming),
      /* @__PURE__ */ jsx2(Separator, {}),
      /* @__PURE__ */ jsxs2(Stack2, { gap: "xs", children: [
        /* @__PURE__ */ jsx2(Collapsible2, { title: m.outline, disabled: true, open: false }),
        /* @__PURE__ */ jsx2(Collapsible2, { title: m.wordCount, disabled: true, open: false }),
        /* @__PURE__ */ jsx2(Collapsible2, { title: m.diagnosticsTitle(0), disabled: true, open: false })
      ] })
    ] }),
    read2(slowLoadAtom) && /* @__PURE__ */ jsx2(Spinner2, { label: m.loadingProject })
  ] });
}
function panelContents() {
  const m = panelMessages(env2.locale);
  if (visibleAtom) read2(visibleAtom);
  scheduleVisibilityCheck();
  const state = read2(stateAtom);
  const error = read2(errorAtom2);
  const busy = read2(busyAtom2);
  const remote = read2(remoteStatusAtom);
  const remoteTargetToken = read2(remoteTargetTokenAtom);
  const remoteBusy = read2(remoteBusyAtom);
  const remoteError = read2(remoteErrorAtom);
  const managedBusy = read2(managedBusyAtom);
  const managedChoices = read2(managedChoicesAtom);
  const managedChoice = read2(managedChoiceAtom);
  const managedCandidate = read2(managedCandidateAtom);
  const disabled = busy !== null;
  const remoteIsRemote = Boolean(remote && remote.target === "remote");
  const statusCode = remote && remote.target === "remote" && typeof remote.code === "string" ? remote.code : null;
  const errorCode = remoteError ?? statusCode;
  const errorNotice = errorCode ? connectionError(errorCode, m) : null;
  const configFailure = errorCode === "managed_invalid_alias";
  const connected = Boolean(remote && remote.target === "remote" && remote.phase === "connected");
  const reconnecting = Boolean(
    remote && remote.target === "remote" && remote.phase === "retry" && remote.canDisconnect
  );
  const connecting = Boolean(remote && remote.target === "remote" && remote.phase === "connecting");
  const retryBlock = errorNotice ? /* @__PURE__ */ jsxs2(Stack2, { gap: "xs", children: [
    errorNotice,
    /* @__PURE__ */ jsx2(Row2, { gap: "xs", children: /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "outline", onPress: retryManaged, children: m.retry }) })
  ] }) : null;
  let remoteSection = null;
  if (remoteIsRemote && remote) {
    if (connected || reconnecting || connecting) {
      const reconnectProgress = reconnecting ? /* @__PURE__ */ jsx2(Spinner2, { label: m.remoteReconnecting }) : null;
      remoteSection = /* @__PURE__ */ jsxs2(Row2, { align: "center", gap: "sm", children: [
        connected && /* @__PURE__ */ jsx2(Text2, { tone: "success", size: "xs", children: "\u25CF" }),
        /* @__PURE__ */ jsx2(Box, { grow: true, minWidth: 0, children: connecting ? /* @__PURE__ */ jsx2(Spinner2, { label: m.remoteConnecting }) : reconnecting && !remote.environment ? reconnectProgress : /* @__PURE__ */ jsx2(Text2, { weight: "medium", truncate: true, children: remote.environment ?? m.remoteEnvironment }) }),
        remote.environment && reconnectProgress,
        remote.canDisconnect && /* @__PURE__ */ jsx2(
          Button,
          {
            size: "sm",
            variant: "ghost",
            disabled: remoteBusy || !remoteTargetToken,
            onPress: () => void disconnectRemote(),
            children: m.remoteDisconnect
          }
        )
      ] });
    } else if (remote.canConnect && (managedChoices || managedCandidate)) {
      const busyLabel = managedBusy === "connect" ? m.managedConnecting : m.managedInspecting;
      remoteSection = /* @__PURE__ */ jsxs2(Stack2, { gap: "xs", children: [
        /* @__PURE__ */ jsxs2(Row2, { gap: "sm", align: "center", children: [
          !managedChoices && /* @__PURE__ */ jsx2(Text2, { size: "xs", muted: true, children: "\u25CB" }),
          /* @__PURE__ */ jsx2(Box, { grow: true, minWidth: 0, children: managedChoices ? /* @__PURE__ */ jsx2(
            Select2,
            {
              label: m.managedEnvironment,
              labelHidden: true,
              value: managedChoice,
              placeholder: m.managedChoosePlaceholder,
              options: managedChoices.map((choice, index) => ({ value: String(index), label: choice.label })),
              disabled: managedBusy === "connect" || remoteBusy,
              onChange: selectManagedChoice
            }
          ) : /* @__PURE__ */ jsx2(Text2, { weight: "medium", truncate: true, children: managedCandidate?.environment }) }),
          managedBusy ? /* @__PURE__ */ jsxs2(Row2, { gap: "xs", align: "center", children: [
            /* @__PURE__ */ jsx2(Spinner2, { label: busyLabel, labelHidden: true }),
            /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "ghost", onPress: cancelManaged, children: m.cancel })
          ] }) : managedCandidate && !configFailure ? /* @__PURE__ */ jsx2(
            Button,
            {
              size: "sm",
              variant: "solid",
              tooltip: `${managedCandidate.environment} \xB7 ${m.managedConnectTooltip}`,
              disabled: remoteBusy || !remoteTargetToken,
              onPress: () => void connectManaged(),
              children: m.managedConnect
            }
          ) : null
        ] }),
        !managedBusy && (!managedCandidate || configFailure ? retryBlock : errorNotice)
      ] });
    } else if (remote.canConnect && (managedBusy === "discover" || !errorNotice)) {
      remoteSection = /* @__PURE__ */ jsxs2(Row2, { gap: "sm", align: "center", justify: "between", children: [
        /* @__PURE__ */ jsx2(Spinner2, { label: m.managedFinding }),
        managedBusy === "discover" && /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "ghost", onPress: cancelManaged, children: m.cancel })
      ] });
    } else {
      remoteSection = retryBlock;
    }
  }
  if (!state) {
    const layout = read2(layoutAtom);
    if (layout && !remoteSection && !error && !remoteError) return pendingProject(m, layout);
    if (remoteSection) {
      return /* @__PURE__ */ jsxs2(Stack2, { gap: "md", children: [
        /* @__PURE__ */ jsx2(Heading, { level: 2, children: "TeXPane" }),
        remoteSection,
        connected && !error && read2(slowLoadAtom) && /* @__PURE__ */ jsx2(Spinner2, { label: m.loadingProject }),
        error && connected && /* @__PURE__ */ jsxs2(Stack2, { gap: "sm", children: [
          /* @__PURE__ */ jsx2(Text2, { size: "sm", muted: true, children: m.connectedProjectFailed }),
          /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "outline", icon: "refresh", onPress: () => void retryPanel(), children: m.reloadProject })
        ] })
      ] });
    }
    return /* @__PURE__ */ jsxs2(Stack2, { gap: "sm", children: [
      /* @__PURE__ */ jsx2(Heading, { level: 2, children: "TeXPane" }),
      error ? /* @__PURE__ */ jsx2(Callout2, { tone: "danger", title: m.loadProjectFailed, children: error }) : read2(slowLoadAtom) && /* @__PURE__ */ jsx2(Spinner2, { label: m.loadingProject }),
      error && /* @__PURE__ */ jsx2(Row2, { gap: "xs", children: /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "outline", icon: "refresh", onPress: () => void retryPanel(), children: m.retry }) })
    ] });
  }
  const selection = state.selection;
  const hasProject = selection.directory !== null;
  const view = projectView(selection, m);
  const rescan = /* @__PURE__ */ jsxs2(Row2, { gap: "xs", align: "center", children: [
    busy === "scan" && /* @__PURE__ */ jsx2(Spinner2, { label: m.projectScanning, labelHidden: true }),
    /* @__PURE__ */ jsx2(
      IconButton2,
      {
        size: "sm",
        variant: "ghost",
        icon: "refresh",
        label: m.projectRescan,
        tooltip: selection.truncated ? `${m.projectRescan} \xB7 ${m.folderTruncated}` : m.projectRescan,
        disabled,
        onPress: () => {
          closeMainPicker();
          void rescanProjects();
        }
      }
    )
  ] });
  let projectSection = null;
  if (view.kind === "select") {
    projectSection = field(
      m.project,
      /* @__PURE__ */ jsx2(
        Select2,
        {
          label: m.project,
          labelHidden: true,
          value: view.value,
          placeholder: m.projectChoose,
          options: view.options,
          disabled,
          onChange: (value) => {
            closeMainPicker();
            void chooseProject(value);
          }
        }
      ),
      view.value
    );
  } else if (view.kind === "empty") {
    projectSection = /* @__PURE__ */ jsxs2(Stack2, { gap: "md", children: [
      /* @__PURE__ */ jsx2(EmptyState, { icon: "folder", title: m.projectNone }),
      state.hasFallbackFiles && mainFileControl(state, disabled, m)
    ] });
  }
  return /* @__PURE__ */ jsxs2(Stack2, { gap: "lg", children: [
    /* @__PURE__ */ jsxs2(Row2, { justify: "between", align: "center", gap: "sm", children: [
      /* @__PURE__ */ jsx2(Heading, { level: 2, children: "TeXPane" }),
      rescan
    ] }),
    remoteSection,
    remoteSection && /* @__PURE__ */ jsx2(Separator, {}),
    error && /* @__PURE__ */ jsx2(Callout2, { tone: "danger", title: m.actionFailed, children: error }),
    projectSection,
    hasProject && projectBody(state, disabled, m)
  ] });
}
export {
  Panel as default,
  setup
};
