// Tables in the note editor (#1163): a table whose lines are not being edited shows as a real table.
import { afterEach, describe, expect, it } from 'vitest';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { createNoteEditor } from '../editor/noteEditor';
import { findTables } from '../editor/tablePreview';

let view: EditorView | undefined;

const settle = () => new Promise((r) => setTimeout(r, 20));

function make(doc: string, cursor = 0) {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  view = createNoteEditor(parent, {
    doc,
    label: 'Texte de la note',
    placeholder: 'Écrire…',
    onChange: () => {},
    onBlur: () => {},
    openLink: () => {},
  });
  view.dispatch({ selection: { anchor: cursor } });
  return view;
}

async function focus(v: EditorView) {
  v.focus();
  await settle();
  expect(v.hasFocus).toBe(true);
}

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.innerHTML = '';
});

const TABLE = ['| Semis | Bac | Date |', '| :--- | :---: | ---: |', '| **Radis** | `B2` | lundi |', '| Laitue \\| feuille |  | mardi |'].join('\n');
const DOC = `Avant le tableau.\n\n${TABLE}\n\nAprès le tableau.`;

const widget = (v: EditorView) => v.dom.querySelector('.cm-table-widget');
const texts = (el: Element | null, sel: string) => [...(el?.querySelectorAll(sel) ?? [])].map((c) => c.textContent);

describe('note editor tables', () => {
  it('shows a table with its header, cells and alignment, without its pipes', () => {
    const v = make(DOC);
    const w = widget(v);
    expect(w).not.toBeNull();
    expect(texts(w, 'th')).toEqual(['Semis', 'Bac', 'Date']);
    expect(texts(w, 'tbody tr:first-child td')).toEqual(['Radis', 'B2', 'lundi']);
    // An escaped pipe stays in its cell, and an empty cell keeps the next ones in their column.
    expect(texts(w, 'tbody tr:last-child td')).toEqual(['Laitue | feuille', '', 'mardi']);
    const aligns = [...w!.querySelectorAll('th')].map((c) => (c as HTMLElement).style.textAlign);
    expect(aligns).toEqual(['left', 'center', 'right']);
    expect(w!.querySelector('td strong')?.textContent).toBe('Radis');
    expect(w!.querySelector('td code')?.textContent).toBe('B2');
    expect(w!.textContent).not.toContain('|  |');
    expect(v.dom.textContent).not.toContain(':---:');
  });

  it('shows the Markdown while the cursor is in the table, and the table again once it leaves', async () => {
    const v = make(DOC);
    await focus(v);
    expect(widget(v)).not.toBeNull();
    v.dispatch({ selection: { anchor: DOC.indexOf('lundi') } });
    expect(widget(v)).toBeNull();
    expect(v.dom.textContent).toContain('| :--- | :---: | ---: |');
    v.dispatch({ selection: { anchor: DOC.length } });
    expect(widget(v)).not.toBeNull();
  });

  it('keeps the table drawn while the editor is not focused, wherever the cursor is', () => {
    const v = make(DOC, DOC.indexOf('lundi'));
    expect(widget(v)).not.toBeNull();
  });

  it('a press in a cell puts the cursor in that cell', async () => {
    const v = make(DOC);
    await focus(v);
    const cells = v.dom.querySelectorAll('.cm-table-widget td');
    cells[2].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    const at = v.state.selection.main.head;
    expect(v.state.doc.sliceString(at, at + 'lundi'.length)).toBe('lundi');
    // The empty cell: the cursor lands between its pipes.
    v.dispatch({ selection: { anchor: DOC.length } });
    v.dom.querySelectorAll('.cm-table-widget td')[4].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    const empty = v.state.selection.main.head;
    expect(v.state.doc.sliceString(empty - 1, empty + 2)).toBe('|  ');
  });

  it('typing outside a table does not draw it again', async () => {
    const v = make(DOC);
    await focus(v);
    const before = widget(v);
    v.dispatch({ changes: { from: 0, insert: 'Encore. ' }, selection: { anchor: 8 } });
    v.dispatch({ changes: { from: v.state.doc.length, insert: ' Fin.' }, selection: { anchor: v.state.doc.length + 5 } });
    expect(widget(v)).toBe(before);
  });

  it('a table inside a quote stays as typed', () => {
    const quoted = TABLE.split('\n').map((l) => `> ${l}`).join('\n');
    const v = make(`Avant.\n\n${quoted}\n`);
    expect(findTables(v.state)).toEqual([]);
    expect(widget(v)).toBeNull();
  });

  it('text that only looks like a table (no delimiter row) stays a paragraph', () => {
    const v = make('| a | b |\n| c | d |\n');
    expect(widget(v)).toBeNull();
  });

  it('finds the tables of a 1 MiB note by walking its top-level blocks only', () => {
    const line = 'Releve 00000 du grand carnet, avec quelques mots de plus pour remplir la ligne.\n';
    const parts: string[] = [];
    for (let i = 0, size = 0; size < 1_048_576; i++) {
      const part = i % 2000 === 0 ? `\n${TABLE}\n\n` : line;
      parts.push(part);
      size += part.length;
    }
    const v = make(parts.join(''));
    // The parse runs in the background in the app: finish it here.
    const tree = ensureSyntaxTree(v.state, v.state.doc.length, 10_000)!;
    expect(tree.length).toBe(v.state.doc.length);
    const t0 = performance.now();
    const tables = findTables(v.state, tree);
    const ms = performance.now() - t0;
    expect(tables.length).toBe(Math.ceil(parts.length / 2000));
    // Generous bound for CI: a walk of the top-level blocks, not of every node.
    expect(ms).toBeLessThan(100);
  }, 30_000);
});
