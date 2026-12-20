import * as vscode from 'vscode';
import {
  wordCategories,
  type ProjectState,
  type WordCategory,
  type WordReport,
  type WordScope
} from '@texpane/core';
import { selectionInfo } from '../../packages/core/src/word-selection.js';
import type { ConfigMemento } from './config-store.js';
import type { HostMessages } from './localization.js';
import { OUTLINE_OPEN_COMMAND } from './outline.js';
import type { ProjectEntry } from './project.js';
import { SidebarTree, group, row } from './sidebar-tree.js';
import { DEFAULT_PROSE_CATEGORIES, tallyStats } from './wordcount.js';
import { projectRelativePathForDocument } from './workspace.js';

const KEY = 'texpane.wordView.v1';

/** Only count for an expanded, visible view. Cursor motion never reads the document in project or file scope. */
export class WordView implements vscode.Disposable {
  private readonly tree = new SidebarTree('texpane.wordCountView');
  private readonly subscriptions: vscode.Disposable[] = [];
  private scope: WordScope = 'project';
  private categories: readonly WordCategory[] = DEFAULT_PROSE_CATEGORIES;
  private entry?: ProjectEntry;
  private state?: ProjectState;
  private report?: WordReport;
  private notice?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private sequence = 0;
  private dirty = true;
  private disposed = false;
  private sourceKey = '';

  constructor(
    private readonly m: HostMessages,
    private readonly storage?: ConfigMemento
  ) {
    const prefs = storage?.get<{ scope?: WordScope; categories?: WordCategory[] }>(KEY);
    if (prefs?.scope === 'file' || prefs?.scope === 'selection') this.scope = prefs.scope;
    if (Array.isArray(prefs?.categories))
      this.categories = wordCategories.filter(key => prefs.categories!.includes(key));
    this.subscriptions.push(
      this.tree.view.onDidChangeVisibility(({ visible }) => {
        if (visible) {
          this.updateEditor();
          if (this.dirty) this.schedule(0);
        } else this.cancel();
        this.updateSummary();
      }),
      vscode.window.onDidChangeTextEditorSelection(e => {
        if (this.scope === 'selection' && e.textEditor === vscode.window.activeTextEditor) this.updateEditor();
      }),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (this.scope === 'selection' && e.document === vscode.window.activeTextEditor?.document)
          this.updateEditor();
      })
    );
  }

  private cancel(): void {
    ++this.sequence;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private editor(): vscode.TextEditor | undefined {
    const editor = vscode.window.activeTextEditor;
    return editor &&
      this.entry?.containsUri(editor.document.uri) &&
      editor.document.uri.fsPath.toLowerCase().endsWith('.tex')
      ? editor
      : undefined;
  }

  private updateEditor(): void {
    if (this.scope === 'project') return;
    const editor = this.editor();
    let key = editor?.document.uri.toString() ?? '';
    if (editor && this.scope === 'selection' && !editor.selection.isEmpty) {
      const { start, end } = editor.selection;
      key += ':' + [editor.document.version, start.line, start.character, end.line, end.character].join(':');
    }
    if (key === this.sourceKey) return;
    this.sourceKey = key;
    this.schedule(240);
  }

  update(entry: ProjectEntry | undefined, state: ProjectState | undefined): void {
    const previous = this.state;
    this.state = state;
    if (this.entry !== entry) {
      this.entry = entry;
      this.reset();
      return;
    }
    this.updateEditor();
    if (!state || this.scope === 'selection') return;
    if (
      previous?.wordSourceRevision !== state.wordSourceRevision ||
      previous?.mainFile !== state.mainFile ||
      (this.report?.usesBibliography && this.bibliography(previous) !== this.bibliography(state))
    )
      this.schedule(320);
  }

  private bibliography(state?: ProjectState): string | undefined {
    const pdf = state?.pdf;
    if (
      !state ||
      !pdf ||
      pdf.stale ||
      state.compile.running ||
      pdf.engine !== state.config.engine ||
      pdf.mainFile !== state.mainFile
    )
      return;
    return pdf.rev;
  }

  private reset(): void {
    this.sourceKey = '';
    this.report = undefined;
    this.notice = undefined;
    this.updateEditor();
    this.render();
    this.schedule(0);
  }

  private schedule(delay: number): void {
    this.cancel();
    this.dirty = true;
    if (this.disposed || !this.entry || !this.tree.view.visible) {
      if (!this.disposed && this.tree.view.description) this.tree.view.description = undefined;
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.load(false);
    }, delay);
  }

  async load(refresh = true): Promise<void> {
    this.cancel();
    const entry = this.entry;
    this.dirty = true;
    if (!entry || this.disposed || !this.tree.view.visible) return;
    const seq = this.sequence;
    const scope = this.scope;
    const state = this.state;
    let report: WordReport | undefined;
    let notice: string | undefined;
    const m = this.m;
    try {
      if (scope === 'project') {
        if (!state?.mainFile) notice = m.noMain;
        else report = await entry.counter.count(undefined, refresh);
      } else {
        const editor = this.editor();
        const resolved =
          editor &&
          (await projectRelativePathForDocument(entry.rootReal, entry.primaryFolder, editor.document.uri, [
            '.tex'
          ]));
        if (this.sequence !== seq || entry.isDisposed) return;
        if (!editor || !resolved || !state?.sourceFiles.includes(resolved.rel)) notice = m.openTexFileFirst;
        else if (scope === 'file') report = await entry.counter.count(resolved.rel, refresh);
        else {
          const { document, selection } = editor;
          const result = selectionInfo({
            getSelectionRange: () => ({
              from: document.offsetAt(selection.start),
              to: document.offsetAt(selection.end)
            }),
            getSelectedText: () => document.getText(selection)
          });
          if (result.selection) report = { stats: result.selection, sections: [], notices: [] };
          else notice = result.selectionTooLarge ? m.sidebar.oversizedSelection : m.sidebar.noSelection;
        }
      }
    } catch {
      notice = m.actionFailed;
    }
    if (this.disposed || this.sequence !== seq || entry.isDisposed) return;
    this.dirty = false;
    this.report = report;
    this.notice = notice;
    this.render();
    if (report?.usesBibliography && this.bibliography(state) !== this.bibliography(this.state)) this.schedule(320);
  }

  private scopeNames(): Record<WordScope, string> {
    return { project: this.m.scopeProject, file: this.m.scopeFile, selection: this.m.sidebar.selection };
  }

  async selectScope(): Promise<void> {
    const items = (['project', 'file', 'selection'] as const).map(value => ({
      label: this.scopeNames()[value],
      value,
      picked: this.scope === value
    }));
    const picked = await vscode.window.showQuickPick(items, { placeHolder: this.m.wordCountScopePlaceholder });
    if (!picked || this.disposed || this.scope === picked.value) return;
    this.scope = picked.value;
    this.reset();
    await this.save();
  }

  async selectCategories(): Promise<void> {
    const items = wordCategories.map(value => ({
      label: this.m.categoryLabels[value],
      value,
      picked: this.categories.includes(value)
    }));
    const picked = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      placeHolder: this.m.sidebar.categoryPicker
    });
    if (!picked || this.disposed) return;
    this.categories = picked.map(item => item.value);
    this.render();
    await this.save();
  }

  private async save(): Promise<void> {
    await this.storage?.update(KEY, { scope: this.scope, categories: this.categories });
  }

  private updateSummary(): void {
    const report = this.report;
    if (!report || this.tree.view.visible || this.dirty) {
      this.tree.view.description = undefined;
      return;
    }
    const tally = tallyStats(report.stats, this.m, this.categories);
    this.tree.view.description = this.m.wordCountSummary(tally.en, tally.zh);
  }

  private render(): void {
    this.updateSummary();
    const m = this.m;
    const t = m.sidebar;
    const { entry, report, categories } = this;
    const rows = [
      row('scope', t.scope, this.scopeNames()[this.scope], 'list-selection', 'texpane.selectWordScope')
    ];
    if (!entry) {
      this.tree.replace([]);
      return;
    }
    if (!report) rows.push(row('message', this.notice ?? t.counting));
    else {
      const tally = tallyStats(report.stats, m, categories);
      rows.push(row('en', t.wordTotal, String(tally.en)), row('zh', t.charTotal, String(tally.zh)));
      rows.push(
        group('categories', t.categories, () => [
          ...categories.map(key => {
            const count = report.stats.words[key];
            return row(
              'cat-' + key,
              m.categoryLabels[key],
              key === 'math' || key === 'citations' ? m.unitValue(count.en) : m.proseValue(count.en, count.zh)
            );
          }),
          ...tally.units.map((unit, i) => row('unit-' + i, unit.label, m.unitValue(unit.count)))
        ])
      );
      if (report.sections.length)
        rows.push(
          group('sections', t.sections, () =>
            report.sections.map((section, i) => {
              const part = tallyStats(section.stats, m, categories);
              return row(
                'section-' + i,
                section.title || t.untitled,
                m.wordCountSummary(part.en, part.zh),
                undefined,
                OUTLINE_OPEN_COMMAND,
                [{ projectKey: entry.key, file: section.file, line: section.line }]
              );
            })
          )
        );
      if (report.notices.length)
        rows.push(
          group('notes', m.unitLabels.notices, () =>
            report.notices.map((note, i) => row('note-' + i, m.translateNotice(note)))
          )
        );
    }
    this.tree.replace(rows);
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    for (const d of this.subscriptions) d.dispose();
    this.tree.dispose();
  }
}
