import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { CompletionContext, completionStatus, currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { slashMenu, slashSource } from '../editor/slashMenu';
import { createNoteEditor } from '../editor/noteEditor';

function ctxAt(text: string, explicit = false) {
  const state = EditorState.create({ doc: text });
  return new CompletionContext(state, text.length, explicit);
}
function labels(text: string): string[] {
  const r = slashSource(ctxAt(text));
  if (!r || r instanceof Promise) return [];
  return r.options.map((o) => o.label);
}

const views: EditorView[] = [];
function editor(doc: string, withMenu = true) {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = createNoteEditor(parent, {
    doc,
    label: 'Texte de la note',
    placeholder: '',
    onChange: () => {},
    onBlur: () => {},
    openLink: () => {},
    extensions: withMenu ? [slashMenu()] : [],
  });
  views.push(view);
  view.dispatch({ selection: { anchor: doc.length } });
  return view;
}
afterEach(() => {
  while (views.length) views.pop()?.destroy();
  document.body.innerHTML = '';
});
const tick = () => new Promise((r) => setTimeout(r, 250));

describe('slashSource', () => {
  it('lists the ten items in order for a bare slash', () => {
    expect(labels('/')).toEqual([
      'Titre 1',
      'Titre 2',
      'Titre 3',
      'Liste à puces',
      'Liste numérotée',
      'Liste de cases',
      'Citation',
      'Bloc de code',
      'Tableau',
      'Séparateur',
    ]);
  });
  it('filters by word prefix, ignoring case and diacritics', () => {
    expect(labels('/numer')).toEqual(['Liste numérotée']);
    expect(labels('/TITRE')).toEqual(['Titre 1', 'Titre 2', 'Titre 3']);
    expect(labels('/cit')).toEqual(['Citation']);
    expect(labels('/sep')).toEqual(['Séparateur']);
  });
  it('is inactive away from the line start', () => {
    expect(slashSource(ctxAt('un /ti'))).toBeNull();
    expect(slashSource(ctxAt('/ti suite'))).toBeNull();
  });
  it('the / menu does not open past 64 characters into a line', () => {
    expect(slashSource(ctxAt(`${' '.repeat(61)}/ti`))).not.toBeNull();
    expect(slashSource(ctxAt(`${' '.repeat(62)}/ti`))).toBeNull();
    // A 1 MiB line is not read.
    const long = `${'a'.repeat(1 << 20)} /ti`;
    const state = EditorState.create({ doc: long });
    const slice = vi.spyOn(state, 'sliceDoc');
    expect(slashSource(new CompletionContext(state, long.length, false))).toBeNull();
    expect(slice).not.toHaveBeenCalled();
  });
  it('is active after indentation and replaces only the /word', () => {
    const r = slashSource(ctxAt('  /ti'));
    expect(r && !(r instanceof Promise) && r.from).toBe(2);
  });
  it('has no result when nothing matches', () => {
    expect(slashSource(ctxAt('/zzz'))).toBeNull();
  });
  it('does not open in code, where a / is text', () => {
    const at = (doc: string, pos = doc.length) => {
      const state = EditorState.create({ doc, extensions: [markdownLanguage] });
      ensureSyntaxTree(state, doc.length);
      return slashSource(new CompletionContext(state, pos, false));
    };
    expect(at('```\n/s')).toBeNull();
    expect(at('- a\n\n  ~~~\n  /s')).toBeNull();
    expect(at('> ```\n> /s')).toBeNull();
    expect(at('    /s')).toBeNull();
    expect(at('`a\n/s`', 5)).toBeNull();
    // Out of the block, it opens again.
    expect(at('```\nx\n```\n/s')).not.toBeNull();
    expect(at('texte\n/s')).not.toBeNull();
  });
});

describe('slash menu in an editor', () => {
  it('applying « Liste de cases » turns « /cas » into « - [ ] »', async () => {
    const view = editor('/cas');
    startCompletion(view);
    await tick();
    const options = currentCompletions(view.state);
    expect(options.map((o) => o.label)).toEqual(['Liste de cases']);
    const apply = options[0].apply as (v: EditorView, c: unknown, from: number, to: number) => void;
    apply(view, options[0], 0, 4);
    expect(view.state.doc.toString()).toBe('- [ ] ');
  });
  it('applying « Titre 1 » removes the typed word', async () => {
    const view = editor('/titre');
    startCompletion(view);
    await tick();
    const options = currentCompletions(view.state);
    const apply = options[0].apply as (v: EditorView, c: unknown, from: number, to: number) => void;
    apply(view, options[0], 0, 6);
    expect(view.state.doc.toString()).toBe('# ');
  });
  it('Escape closes the open menu and the event is default-prevented', async () => {
    const view = editor('/');
    startCompletion(view);
    await tick();
    expect(completionStatus(view.state)).toBe('active');
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(completionStatus(view.state)).toBeNull();
  });
  it('Escape is not prevented when the menu is closed', () => {
    const view = editor('texte');
    expect(completionStatus(view.state)).toBeNull();
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });
});
