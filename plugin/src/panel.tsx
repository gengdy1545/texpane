import {
  atom,
  Button,
  Callout,
  Collapsible,
  env,
  Grid,
  Heading,
  IconButton,
  List,
  ListItem,
  on,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Switch,
  Text,
  Tree,
  type PanelContext
} from 'orca';
import type { CompileMode, Engine, ProjectConfigPatch } from '@texpane/core';
import { panelMessages } from './panel-messages.js';
import type { EditorLocation, EditorLocationEvent, PluginState, StateWithEditorLocation } from './protocol.js';
import { AUTO_MAIN_VALUE, currentSection, mainOptions, outlineTree } from './sidebar-model.js';
import { WordCountSection, resetWordCount, setWordWorkspace, setupWordCount } from './word-panel.js';

const locationAtom = atom<EditorLocation | null>(null);
const outlineOpenAtom = atom(true);
const diagnosticsAtom = atom<{ run: number; open: boolean } | null>(null);
const stateAtom = atom<PluginState | null>(null);
const errorAtom = atom<string | null>(null);
const busyAtom = atom<string | null>(null);

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function describeError(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { message?: string; code?: string };
    if (e.message) return e.message;
    if (e.code) return e.code;
  }
  return String(err);
}

// Render and act on the same workspace even if focus changes during a request.
let workspaceId: string | null = null;
let generation = 0;
let refreshId = 0;
async function requestState(name: string, input: ProjectConfigPatch = {}): Promise<PluginState> {
  if (!workspaceId) throw new Error(panelMessages(env.locale).openWorkspaceFirst);
  return plugin.request(name, { ...input, workspaceId });
}

async function refreshState(): Promise<void> {
  const id = ++refreshId;
  try {
    const next: StateWithEditorLocation = await plugin.request(
      'texpane.getState',
      workspaceId ? { workspaceId } : {}
    );
    if (id !== refreshId) return;
    if (workspaceId !== next.workspaceId) set(locationAtom, next.editorLocation ?? null);
    workspaceId = next.workspaceId;
    setWordWorkspace(next.workspaceId);
    set(stateAtom, next);
    set(errorAtom, null);
  } catch (err) {
    if (id !== refreshId) return;
    workspaceId = null;
    setWordWorkspace(null);
    set(stateAtom, null);
    set(errorAtom, describeError(err));
  }
}

function scheduleRefresh(): void {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshState();
  }, 140);
}

async function runAction(label: string, action: () => Promise<PluginState | void>): Promise<void> {
  const version = generation;
  ++refreshId;
  set(busyAtom, label);
  set(errorAtom, null);
  try {
    const next = await action();
    if (version === generation && next) set(stateAtom, next);
  } catch (err) {
    if (version === generation) set(errorAtom, describeError(err));
  } finally {
    if (version === generation) set(busyAtom, null);
  }
}

function updateConfig(patch: ProjectConfigPatch): Promise<void> {
  return runAction('config', () => requestState('texpane.updateConfig', patch));
}

function compile(): Promise<void> {
  return runAction('compile', () => requestState('texpane.compile'));
}

function stop(): Promise<void> {
  return runAction('stop', () => requestState('texpane.stop'));
}

async function reveal(file: string | null, line: number | null, column?: number | null): Promise<void> {
  const version = generation;
  try {
    if (!workspaceId) return;
    const result = await plugin.request('texpane.reveal', {
      workspaceId,
      file,
      line: line ?? 1,
      column: column ?? null
    });
    if (result.error) throw new Error(result.error);
  } catch (err) {
    if (version === generation) set(errorAtom, describeError(err));
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('texpane.stateChanged', event => {
      if (workspaceId && event.workspaceId === workspaceId) scheduleRefresh();
    })
  );
  ctx.subscriptions.push(
    plugin.on('texpane.editorLocation', (event: EditorLocationEvent) => {
      if (workspaceId && event.workspaceId === workspaceId) {
        set(locationAtom, { file: event.file, line: event.line });
      }
    })
  );
  ctx.subscriptions.push(
    on('workspace.changed', () => {
      ++generation;
      ++refreshId;
      workspaceId = null;
      set(stateAtom, null);
      set(locationAtom, null);
      set(diagnosticsAtom, null);
      set(outlineOpenAtom, true);
      set(busyAtom, null);
      set(errorAtom, null);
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

export default function Panel() {
  const m = panelMessages(env.locale);
  const state = read(stateAtom);
  const error = read(errorAtom);
  const busy = read(busyAtom);
  const disabled = busy !== null;

  if (!state) {
    return (
      <Stack gap="sm">
        <Heading level={2}>TeXPane</Heading>
        {error ? (
          <Callout tone="danger" title={m.loadProjectFailed}>
            {error}
          </Callout>
        ) : (
          <Spinner label={m.loadingProject} />
        )}
        {error && (
          <Row gap="xs">
            <Button size="sm" variant="outline" icon="refresh" onPress={() => void refreshState()}>
              {m.retry}
            </Button>
          </Row>
        )}
      </Stack>
    );
  }

  const c = state.compile;
  const canStop = c.running || c.queued;
  const canStart = state.trusted && state.mainFile && state.config.compileMode === 'manual';
  const cursor = read(locationAtom);
  const outline = state.outline;
  const selected = cursor ? currentSection(outline, cursor.file, cursor.line) : undefined;
  const tree = outlineTree(outline);
  const jump = ({ key }: { key: string }) => {
    const item = outline[Number(key)];
    if (!item) return;
    set(locationAtom, { file: item.file, line: item.line });
    void reveal(item.file, item.line);
  };
  const diagnostics = c.diagnostics;
  const summary =
    c.status === 'error' && !diagnostics.some(d => d.severity === 'error')
      ? c.errorSummary || m.compileFailed
      : null;
  const count = diagnostics.length + (summary ? 1 : 0);
  const disclosure = read(diagnosticsAtom);
  const open =
    disclosure && disclosure.run === c.runCount
      ? disclosure.open
      : Boolean(summary) || diagnostics.some(d => d.severity === 'error');

  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="sm">
        <Heading level={2}>TeXPane</Heading>
        <Row gap="sm" align="center">
          {(canStop || canStart) && (
            <IconButton
              size="sm"
              variant="ghost"
              label={canStop ? m.stopCompile : m.compile}
              tooltip={canStop ? m.stopCompile : m.compileMainFile}
              icon={canStop ? 'stop' : 'play'}
              disabled={disabled}
              onPress={() => void (canStop ? stop() : compile())}
            />
          )}
          <Switch
            label={m.enableCompile}
            checked={state.trusted}
            disabled={disabled}
            onChange={(trusted: boolean) => void updateConfig({ trusted })}
          />
        </Row>
      </Row>

      {error && (
        <Callout tone="danger" title={m.actionFailed}>
          {error}
        </Callout>
      )}

      <Select
        label={m.mainFile}
        value={state.config.main ?? AUTO_MAIN_VALUE}
        options={mainOptions(state, env.locale)}
        disabled={disabled}
        onChange={(value: string) => void updateConfig({ main: value === AUTO_MAIN_VALUE ? null : value })}
      />
      <Grid columns={2} gap="md">
        <Select
          label={m.engine}
          value={state.config.engine}
          options={[
            { value: 'pdflatex', label: 'pdfLaTeX' },
            { value: 'xelatex', label: 'XeLaTeX' },
            { value: 'lualatex', label: 'LuaLaTeX' }
          ]}
          disabled={disabled}
          onChange={(value: string) => void updateConfig({ engine: value as Engine })}
        />
        <Select
          label={m.compileTiming}
          value={state.config.compileMode}
          options={[
            { value: 'on-save', label: m.compileModeOnSave },
            { value: 'auto', label: m.compileModeAuto },
            { value: 'manual', label: m.compileModeManual }
          ]}
          disabled={disabled}
          onChange={(value: string) => void updateConfig({ compileMode: value as CompileMode })}
        />
      </Grid>

      <Collapsible
        title={m.outline}
        disabled={!outline.length}
        open={outline.length > 0 && read(outlineOpenAtom)}
        onChange={(value: boolean) => set(outlineOpenAtom, value)}
      >
        {outline.length > 0 && (
          <Tree
            label={m.documentOutline}
            items={tree}
            selected={selected ?? ''}
            defaultExpanded={outline.flatMap((item, i) =>
              (outline[i + 1]?.level ?? item.level) > item.level ? [String(i)] : []
            )}
            maxHeight="lg"
            onSelect={jump}
            onAction={jump}
          />
        )}
      </Collapsible>

      <WordCountSection />

      <Collapsible
        title={m.diagnosticsTitle(count)}
        disabled={!count}
        open={count > 0 && open}
        onChange={(value: boolean) => set(diagnosticsAtom, { run: c.runCount, open: value })}
      >
        {count > 0 && (
          <List>
            {summary && <ListItem title={summary} icon="error" />}
            {diagnostics.map((d, idx) => (
              <ListItem
                key={`d-${idx}-${d.file ?? ''}-${d.line ?? 0}`}
                icon={d.severity === 'error' ? 'error' : 'warning'}
                onPress={
                  d.file?.toLowerCase().endsWith('.tex') ? () => void reveal(d.file, d.line, d.column) : undefined
                }
              >
                <Stack gap="xs">
                  <Text tone={d.severity === 'error' ? 'danger' : 'warning'}>{d.message}</Text>
                  {d.file && <Text size="sm" muted>{`${d.file}:${d.line ?? 1}`}</Text>}
                </Stack>
              </ListItem>
            ))}
          </List>
        )}
      </Collapsible>
    </Stack>
  );
}
