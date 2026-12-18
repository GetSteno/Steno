// CodeMirror 6 editor for the body of a note. The document is the markdown text itself:
// nothing is converted, rendering is done by the live preview's decorations (`livePreview.ts`);
// other modules add theirs through `extensions`.
import { Compartment, EditorState, Transaction, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands';
import { LanguageSupport } from '@codemirror/language';
import { markdownKeymap, pasteURLAsLink } from '@codemirror/lang-markdown';
import { indentListItem, outdentListItem, toggleTasks } from './format';
import { livePreview } from './livePreview';
import { tablePreview } from './tablePreview';
import { noteMarkdown, parseToEnd } from './noteMarkdown';

export type NoteEditorOptions = {
  doc: string;
  label: string;
  placeholder: string;
  /** The text changed. It is not passed: serializing a large note at every key costs too much (read `state.doc` when needed). */
  onChange: () => void;
  onBlur: () => void;
  openLink: (url: string) => void;
  extensions?: Extension[];
};

const theme = EditorView.theme({
  '&': {
    color: 'var(--text)',
    backgroundColor: 'var(--surface)',
    fontSize: 'var(--fs-body)',
    height: '100%',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.6', overflow: 'auto' },
  '.cm-content': { padding: '16px 28px 32px', caretColor: 'var(--text)' },
  '.cm-line': { padding: '0' },
  '.cm-placeholder': { color: 'var(--text-3)' },
  '.cm-placeholder::before': { content: 'attr(data-placeholder)' },
  // The `/` menu (autocomplete tooltip), in the colors of the app's own menus.
  '.cm-tooltip': {
    backgroundColor: 'var(--surface)',
    color: 'var(--text)',
    border: '1px solid var(--line)',
    borderRadius: '10px',
    boxShadow: 'var(--shadow-md)',
    overflow: 'hidden',
  },
  '.cm-tooltip-autocomplete > ul': { fontFamily: 'inherit', fontSize: 'var(--fs-body)', padding: '4px' },
  '.cm-tooltip-autocomplete > ul > li': {
    color: 'var(--text)',
    padding: '4px 8px',
    borderRadius: '7px',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--accent-soft-2)',
    color: 'var(--text)',
  },
  // The reference menu (`referenceMenu.ts`): kind icon, date and meeting or project, lock.
  '.cm-tooltip-autocomplete > ul > li > svg.cm-completionKind': {
    marginRight: '6px',
    verticalAlign: '-2px',
    color: 'var(--text-2)',
  },
  '.cm-tooltip-autocomplete .cm-completionDetail': {
    marginLeft: '8px',
    fontStyle: 'normal',
    fontSize: 'var(--fs-meta)',
    color: 'var(--text-2)',
  },
  '.cm-completionLock': { marginLeft: '6px', color: 'var(--text-2)' },
  '.cm-completionLock svg': { verticalAlign: '-2px' },
  // Its filter bar, above the trigger.
  '.cm-reference-filter': { display: 'flex', alignItems: 'center', gap: '2px', padding: '4px' },
  '.cm-reference-filter button': {
    font: 'inherit',
    fontSize: 'var(--fs-meta)',
    color: 'var(--text-2)',
    background: 'none',
    border: '0',
    borderRadius: '6px',
    padding: '2px 8px',
    cursor: 'pointer',
  },
  '.cm-reference-filter button:hover': { backgroundColor: 'var(--surface-2)' },
  '.cm-reference-filter button[aria-pressed="true"]': {
    backgroundColor: 'var(--accent-soft-2)',
    color: 'var(--text)',
  },
  '.cm-reference-filter-separator': {
    alignSelf: 'stretch',
    width: '1px',
    margin: '2px 4px',
    backgroundColor: 'var(--line)',
  },
});

/**
 * The empty note's placeholder, drawn by CSS (`::before`, from `data-placeholder`): no text node
 * inside the editable content. CodeMirror's own `placeholder()` puts its text in the line, and an
 * accessibility insertion (Voice Control, a text expander) on macOS made WebKit rewrite that line
 * with the placeholder's text in it, which CodeMirror then read back into the note.
 */
class PlaceholderWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: PlaceholderWidget): boolean {
    return other.text === this.text;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-placeholder';
    span.dataset.placeholder = this.text;
    span.setAttribute('aria-hidden', 'true');
    span.style.pointerEvents = 'none';
    return span;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

function notePlaceholder(text: string): Extension {
  const set = Decoration.set([Decoration.widget({ widget: new PlaceholderWidget(text), side: 1 }).range(0)]);
  const plugin = ViewPlugin.fromClass(
    class {
      constructor(readonly view: EditorView) {}
      get decorations(): DecorationSet {
        return this.view.state.doc.length ? Decoration.none : set;
      }
    },
    { decorations: (v) => v.decorations },
  );
  // Screen readers read the placeholder from the content's attribute.
  return [plugin, EditorView.contentAttributes.of({ 'aria-placeholder': text })];
}

// The undo history lives in a compartment so `replaceDoc` can reset it.
const historyCompartment = new Compartment();

// Set while `replaceDoc` runs, so the change it makes is not reported.
const silent = new WeakSet<EditorView>();

export function createNoteEditor(parent: HTMLElement, o: NoteEditorOptions): EditorView {
  const view: EditorView = new EditorView({
    parent,
    state: EditorState.create({
      doc: o.doc,
      extensions: [
        // Not `markdown()`: it pulls the HTML, CSS and JavaScript grammars into the bundle.
        new LanguageSupport(noteMarkdown, [pasteURLAsLink, parseToEnd]),
        historyCompartment.of(history()),
        keymap.of([
          ...markdownKeymap,
          // A list item nests by its marker's width; any other line by the indent unit.
          { key: 'Tab', run: indentListItem },
          { key: 'Tab', run: indentMore },
          { key: 'Shift-Tab', run: outdentListItem },
          { key: 'Shift-Tab', run: indentLess },
          // Before the default Mod-Enter (a blank line), after the references' (opening one).
          { key: 'Mod-Enter', run: toggleTasks },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.lineWrapping,
        notePlaceholder(o.placeholder),
        EditorView.contentAttributes.of({ 'aria-label': o.label, 'data-memo-body': '' }),
        theme,
        livePreview(o.openLink),
        tablePreview(),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !silent.has(u.view)) o.onChange();
        }),
        EditorView.domEventHandlers({
          blur: () => {
            o.onBlur();
          },
        }),
        ...(o.extensions ?? []),
      ],
    }),
  });
  return view;
}

/**
 * Replaces the whole document without reporting it, and forgets the undo history: an earlier
 * edit mapped through the replacement would write old text back into the note.
 */
export function replaceDoc(view: EditorView, text: string): void {
  const head = Math.min(view.state.selection.main.head, text.length);
  silent.add(view);
  try {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: head },
      annotations: Transaction.addToHistory.of(false),
      effects: historyCompartment.reconfigure([]),
    });
    view.dispatch({ effects: historyCompartment.reconfigure(history()) });
  } finally {
    silent.delete(view);
  }
}
