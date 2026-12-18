import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { indentMore, undo } from '@codemirror/commands';
import { insertNewlineContinueMarkup } from '@codemirror/lang-markdown';
import type { EditorView } from '@codemirror/view';
import { createNoteEditor, minimalChange, replaceDoc } from '../editor/noteEditor';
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

  it('replaceDoc changes only what differs: the caret stays, and undo takes back only the user’s own edits (#1152)', () => {
    const onChange = vi.fn();
    const v = make('alpha foo beta', onChange);
    v.dispatch({
      changes: { from: 6, to: 10 },
      userEvent: 'delete.backward',
    });
    expect(v.state.doc.toString()).toBe('alpha beta');
    v.dispatch({ selection: { anchor: 3 } });
    onChange.mockClear();
    replaceDoc(v, 'alpha beta gamma (edited in another window)');
    expect(v.state.selection.main.head).toBe(3);
    expect(onChange).not.toHaveBeenCalled();
    // The deletion made here is undone, mapped through the change made elsewhere, which stays.
    expect(undo(v)).toBe(true);
    expect(v.state.doc.toString()).toBe('alpha foo beta gamma (edited in another window)');
    expect(undo(v)).toBe(false);
  });

  it('replaceDoc keeps the caret after a change made before it, elsewhere', () => {
    const v = make('un deux trois');
    v.dispatch({ selection: { anchor: 13 } });
    replaceDoc(v, 'zéro un deux trois');
    expect(v.state.selection.main.head).toBe(18);
  });

  it('minimalChange covers only what differs, in linear time, without splitting a surrogate pair', () => {
    expect(minimalChange('abc', 'abc')).toBeNull();
    expect(minimalChange('alpha beta', 'alpha gamma beta')).toEqual({ from: 6, to: 6, insert: 'gamma ' });
    expect(minimalChange('alpha gamma beta', 'alpha beta')).toEqual({ from: 6, to: 12, insert: '' });
    expect(minimalChange('aaa', 'aaaa')).toEqual({ from: 3, to: 3, insert: 'a' });
    // 😀 and 😁 share their high surrogate: the change takes the whole character.
    expect(minimalChange('a😀b', 'a😁b')).toEqual({ from: 1, to: 3, insert: '😁' });
    expect(minimalChange('😀', '😀😀')).toEqual({ from: 2, to: 2, insert: '😀' });
    for (const [a, b] of [['x😀y', 'x😁y'], ['😀😁', '😁😁'], ['a😀', 'a😁'], ['', '😀'], ['😀', '']]) {
      const c = minimalChange(a, b)!;
      expect(a.slice(0, c.from) + c.insert + a.slice(c.to)).toBe(b);
    }
    // 1 MiB with one character changed in the middle: a few milliseconds, one small change.
    const big = 'Relevé du grand carnet : arrosage, semis et outils.\n'.repeat(20_000);
    const edited = big.slice(0, 500_000) + 'X' + big.slice(500_001);
    const t0 = performance.now();
    const c = minimalChange(big, edited)!;
    expect(performance.now() - t0).toBeLessThan(200);
    expect(c).toEqual({ from: 500_000, to: 500_001, insert: 'X' });
  });

  it('exposes the accessible name and data-memo-body', () => {
    const v = make('');
    expect(v.contentDOM.getAttribute('aria-label')).toBe('Texte de la note');
    expect(v.contentDOM.hasAttribute('data-memo-body')).toBe(true);
  });
});
