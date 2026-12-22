import { Annotation, Compartment, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type Panel,
  type DecorationSet
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  indentOnInput,
  syntaxHighlighting
} from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { stex } from '@codemirror/legacy-modes/mode/stex';

const flashLine = StateEffect.define<number | null>();
/** Marks dispatches that mirror a file load or external reload, not a user edit. */
const externalChange = Annotation.define<boolean>();

const texHighlight = HighlightStyle.define([
  { tag: t.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: t.tagName, color: 'var(--syntax-command, var(--syntax-meta))', fontWeight: '500' },
  { tag: [t.keyword, t.controlKeyword], color: 'var(--syntax-keyword)', fontWeight: '600' },
  { tag: [t.meta, t.processingInstruction], color: 'var(--syntax-meta)' },
  { tag: [t.brace, t.bracket], color: 'var(--syntax-brace)' },
  { tag: [t.string], color: 'var(--syntax-string)' },
  { tag: [t.number], color: 'var(--syntax-number)' },
  { tag: [t.variableName, t.special(t.variableName)], color: 'var(--syntax-variable)' },
  { tag: [t.atom, t.standard(t.variableName)], color: 'var(--syntax-atom)' }
]);

const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    // A normal edit or selection takes precedence over a previous navigation.
    let next = tr.selection || tr.docChanged ? Decoration.none : value;
    for (const effect of tr.effects) {
      if (effect.is(flashLine)) {
        next =
          effect.value === null
            ? Decoration.none
            : Decoration.set([Decoration.line({ class: 'cm-sync-flash' }).range(effect.value)]);
      }
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field)
});

const paneTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--font-size-editor)',
    backgroundColor: 'var(--editor-bg)',
    color: 'var(--fg)'
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: 'var(--editor-line-height, 1.55)',
    fontWeight: 'var(--editor-weight, normal)',
    overflow: 'auto'
  },
  '.cm-content': {
    caretColor: 'var(--accent)',
    padding: '10px 0 40vh 0'
  },
  '.cm-gutters': {
    backgroundColor: 'var(--editor-gutter-bg)',
    color: 'var(--muted)',
    border: 'none',
    borderRight: '1px solid var(--border)'
  },
  '.cm-activeLine': { backgroundColor: 'var(--editor-active-line)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--editor-active-line)', color: 'var(--fg)' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'var(--selection-bg)'
  },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
  '.cm-sync-flash': {
    backgroundColor: 'var(--flash-bg)',
    outline: '1px solid var(--flash-border)',
    borderRadius: '2px'
  },
  '.cm-matchingBracket': { backgroundColor: 'var(--selection-bg)', outline: '1px solid var(--border-strong)' }
});

export interface EditorCallbacks {
  createSearchPanel: (view: EditorView) => Panel;
  onChange: () => void;
  onSave: () => void;
  onCursor?: (position: EditorPosition) => void;
  /** When false, Mod-s is left to the host (needed inside Orca's custom editor frame). */
  bindSave?: boolean;
  /** Initial read-only state; can be changed with setReadOnly. */
  readOnly?: boolean;
}

export interface EditorPosition {
  line: number;
  column: number;
}

export class TexEditor {
  private readonly view: EditorView;
  private readonly callbacks: EditorCallbacks;
  private readonly readOnlyCompartment = new Compartment();
  private readonly historyCompartment = new Compartment();
  private flashTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(parent: HTMLElement, callbacks: EditorCallbacks) {
    this.callbacks = callbacks;
    const saveKeymap =
      callbacks.bindSave === false
        ? []
        : [
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                this.callbacks.onSave();
                return true;
              }
            }
          ];
    const state = EditorState.create({
      doc: '',
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        this.historyCompartment.of(history()),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        highlightSelectionMatches(),
        search({ createPanel: callbacks.createSearchPanel }),
        EditorState.allowMultipleSelections.of(true),
        EditorState.tabSize.of(2),
        this.readOnlyCompartment.of([
          EditorState.readOnly.of(callbacks.readOnly === true),
          EditorView.editable.of(callbacks.readOnly !== true)
        ]),
        StreamLanguage.define(stex),
        syntaxHighlighting(texHighlight),
        // A non-editable content element still needs focus for keyboard search.
        EditorView.contentAttributes.of({ tabindex: '0' }),
        EditorView.lineWrapping,
        paneTheme,
        flashField,
        keymap.of([...saveKeymap, indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        EditorView.updateListener.of(update => {
          const programmatic = update.transactions.some(tr => tr.annotation(externalChange) === true);
          if (update.docChanged && !programmatic) this.callbacks.onChange();
          if ((update.docChanged || update.selectionSet) && this.callbacks.onCursor) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            this.callbacks.onCursor({ line: line.number, column: head - line.from });
          }
        })
      ]
    });
    this.view = new EditorView({ state, parent });
  }

  getDoc(): string {
    return this.view.state.doc.toString();
  }

  getSelectionRange(): { from: number; to: number } {
    const { from, to } = this.view.state.selection.main;
    return { from, to };
  }

  getSelectedText(): string {
    const { from, to } = this.getSelectionRange();
    return this.view.state.sliceDoc(from, to);
  }

  /**
   * Replaces the document without recording a user edit. `resetHistory` is used at file
   * boundaries so Undo can never restore another file's contents (or an empty initial buffer).
   */
  setDoc(content: string, preserveCursor = false, resetHistory = false): void {
    let keep: EditorPosition | null = null;
    if (preserveCursor) keep = this.getCursor();
    const current = this.view.state.doc.toString();
    if (resetHistory) {
      // Drop the old history state before applying the replacement; the replacement is
      // annotated as external, so nothing from loading enters the undo stack either.
      this.view.dispatch({ effects: this.historyCompartment.reconfigure([]) });
    }
    if (current !== content) {
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: content },
        annotations: [Transaction.addToHistory.of(false), externalChange.of(true)]
      });
    }
    if (resetHistory) {
      this.view.dispatch({ effects: this.historyCompartment.reconfigure([history()]) });
    }
    if (keep) {
      this.gotoLine(keep.line, keep.column, false);
    }
  }

  getCursor(): EditorPosition {
    const head = this.view.state.selection.main.head;
    const line = this.view.state.doc.lineAt(head);
    return { line: line.number, column: head - line.from };
  }

  gotoLine(lineNumber: number, column = 0, flash = true): void {
    const doc = this.view.state.doc;
    const clamped = Math.max(1, Math.min(doc.lines, Math.trunc(lineNumber)));
    const line = doc.line(clamped);
    const col = Math.max(0, Math.min(line.length, Math.trunc(column)));
    const pos = line.from + col;
    const effects: StateEffect<unknown>[] = [
      EditorView.scrollIntoView(pos, { y: 'center' }),
      flashLine.of(flash ? line.from : null)
    ];
    this.view.dispatch({
      selection: { anchor: pos },
      effects
    });
    if (flash) this.view.focus();
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = flash
      ? setTimeout(() => {
          this.flashTimer = null;
          if (!this.destroyed) this.view.dispatch({ effects: flashLine.of(null) });
        }, 1500)
      : null;
  }

  setReadOnly(readOnly: boolean): void {
    this.view.dispatch({
      effects: this.readOnlyCompartment.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly)
      ])
    });
  }

  focus(): void {
    this.view.focus();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.view.destroy();
  }
}
