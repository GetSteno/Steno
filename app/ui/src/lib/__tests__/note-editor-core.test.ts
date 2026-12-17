import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { indentMore, undo } from '@codemirror/commands';
import { insertNewlineContinueMarkup } from '@codemirror/lang-markdown';
import type { EditorView } from '@codemirror/view';
import { createNoteEditor, replaceDoc } from '../editor/noteEditor';
import NoteEditor from '../components/NoteEditor.svelte';

let view: EditorView | undefined;

function make(doc: string, onChange: () => void = () => {}): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  view = createNoteEditor(parent, {
    doc,
    label: 'Texte de la note',
    placeholder: 'Écrire…',
    onChange,
    onBlur: () => {},
    openLink: () => {},
  });
  return view;
}

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.innerHTML = '';
});

describe('note editor core', () => {
  it('onChange gets no text and getValue returns the document', () => {
    const onChange = vi.fn();
    const v = make('a', onChange);
    v.dispatch({ changes: { from: 1, insert: 'b' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]).toEqual([]);

    // The component gives the text only when asked, also once it is gone (a note is saved when left).
    const target = document.createElement('div');
    document.body.appendChild(target);
    const changes = vi.fn();
    let ed: EditorView | null = null;
    const c = mount(NoteEditor, {
      target,
      props: { value: 'Liste de courses', label: 'Texte de la note', placeholder: '', onchange: changes, onblur: () => {}, onview: (x: EditorView | null) => (ed ??= x) },
    });
    flushSync();
    expect(c.getValue()).toBe('Liste de courses');
    expect(c.length()).toBe(16);
    ed!.dispatch({ changes: { from: ed!.state.doc.length, insert: ' : pain' } });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(changes.mock.calls[0]).toEqual([]);
    expect(c.getValue()).toBe('Liste de courses : pain');
    expect(c.length()).toBe(23);
    unmount(c);
    expect(c.getValue()).toBe('Liste de courses : pain');
  });

  it('continues a bullet list on Enter', () => {
    const v = make('- un');
    v.dispatch({ selection: { anchor: 4 } });
    insertNewlineContinueMarkup(v);
    expect(v.state.doc.toString()).toBe('- un\n- ');
  });

  it('continues a task list on Enter', () => {
    const v = make('- [ ] un');
    v.dispatch({ selection: { anchor: 8 } });
    insertNewlineContinueMarkup(v);
    expect(v.state.doc.toString()).toBe('- [ ] un\n- [ ] ');
  });

  it('indents a list item with Tab', () => {
    const v = make('- un\n- deux');
    v.dispatch({ selection: { anchor: 8 } });
    indentMore(v);
    expect(v.state.doc.line(2).text).toMatch(/^\s+- deux$/);
  });

  it('replaceDoc is silent and not undoable', () => {
    const onChange = vi.fn();
    const v = make('abc', onChange);
    replaceDoc(v, 'x');
    expect(onChange).not.toHaveBeenCalled();
    undo(v);
    expect(v.state.doc.toString()).toBe('x');
  });

  it('replaceDoc drops the undo history: undo never writes old text back', () => {
    const onChange = vi.fn();
    const v = make('alpha foo beta', onChange);
    v.dispatch({
      changes: { from: 6, to: 10 },
      userEvent: 'delete.backward',
    });
    expect(v.state.doc.toString()).toBe('alpha beta');
    onChange.mockClear();
    replaceDoc(v, 'alpha beta gamma (edited in another window)');
    undo(v);
    expect(v.state.doc.toString()).toBe('alpha beta gamma (edited in another window)');
    expect(onChange).not.toHaveBeenCalled();
    // Typing after a reload is undoable again.
    v.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' });
    expect(undo(v)).toBe(true);
    expect(v.state.doc.toString()).toBe('alpha beta gamma (edited in another window)');
  });

  it('exposes the accessible name and data-memo-body', () => {
    const v = make('');
    expect(v.contentDOM.getAttribute('aria-label')).toBe('Texte de la note');
    expect(v.contentDOM.hasAttribute('data-memo-body')).toBe(true);
  });
});
