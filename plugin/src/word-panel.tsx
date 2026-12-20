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
  Text,
  type PanelContext
} from 'orca';
import type { WordCategory, WordReport, WordScope, WordStats } from '../../packages/core/src/word-count-types.js';
import type { PluginState } from './protocol.js';
import { panelMessages, type PanelMessages } from './panel-messages.js';
import { acceptsEditorLocation, isSelectionChangeError } from './sidebar-model.js';

const CATEGORIES: readonly WordCategory[] = [
  'body',
  'abstract',
  'title',
  'headings',
  'captions',
  'tables',
  'footnotes',
  'appendix',
  'citations',
  'references',
  'math'
];

/** Categories stored in the `en` slot but counted as units, never as English words. */
const UNIT_CATEGORIES: ReadonlySet<WordCategory> = new Set(['citations', 'math']);

export interface WordPrefs {
  scope: WordScope;
  categories: Record<WordCategory, boolean>;
  showBreakdown: boolean;
  showSections: boolean;
}

function defaultPrefs(): WordPrefs {
  return {
    scope: 'project',
    categories: Object.fromEntries(
      CATEGORIES.map(category => [category, category === 'body' || category === 'abstract'])
    ) as Record<WordCategory, boolean>,
    showBreakdown: true,
    showSections: true
  };
}

function normalizePrefs(raw: unknown): WordPrefs {
  const base = defaultPrefs();
  if (!raw || typeof raw !== 'object') return base;
  const value = raw as Partial<WordPrefs>;
  base.scope =
    value.scope === 'project' || value.scope === 'file' || value.scope === 'selection' ? value.scope : base.scope;
  if (value.categories && typeof value.categories === 'object') {
    for (const category of CATEGORIES) {
      const flag = (value.categories as Record<string, unknown>)[category];
      if (typeof flag === 'boolean') base.categories[category] = flag;
    }
  }
  if (typeof value.showBreakdown === 'boolean') base.showBreakdown = value.showBreakdown;
  if (typeof value.showSections === 'boolean') base.showSections = value.showSections;
  return base;
}

export interface Tally {
  en: number;
  zh: number;
  units: { label: string; count: number }[];
}

function emptyTally(): Tally {
  return { en: 0, zh: 0, units: [] };
}

/**
 * Totals for the chosen categories. Prose categories produce separate English word and
 * Chinese character counts; citation and math records stay separate units even
 * though their serialized counts live in `en`.
 */
function tallyStats(
  stats: WordStats | null | undefined,
  prefs: Pick<WordPrefs, 'categories'>,
  locale?: string
): Tally {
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
  const units: { label: string; count: number }[] = [];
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

function summaryText(tally: Tally, locale?: string): string {
  return panelMessages(locale).summary(tally.en, tally.zh);
}

function categoryValue(category: WordCategory, stats: WordStats, locale?: string): string {
  const record = stats.words[category];
  if (!record) return '0';
  const messages = panelMessages(locale);
  if (category === 'citations' || category === 'math') return messages.unitValue(record.en);
  return messages.proseValue(record.en, record.zh);
}

function unitText(unit: { label: string; count: number }): string {
  return `${unit.label} ${unit.count}`;
}

interface CachedReport {
  workspaceId: string;
  scope: WordScope;
  report: WordReport;
}

const workspaceAtom = atom<string | null>(null);
/** Selection generation the counts belong to; null until a project is selected. */
const generationAtom = atom<number | null>(null);
export const wordOpenAtom = atom('texpane.wordCount.open', false, { persist: 'workspace', version: 1 });
const settingsOpenAtom = atom('texpane.wordCount.settings', false);
const reportAtom = atom<CachedReport | null>(null);
const notesOpenAtom = atom(false);
const breakdownOpenAtom = atom(false);
const sectionsOpenAtom = atom(false);
let wordInputs: { revision: number | undefined; main: string | null; bibliography: string | null } | null = null;
const busyAtom = atom(false);
const errorAtom = atom<WordPanelError | null>(null);
const prefsAtom = atom<WordPrefs>('texpane.wordCount.prefs', defaultPrefs(), {
  persist: 'workspace',
  version: 1
});

function clearReport(): void {
  set(reportAtom, null);
  set(notesOpenAtom, false);
}

/**
 * Project changes drop cached counts. Within one project, follow saved sources and
 * the active report's dependencies, ignoring unrelated build and status updates.
 */
export function setWordScope(id: string, state: PluginState): void {
  const nextGeneration = state.selection.directory === null ? null : state.selection.generation;
  const previous = wordInputs;
  const pdf = state.pdf;
  const bibliography =
    pdf &&
    !pdf.stale &&
    !state.compile.running &&
    pdf.mainFile === state.mainFile &&
    pdf.engine === state.config.engine
      ? `${pdf.mainFile}:${pdf.engine}:${pdf.rev}:${pdf.builtAt}`
      : null;
  wordInputs = { revision: state.wordSourceRevision, main: state.mainFile, bibliography };
  if (read(workspaceAtom) === id && read(generationAtom) === nextGeneration) {
    const scope = currentPrefs().scope;
    if (nextGeneration === null || scope === 'selection') return;
    const projectChanged =
      scope === 'project' &&
      (previous?.main !== state.mainFile ||
        (read(reportAtom)?.report.usesBibliography && previous?.bibliography !== bibliography));
    // Hosts without a source revision require a conservative recount.
    if (
      projectChanged ||
      state.wordSourceRevision === undefined ||
      previous?.revision !== state.wordSourceRevision
    ) {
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

/**
 * Reloads a report that became stale while the panel tab was hidden. The component reads
 * `ctx.visible`, so Orca rerenders it when the tab is shown again and the panel calls this on
 * that transition instead of waiting for another worker event.
 */
export function notifyWordCountVisible(): void {
  if (!visibleReader || !panelVisible()) return;
  if (!read(wordOpenAtom) || !stale) return;
  if (!read(workspaceAtom) || read(generationAtom) === null) return;
  cancelPending();
  void loadReport(currentPrefs().scope, false);
}

/** Clears the cached report when the workspace changes or the panel is disposed. */
export function resetWordCount(): void {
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

let requestSeq = 0;
let wordTimer: ReturnType<typeof setTimeout> | null = null;
let stale = false;
let lastFile: string | null = null;
let visibleReader: (() => boolean) | null = null;

function panelVisible(): boolean {
  if (!visibleReader) return true;
  try {
    return visibleReader();
  } catch {
    return true;
  }
}

function cancelPending(): void {
  if (wordTimer) {
    clearTimeout(wordTimer);
    wordTimer = null;
  }
}

function currentPrefs(): WordPrefs {
  return normalizePrefs(read(prefsAtom));
}

async function loadReport(scope: WordScope, refresh = false): Promise<void> {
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
      ...(refresh ? { refresh: true } : {})
    };
    const report = (await plugin.request('texpane.wordCount', input)) as WordReport;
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
    // A changed selection is reported by the panel's own state refresh; never flash it as a failure.
    if (!isSelectionChangeError(err)) set(errorAtom, describeError(err));
  }
}

function scheduleLoad(): void {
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
    // Ordinary edits and cursor changes use the worker's cached recount.
    void loadReport(currentPrefs().scope, false);
  }, 360);
}

interface WordPanelError {
  message: string;
  code?: string;
}

function describeError(err: unknown): WordPanelError {
  if (err && typeof err === 'object') {
    const e = err as { message?: string; code?: string };
    if (e.message) return { message: e.message, code: e.code };
    if (e.code) return { message: e.code, code: e.code };
  }
  return { message: String(err) };
}

/** Selection-scope errors that describe an empty or oversized selection rather than a failure. */
function selectionNotice(error: WordPanelError, scope: WordScope, messages: PanelMessages): string | null {
  if (scope !== 'selection') return null;
  if (error.code === 'no_selection') return messages.noSelection;
  if (error.code === 'selection_too_large') return messages.selectionTooLarge;
  return null;
}

function openChanged(open: boolean): void {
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
    // First open is lazy: fetch only now, when the section becomes visible.
    if (panelVisible()) void loadReport(prefs.scope, false);
    else stale = true;
  }
}

function changePrefs(next: WordPrefs): void {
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

export function setupWordCount(ctx: PanelContext): void {
  visibleReader = () => read(ctx.visible);
  ctx.subscriptions.push(
    plugin.on('texpane.editorLocation', event => {
      if (!acceptsEditorLocation(event, read(workspaceAtom), read(generationAtom))) return;
      const scope = currentPrefs().scope;
      if (scope === 'project') return;
      if (scope === 'file') {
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

function revealSection(workspaceId: string, selectionGeneration: number, file: string, line: number): void {
  const seq = requestSeq;
  void (async () => {
    try {
      const result = await plugin.request('texpane.reveal', {
        workspaceId,
        generation: selectionGeneration,
        file,
        line: line || 1,
        column: null
      });
      if (result?.error) throw new Error(result.error);
    } catch (err) {
      if (seq === requestSeq && read(workspaceAtom) === workspaceId && !isSelectionChangeError(err)) {
        set(errorAtom, describeError(err));
      }
    }
  })();
}

function scopeOptions(messages: PanelMessages): { value: WordScope; label: string }[] {
  return [
    { value: 'project', label: messages.scopeProject },
    { value: 'file', label: messages.scopeFile },
    { value: 'selection', label: messages.scopeSelection }
  ];
}

export function WordCountSection() {
  const m = panelMessages(env.locale);
  const scopeOptionsList = scopeOptions(m);
  const workspaceId = read(workspaceAtom);
  const selectionGeneration = read(generationAtom);
  const open = read(wordOpenAtom);
  const prefs = normalizePrefs(read(prefsAtom));
  const cached = read(reportAtom);
  const busy = read(busyAtom);
  const error = read(errorAtom);
  const settingsOpen = read(settingsOpenAtom);
  const current =
    cached && workspaceId && cached.workspaceId === workspaceId && cached.scope === prefs.scope ? cached : null;
  const report = current?.report ?? null;
  const hasNotes = !!report?.notices.length;
  const notesOpen = hasNotes && read(notesOpenAtom);
  const breakdownOpen = read(breakdownOpenAtom);
  const sectionsOpen = read(sectionsOpenAtom);
  const notesLabel = notesOpen ? m.hideCountNotes : m.showCountNotes;
  const tally = tallyStats(report?.stats, prefs, env.locale);
  // The collapsed summary stays cached; expanded reports show labelled totals instead.
  const title = current && !open ? m.wordCountWithSummary(summaryText(tally, env.locale)) : m.wordCount;
  const notice = error ? selectionNotice(error, prefs.scope, m) : null;

  const updatePrefs = (patch: Partial<WordPrefs>) => {
    changePrefs({ ...prefs, ...patch });
  };
  const toggleCategory = (category: WordCategory, checked: boolean) => {
    changePrefs({ ...prefs, categories: { ...prefs.categories, [category]: checked } });
  };

  return (
    <Collapsible title={title} open={open} onChange={(value: boolean) => openChanged(value)}>
      {open && (
        <Stack gap="sm">
          <Row gap="sm" align="center" justify={prefs.scope === 'project' ? 'end' : 'between'}>
            {prefs.scope !== 'project' && (
              <Text size="sm" muted>
                {scopeOptionsList.find(item => item.value === prefs.scope)?.label}
              </Text>
            )}
            <Row gap="xs" align="center">
              {busy && report && <Spinner label={m.counting} labelHidden />}
              {hasNotes && (
                <IconButton
                  icon="info"
                  label={notesLabel}
                  tooltip={notesLabel}
                  size="sm"
                  variant="ghost"
                  onPress={() => set(notesOpenAtom, !notesOpen)}
                />
              )}
              <IconButton
                label={m.refresh}
                tooltip={m.refreshCount}
                size="sm"
                variant="ghost"
                icon="refresh"
                disabled={busy}
                onPress={() => {
                  cancelPending();
                  if (panelVisible()) void loadReport(prefs.scope, true);
                }}
              />
              <IconButton
                size="sm"
                variant="ghost"
                icon="settings"
                label={settingsOpen ? m.hideCountSettings : m.countSettings}
                tooltip={settingsOpen ? m.hideCountSettings : m.countSettings}
                onPress={() => set(settingsOpenAtom, !settingsOpen)}
              />
            </Row>
          </Row>

          {notesOpen && report && (
            <Stack gap="xs">
              {report.notices.map((note, idx) => (
                <Text key={idx} size="sm" muted>
                  {m.countNotice(note)}
                </Text>
              ))}
            </Stack>
          )}

          {settingsOpen && (
            <Stack gap="md">
              <Select
                label={m.countScope}
                value={prefs.scope}
                options={scopeOptionsList}
                onChange={(value: string) => updatePrefs({ scope: value as WordScope })}
              />
              <Stack gap="sm">
                <Text size="sm" muted>
                  {m.includedCategories}
                </Text>
                <Grid columns={2} gap="sm">
                  {CATEGORIES.map(category => (
                    <Checkbox
                      key={category}
                      label={m.categoryLabels[category]}
                      checked={prefs.categories[category]}
                      onChange={(checked: boolean) => toggleCategory(category, checked)}
                    />
                  ))}
                </Grid>
              </Stack>
              <Stack gap="sm">
                <Checkbox
                  label={m.categoryBreakdown}
                  checked={prefs.showBreakdown}
                  onChange={(checked: boolean) => updatePrefs({ showBreakdown: checked })}
                />
                <Checkbox
                  label={m.sectionCounts}
                  checked={prefs.showSections}
                  onChange={(checked: boolean) => updatePrefs({ showSections: checked })}
                />
              </Stack>
            </Stack>
          )}

          {error &&
            (notice !== null ? (
              <Text size="sm" muted>
                {notice}
              </Text>
            ) : (
              <Callout tone="danger" title={m.countingFailed}>
                {error.message}
              </Callout>
            ))}

          {!report && busy && <Spinner label={m.counting} />}

          {report && (
            <Stack gap="md">
              <Stack gap="sm">
                <Grid columns={2} gap="sm">
                  <Stack gap="xs">
                    <Text weight="semibold">{String(tally.en)}</Text>
                    <Text size="sm" muted>
                      {m.englishWords}
                    </Text>
                  </Stack>
                  <Stack gap="xs">
                    <Text weight="semibold">{String(tally.zh)}</Text>
                    <Text size="sm" muted>
                      {m.chineseCharacters}
                    </Text>
                  </Stack>
                </Grid>
              </Stack>

              {prefs.showBreakdown && (
                <Collapsible
                  title={m.categoryBreakdown}
                  open={breakdownOpen}
                  onChange={(value: boolean) => set(breakdownOpenAtom, value)}
                >
                  {breakdownOpen && (
                    <Stack gap="xs">
                      <Grid columns={2} gap="xs">
                        {tally.units.map(unit => (
                          <Text key={unit.label} size="sm" muted>
                            {unitText(unit)}
                          </Text>
                        ))}
                      </Grid>
                      {CATEGORIES.filter(
                        category => prefs.categories[category] && !UNIT_CATEGORIES.has(category)
                      ).map(category => (
                        <Row key={category} justify="between" gap="sm">
                          <Text size="sm">{m.categoryLabels[category]}</Text>
                          <Text size="sm" muted>
                            {categoryValue(category, report.stats, env.locale)}
                          </Text>
                        </Row>
                      ))}
                    </Stack>
                  )}
                </Collapsible>
              )}

              {prefs.showSections && report.sections.length > 0 && (
                <Collapsible
                  title={m.sectionCounts}
                  open={sectionsOpen}
                  onChange={(value: boolean) => set(sectionsOpenAtom, value)}
                >
                  {sectionsOpen && (
                    <List>
                      {report.sections.map((section, idx) => {
                        const part = tallyStats(section.stats, prefs, env.locale);
                        return (
                          <ListItem
                            key={`${section.file}:${section.line}:${idx}`}
                            title={section.title || m.untitled}
                            description={summaryText(part, env.locale)}
                            onPress={() => {
                              if (workspaceId && selectionGeneration !== null) {
                                revealSection(workspaceId, selectionGeneration, section.file, section.line);
                              }
                            }}
                          />
                        );
                      })}
                    </List>
                  )}
                </Collapsible>
              )}
            </Stack>
          )}
        </Stack>
      )}
    </Collapsible>
  );
}
