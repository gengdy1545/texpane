// plugin/src/panel.tsx
import {
  atom as atom2,
  Button,
  Callout as Callout2,
  Collapsible as Collapsible2,
  env as env2,
  Grid as Grid2,
  Heading,
  IconButton as IconButton2,
  List as List2,
  ListItem as ListItem2,
  on,
  plugin as plugin2,
  read as read2,
  Row as Row2,
  Select as Select2,
  set as set2,
  Spinner as Spinner2,
  Stack as Stack2,
  Switch,
  Text as Text2,
  Tree
} from "orca";

// plugin/src/locale.ts
function isChinese(locale) {
  return /^zh(?:-(?:CN|SG|Hans(?:-[a-z]{2})?))?$/i.test(locale?.replaceAll("_", "-") ?? "");
}

// plugin/src/panel-messages.ts
var ENGLISH = {
  openWorkspaceFirst: "Open a project workspace first.",
  loadProjectFailed: "Could not load project",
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
  autoDetect: "Auto-detect",
  pinFile: (name) => `Pin as ${name}`,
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
  show: "Show",
  categoryBreakdown: "Category breakdown",
  sectionCounts: "Section counts",
  countingFailed: "Counting failed",
  englishWords: "English words",
  chineseCharacters: "Chinese characters",
  noSelection: "Select text in the source first.",
  selectionTooLarge: "The selection is too large. Narrow it or count the current file.",
  untitled: "(Untitled)",
  note: "Note",
  texcountReference: "TeXcount reference",
  texcountReferenceValue: (count) => `${count} (TeXcount default rules)`,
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
var CHINESE = {
  openWorkspaceFirst: "\u8BF7\u5148\u6253\u5F00\u9879\u76EE\u5DE5\u4F5C\u533A\u3002",
  loadProjectFailed: "\u65E0\u6CD5\u8BFB\u53D6\u9879\u76EE",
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
  autoDetect: "\u81EA\u52A8\u8BC6\u522B",
  pinFile: (name) => `\u56FA\u5B9A\u4E3A ${name}`,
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
  show: "\u663E\u793A",
  categoryBreakdown: "\u5206\u7C7B\u660E\u7EC6",
  sectionCounts: "\u5206\u8282\u7EDF\u8BA1",
  countingFailed: "\u7EDF\u8BA1\u5931\u8D25",
  englishWords: "\u82F1\u6587\u5355\u8BCD",
  chineseCharacters: "\u4E2D\u6587\u5B57\u7B26",
  noSelection: "\u8BF7\u5148\u5728\u6E90\u7801\u4E2D\u9009\u4E2D\u6587\u5B57\u3002",
  selectionTooLarge: "\u9009\u533A\u8FC7\u5927\uFF0C\u8BF7\u7F29\u5C0F\u9009\u533A\u6216\u7EDF\u8BA1\u5F53\u524D\u6587\u4EF6\u3002",
  untitled: "\uFF08\u65E0\u6807\u9898\uFF09",
  note: "\u63D0\u793A",
  texcountReference: "TeXcount \u53C2\u8003\u503C",
  texcountReferenceValue: (count) => `${count}\uFF08\u6309 TeXcount \u9ED8\u8BA4\u89C4\u5219\u7EDF\u8BA1\uFF09`,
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
  return isChinese(locale) ? CHINESE_MESSAGES : ENGLISH_MESSAGES;
}

// plugin/src/sidebar-model.ts
var AUTO_MAIN_VALUE = "@auto";
function basename(file) {
  const index = file.lastIndexOf("/");
  return index === -1 ? file : file.slice(index + 1);
}
function mainOptions(state, locale) {
  const messages = panelMessages(locale);
  const paths = new Set(state.mainFiles.map((candidate) => candidate.file));
  if (state.config.main) paths.add(state.config.main);
  if (state.mainFile) paths.add(state.mainFile);
  const counts = /* @__PURE__ */ new Map();
  for (const file of paths) {
    const base = basename(file);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const nameOf = (file) => {
    const base = basename(file);
    return (counts.get(base) ?? 0) > 1 ? file : base;
  };
  const detected = state.config.main === null ? state.mainFile : null;
  return [
    { value: AUTO_MAIN_VALUE, label: detected ? nameOf(detected) : messages.autoDetect },
    ...Array.from(paths, (file) => ({
      value: file,
      label: detected === file ? messages.pinFile(nameOf(file)) : nameOf(file)
    }))
  ];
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
var openAtom = atom("texpane.wordCount.open", false);
var settingsOpenAtom = atom("texpane.wordCount.settings", false);
var reportAtom = atom(null);
var busyAtom = atom(false);
var errorAtom = atom(null);
var prefsAtom = atom("texpane.wordCount.prefs", defaultPrefs(), {
  persist: "workspace",
  version: 1
});
function setWordWorkspace(id) {
  if (read(workspaceAtom) === id) return;
  cancelPending();
  ++requestSeq;
  set(workspaceAtom, id);
  set(reportAtom, null);
  set(errorAtom, null);
  set(busyAtom, false);
  lastFile = null;
  stale = false;
}
function resetWordCount() {
  cancelPending();
  ++requestSeq;
  set(workspaceAtom, null);
  set(reportAtom, null);
  set(errorAtom, null);
  set(busyAtom, false);
  set(openAtom, false);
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
  if (!ws) return;
  const seq = ++requestSeq;
  set(busyAtom, true);
  set(errorAtom, null);
  try {
    const input = refresh ? { workspaceId: ws, scope, refresh: true } : { workspaceId: ws, scope };
    const report = await plugin.request("texpane.wordCount", input);
    if (seq !== requestSeq) return;
    if (read(workspaceAtom) !== ws || currentPrefs().scope !== scope) return;
    set(reportAtom, { workspaceId: ws, scope, report });
    set(busyAtom, false);
    stale = false;
  } catch (err) {
    if (seq !== requestSeq) return;
    if (read(workspaceAtom) !== ws || currentPrefs().scope !== scope) return;
    set(busyAtom, false);
    set(reportAtom, null);
    set(errorAtom, describeError(err));
    stale = true;
  }
}
function scheduleLoad() {
  if (!read(openAtom) || !panelVisible()) {
    stale = true;
    return;
  }
  if (wordTimer) clearTimeout(wordTimer);
  wordTimer = setTimeout(() => {
    wordTimer = null;
    if (!read(openAtom) || !panelVisible()) {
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
  set(openAtom, open);
  if (!open) {
    cancelPending();
    return;
  }
  const ws = read(workspaceAtom);
  if (!ws) return;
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
    set(reportAtom, null);
    set(errorAtom, null);
    set(busyAtom, false);
    stale = false;
    if (read(openAtom) && panelVisible()) void loadReport(next.scope, false);
    else if (read(openAtom)) stale = true;
  }
}
function setupWordCount(ctx) {
  visibleReader = () => read(ctx.visible);
  ctx.subscriptions.push(
    plugin.on("texpane.stateChanged", (event) => {
      if (!read(workspaceAtom) || event.workspaceId !== read(workspaceAtom)) return;
      stale = true;
      if (read(openAtom) && panelVisible()) scheduleLoad();
    })
  );
  ctx.subscriptions.push(
    plugin.on("texpane.editorLocation", (event) => {
      if (!read(workspaceAtom) || event.workspaceId !== read(workspaceAtom)) return;
      const scope = currentPrefs().scope;
      if (scope === "project") return;
      if (scope === "file") {
        if (event.file === lastFile) return;
        lastFile = event.file;
        stale = true;
        if (read(openAtom) && panelVisible()) scheduleLoad();
        return;
      }
      stale = true;
      if (read(openAtom) && panelVisible()) scheduleLoad();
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
function revealSection(workspaceId2, file, line) {
  const seq = requestSeq;
  void (async () => {
    try {
      const result = await plugin.request("texpane.reveal", {
        workspaceId: workspaceId2,
        file,
        line: line || 1,
        column: null
      });
      if (result?.error) throw new Error(result.error);
    } catch (err) {
      if (seq === requestSeq && read(workspaceAtom) === workspaceId2) {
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
  const open = read(openAtom);
  const prefs = normalizePrefs(read(prefsAtom));
  const cached = read(reportAtom);
  const busy = read(busyAtom);
  const error = read(errorAtom);
  const settingsOpen = read(settingsOpenAtom);
  const current = cached && workspaceId2 && cached.workspaceId === workspaceId2 && cached.scope === prefs.scope ? cached : null;
  const report = current?.report ?? null;
  const tally = tallyStats(report?.stats, prefs, env.locale);
  const title = current && !open ? m.wordCountWithSummary(summaryText(tally, env.locale)) : m.wordCount;
  const notice = error ? selectionNotice(error, prefs.scope, m) : null;
  const updatePrefs = (patch) => {
    changePrefs({ ...prefs, ...patch });
  };
  const toggleCategory = (category, checked) => {
    changePrefs({ ...prefs, categories: { ...prefs.categories, [category]: checked } });
  };
  return /* @__PURE__ */ jsx(Collapsible, { title, open, onChange: (value) => openChanged(value), children: open && /* @__PURE__ */ jsxs(Stack, { gap: "md", children: [
    /* @__PURE__ */ jsxs(Row, { gap: "sm", align: "center", justify: "between", children: [
      /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: scopeOptionsList.find((item) => item.value === prefs.scope)?.label }),
      /* @__PURE__ */ jsxs(Row, { gap: "xs", align: "center", children: [
        busy && /* @__PURE__ */ jsx(Spinner, { label: m.counting, labelHidden: true }),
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
        /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: m.show }),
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
      /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
        /* @__PURE__ */ jsxs(Row, { gap: "lg", wrap: true, children: [
          /* @__PURE__ */ jsxs(Row, { gap: "xs", align: "center", children: [
            /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: m.englishWords }),
            /* @__PURE__ */ jsx(Text, { weight: "semibold", children: String(tally.en) })
          ] }),
          /* @__PURE__ */ jsxs(Row, { gap: "xs", align: "center", children: [
            /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: m.chineseCharacters }),
            /* @__PURE__ */ jsx(Text, { weight: "semibold", children: String(tally.zh) })
          ] })
        ] }),
        /* @__PURE__ */ jsx(Row, { gap: "md", wrap: true, children: tally.units.map((unit) => /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: unitText(unit) }, unit.label)) })
      ] }),
      prefs.showBreakdown && /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
        /* @__PURE__ */ jsx(Text, { size: "sm", weight: "medium", children: m.categoryBreakdown }),
        CATEGORIES.filter((category) => prefs.categories[category]).map((category) => /* @__PURE__ */ jsxs(Row, { justify: "between", gap: "sm", children: [
          /* @__PURE__ */ jsx(Text, { size: "sm", children: m.categoryLabels[category] }),
          /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: categoryValue(category, report.stats, env.locale) })
        ] }, category))
      ] }),
      prefs.showSections && report.sections.length > 0 && /* @__PURE__ */ jsxs(Stack, { gap: "xs", children: [
        /* @__PURE__ */ jsx(Text, { size: "sm", weight: "medium", children: m.sectionCounts }),
        /* @__PURE__ */ jsx(List, { children: report.sections.map((section, idx) => {
          const part = tallyStats(section.stats, prefs, env.locale);
          return /* @__PURE__ */ jsx(
            ListItem,
            {
              title: section.title || m.untitled,
              description: summaryText(part, env.locale),
              onPress: () => {
                if (workspaceId2) revealSection(workspaceId2, section.file, section.line);
              }
            },
            `${section.file}:${section.line}:${idx}`
          );
        }) })
      ] }),
      report.notices.length > 0 && /* @__PURE__ */ jsx(Callout, { tone: "neutral", title: m.note, children: /* @__PURE__ */ jsx(Stack, { gap: "xs", children: report.notices.map((notice2, idx) => /* @__PURE__ */ jsx(Text, { size: "sm", children: notice2 }, idx)) }) }),
      prefs.scope !== "selection" && typeof report.texcount === "number" && /* @__PURE__ */ jsx(Collapsible, { title: m.texcountReference, defaultOpen: false, children: /* @__PURE__ */ jsx(Text, { size: "sm", muted: true, children: m.texcountReferenceValue(report.texcount) }) })
    ] })
  ] }) });
}

// plugin/src/panel.tsx
import { jsx as jsx2, jsxs as jsxs2 } from "orca/jsx-runtime";
var locationAtom = atom2(null);
var outlineOpenAtom = atom2(true);
var diagnosticsAtom = atom2(null);
var stateAtom = atom2(null);
var errorAtom2 = atom2(null);
var busyAtom2 = atom2(null);
var refreshTimer = null;
function describeError2(err) {
  if (err && typeof err === "object") {
    const e = err;
    if (e.message) return e.message;
    if (e.code) return e.code;
  }
  return String(err);
}
var workspaceId = null;
var generation = 0;
var refreshId = 0;
async function requestState(name, input = {}) {
  if (!workspaceId) throw new Error(panelMessages(env2.locale).openWorkspaceFirst);
  return plugin2.request(name, { ...input, workspaceId });
}
async function refreshState() {
  const id = ++refreshId;
  try {
    const next = await plugin2.request(
      "texpane.getState",
      workspaceId ? { workspaceId } : {}
    );
    if (id !== refreshId) return;
    if (workspaceId !== next.workspaceId) set2(locationAtom, next.editorLocation ?? null);
    workspaceId = next.workspaceId;
    setWordWorkspace(next.workspaceId);
    set2(stateAtom, next);
    set2(errorAtom2, null);
  } catch (err) {
    if (id !== refreshId) return;
    workspaceId = null;
    setWordWorkspace(null);
    set2(stateAtom, null);
    set2(errorAtom2, describeError2(err));
  }
}
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshState();
  }, 140);
}
async function runAction(label, action) {
  const version = generation;
  ++refreshId;
  set2(busyAtom2, label);
  set2(errorAtom2, null);
  try {
    const next = await action();
    if (version === generation && next) set2(stateAtom, next);
  } catch (err) {
    if (version === generation) set2(errorAtom2, describeError2(err));
  } finally {
    if (version === generation) set2(busyAtom2, null);
  }
}
function updateConfig(patch) {
  return runAction("config", () => requestState("texpane.updateConfig", patch));
}
function compile() {
  return runAction("compile", () => requestState("texpane.compile"));
}
function stop() {
  return runAction("stop", () => requestState("texpane.stop"));
}
async function reveal(file, line, column) {
  const version = generation;
  try {
    if (!workspaceId) return;
    const result = await plugin2.request("texpane.reveal", {
      workspaceId,
      file,
      line: line ?? 1,
      column: column ?? null
    });
    if (result.error) throw new Error(result.error);
  } catch (err) {
    if (version === generation) set2(errorAtom2, describeError2(err));
  }
}
function setup(ctx) {
  ctx.subscriptions.push(
    plugin2.on("texpane.stateChanged", (event) => {
      if (workspaceId && event.workspaceId === workspaceId) scheduleRefresh();
    })
  );
  ctx.subscriptions.push(
    plugin2.on("texpane.editorLocation", (event) => {
      if (workspaceId && event.workspaceId === workspaceId) {
        set2(locationAtom, { file: event.file, line: event.line });
      }
    })
  );
  ctx.subscriptions.push(
    on("workspace.changed", () => {
      ++generation;
      ++refreshId;
      workspaceId = null;
      set2(stateAtom, null);
      set2(locationAtom, null);
      set2(diagnosticsAtom, null);
      set2(outlineOpenAtom, true);
      set2(busyAtom2, null);
      set2(errorAtom2, null);
      resetWordCount();
      scheduleRefresh();
    })
  );
  setupWordCount(ctx);
  ctx.subscriptions.push({
    dispose() {
      ++generation;
      ++refreshId;
      workspaceId = null;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
    }
  });
  void refreshState();
}
function Panel() {
  const m = panelMessages(env2.locale);
  const state = read2(stateAtom);
  const error = read2(errorAtom2);
  const busy = read2(busyAtom2);
  const disabled = busy !== null;
  if (!state) {
    return /* @__PURE__ */ jsxs2(Stack2, { gap: "sm", children: [
      /* @__PURE__ */ jsx2(Heading, { level: 2, children: "TeXPane" }),
      error ? /* @__PURE__ */ jsx2(Callout2, { tone: "danger", title: m.loadProjectFailed, children: error }) : /* @__PURE__ */ jsx2(Spinner2, { label: m.loadingProject }),
      error && /* @__PURE__ */ jsx2(Row2, { gap: "xs", children: /* @__PURE__ */ jsx2(Button, { size: "sm", variant: "outline", icon: "refresh", onPress: () => void refreshState(), children: m.retry }) })
    ] });
  }
  const c = state.compile;
  const canStop = c.running || c.queued;
  const canStart = state.trusted && state.mainFile && state.config.compileMode === "manual";
  const cursor = read2(locationAtom);
  const outline = state.outline;
  const selected = cursor ? currentSection(outline, cursor.file, cursor.line) : void 0;
  const tree = outlineTree(outline);
  const jump = ({ key }) => {
    const item = outline[Number(key)];
    if (!item) return;
    set2(locationAtom, { file: item.file, line: item.line });
    void reveal(item.file, item.line);
  };
  const diagnostics = c.diagnostics;
  const summary = c.status === "error" && !diagnostics.some((d) => d.severity === "error") ? c.errorSummary || m.compileFailed : null;
  const count = diagnostics.length + (summary ? 1 : 0);
  const disclosure = read2(diagnosticsAtom);
  const open = disclosure && disclosure.run === c.runCount ? disclosure.open : Boolean(summary) || diagnostics.some((d) => d.severity === "error");
  return /* @__PURE__ */ jsxs2(Stack2, { gap: "md", children: [
    /* @__PURE__ */ jsxs2(Row2, { justify: "between", align: "center", gap: "sm", children: [
      /* @__PURE__ */ jsx2(Heading, { level: 2, children: "TeXPane" }),
      /* @__PURE__ */ jsxs2(Row2, { gap: "sm", align: "center", children: [
        (canStop || canStart) && /* @__PURE__ */ jsx2(
          IconButton2,
          {
            size: "sm",
            variant: "ghost",
            label: canStop ? m.stopCompile : m.compile,
            tooltip: canStop ? m.stopCompile : m.compileMainFile,
            icon: canStop ? "stop" : "play",
            disabled,
            onPress: () => void (canStop ? stop() : compile())
          }
        ),
        /* @__PURE__ */ jsx2(
          Switch,
          {
            label: m.enableCompile,
            checked: state.trusted,
            disabled,
            onChange: (trusted) => void updateConfig({ trusted })
          }
        )
      ] })
    ] }),
    error && /* @__PURE__ */ jsx2(Callout2, { tone: "danger", title: m.actionFailed, children: error }),
    /* @__PURE__ */ jsx2(
      Select2,
      {
        label: m.mainFile,
        value: state.config.main ?? AUTO_MAIN_VALUE,
        options: mainOptions(state, env2.locale),
        disabled,
        onChange: (value) => void updateConfig({ main: value === AUTO_MAIN_VALUE ? null : value })
      }
    ),
    /* @__PURE__ */ jsxs2(Grid2, { columns: 2, gap: "md", children: [
      /* @__PURE__ */ jsx2(
        Select2,
        {
          label: m.engine,
          value: state.config.engine,
          options: [
            { value: "pdflatex", label: "pdfLaTeX" },
            { value: "xelatex", label: "XeLaTeX" },
            { value: "lualatex", label: "LuaLaTeX" }
          ],
          disabled,
          onChange: (value) => void updateConfig({ engine: value })
        }
      ),
      /* @__PURE__ */ jsx2(
        Select2,
        {
          label: m.compileTiming,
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
    ] }),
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
            selected: selected ?? "",
            defaultExpanded: outline.flatMap(
              (item, i) => (outline[i + 1]?.level ?? item.level) > item.level ? [String(i)] : []
            ),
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
  ] });
}
export {
  Panel as default,
  setup
};
