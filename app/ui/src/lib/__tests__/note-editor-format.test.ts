import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, type Transaction } from '@codemirror/state';
import {
  formatKeymap,
  insertCodeBlock,
  insertDivider,
  insertLink,
  insertTable,
  setBlock,
  toggleMark,
  type StateCommand,
} from '../editor/format';

const sel = (anchor: number, head: number) => EditorSelection.single(anchor, head);
const cur = (at: number) => EditorSelection.single(at);

function exec(cmd: StateCommand, doc: string, selection: EditorSelection) {
  let state = EditorState.create({ doc, selection });
  const handled = cmd({
    state,
    dispatch: (tr: Transaction) => {
      state = tr.state;
    },
  });
  return { handled, state };
}
const run = (cmd: StateCommand, doc: string, selection: EditorSelection) =>
  exec(cmd, doc, selection).state.doc.toString();

describe('toggleMark', () => {
  it('wraps the selection', () => {
    expect(run(toggleMark('bold'), 'un mot', sel(3, 6))).toBe('un **mot**');
    expect(run(toggleMark('strike'), 'x', sel(0, 1))).toBe('~~x~~');
    expect(run(toggleMark('code'), 'x', sel(0, 1))).toBe('`x`');
  });
  it('keeps the word selected after wrapping', () => {
    const { state } = exec(toggleMark('bold'), 'un mot', sel(3, 6));
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('mot');
  });
  it('inserts an empty pair with the cursor between', () => {
    const { state } = exec(toggleMark('italic'), 'a ', cur(2));
    expect(state.doc.toString()).toBe('a **');
    expect(state.selection.main.head).toBe(3);
  });
  it('removes markers around the selection', () => {
    expect(run(toggleMark('bold'), 'un **mot**', sel(5, 8))).toBe('un mot');
  });
  it('removes markers included in the selection', () => {
    expect(run(toggleMark('bold'), 'un **mot**', sel(3, 10))).toBe('un mot');
  });
  it('adds italic to a bold word', () => {
    expect(run(toggleMark('italic'), '**mot**', sel(2, 5))).toBe('***mot***');
  });
  it('removes italic from bold italic text, and bold likewise', () => {
    expect(run(toggleMark('italic'), '***mot***', sel(3, 6))).toBe('**mot**');
    expect(run(toggleMark('bold'), '***mot***', sel(3, 6))).toBe('*mot*');
  });
  it('wraps each selected line separately and skips empty lines', () => {
    expect(run(toggleMark('bold'), 'a\nb', sel(0, 3))).toBe('**a**\n**b**');
    expect(run(toggleMark('bold'), 'a\n\nb', sel(0, 4))).toBe('**a**\n\n**b**');
  });
  it('unwraps each line separately', () => {
    expect(run(toggleMark('bold'), '**a**\n**b**', sel(0, 11))).toBe('a\nb');
    expect(run(toggleMark('bold'), '**a**\n\n**b**', sel(0, 12))).toBe('a\n\nb');
  });
});

describe('insertLink', () => {
  it('wraps the selection and selects the address', () => {
    const { state } = exec(insertLink, 'site', sel(0, 4));
    expect(state.doc.toString()).toBe('[site](https://)');
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('https://');
  });
  it('puts the cursor inside [] when nothing is selected', () => {
    const { state } = exec(insertLink, '', cur(0));
    expect(state.doc.toString()).toBe('[](https://)');
    expect(state.selection.main.head).toBe(1);
  });
});

describe('setBlock', () => {
  it('leaves the next line alone after a triple-click selection', () => {
    expect(run(setBlock('h1'), 'un\ndeux', sel(0, 3))).toBe('# un\ndeux');
  });
  it('replaces an existing prefix', () => {
    expect(run(setBlock('h2'), '# Titre', cur(3))).toBe('## Titre');
    expect(run(setBlock('task'), '- un', cur(2))).toBe('- [ ] un');
    expect(run(setBlock('quote'), '1. un', cur(2))).toBe('> un');
  });
  it('turns the line back to a paragraph when it already has the kind', () => {
    expect(run(setBlock('h2'), '## Titre', cur(4))).toBe('Titre');
    expect(run(setBlock('bullet'), '- a\n- b', sel(0, 7))).toBe('a\nb');
  });
  it('numbers the selected lines', () => {
    expect(run(setBlock('ordered'), 'a\nb', sel(0, 3))).toBe('1. a\n2. b');
  });
  it('clears with paragraph', () => {
    expect(run(setBlock('paragraph'), '### T', cur(0))).toBe('T');
  });
  it('keeps indentation', () => {
    expect(run(setBlock('bullet'), '  a', cur(3))).toBe('  - a');
  });
  it('puts the cursor after the new prefix on an empty line', () => {
    for (const [kind, prefix] of [
      ['h1', '# '],
      ['bullet', '- '],
      ['ordered', '1. '],
      ['task', '- [ ] '],
      ['quote', '> '],
    ] as const) {
      const { state } = exec(setBlock(kind), 'a\n\nb', cur(2));
      expect(state.doc.toString()).toBe(`a\n${prefix}\nb`);
      expect(state.selection.main.head).toBe(2 + prefix.length);
    }
  });
  it('keeps the cursor at the same place in the line text', () => {
    // `un |mot` → `# un |mot`
    let { state } = exec(setBlock('h1'), 'un mot', cur(3));
    expect(state.doc.toString()).toBe('# un mot');
    expect(state.sliceDoc(state.selection.main.head)).toBe('mot');
    // At the very start of the text, the cursor goes after the prefix.
    ({ state } = exec(setBlock('bullet'), 'mot', cur(0)));
    expect(state.selection.main.head).toBe(2);
    // Replacing an old prefix: `## Ti|tre` → `- [ ] Ti|tre`; from inside the old prefix → after the new one.
    ({ state } = exec(setBlock('task'), '## Titre', cur(5)));
    expect(state.doc.toString()).toBe('- [ ] Titre');
    expect(state.sliceDoc(state.selection.main.head)).toBe('tre');
    ({ state } = exec(setBlock('quote'), '## Titre', cur(1)));
    expect(state.selection.main.head).toBe(2);
    // Clearing the kind: `## Ti|tre` → `Ti|tre`.
    ({ state } = exec(setBlock('h2'), '## Titre', cur(5)));
    expect(state.doc.toString()).toBe('Titre');
    expect(state.selection.main.head).toBe(2);
  });
  it('keeps a selection over several lines on the same text', () => {
    const { state } = exec(setBlock('ordered'), 'un\ndeux', sel(1, 6));
    expect(state.doc.toString()).toBe('1. un\n2. deux');
    const { from, to } = state.selection.main;
    expect(state.sliceDoc(from, to)).toBe('n\n2. deu');
  });
});

describe('block insertions', () => {
  it('adds a divider after the current line', () => {
    expect(run(insertDivider, 'a', cur(1))).toBe('a\n---');
  });
  it('uses an empty line in place', () => {
    expect(run(insertDivider, 'a\n\nb', cur(2))).toBe('a\n---\nb');
  });
  it('inserts a code block with the cursor on the middle line', () => {
    const { state } = exec(insertCodeBlock, '', cur(0));
    expect(state.doc.toString()).toBe('```\n\n```');
    expect(state.selection.main.head).toBe(4);
    const after = exec(insertCodeBlock, 'a', cur(1)).state;
    expect(after.doc.toString()).toBe('a\n```\n\n```');
    expect(after.selection.main.head).toBe(6);
  });
  it('inserts a 2x2 table with the cursor in the first body cell', () => {
    const { state } = exec(insertTable, '', cur(0));
    expect(state.doc.toString()).toBe('| Colonne | Colonne |\n| --- | --- |\n|  |  |');
    expect(state.selection.main.head).toBe(state.doc.length - 5);
  });
});

describe('formatKeymap', () => {
  it('binds Mod-b, Mod-i, Mod-e and Mod-k', () => {
    expect(formatKeymap.map((k) => k.key)).toEqual(['Mod-b', 'Mod-i', 'Mod-e', 'Mod-k']);
  });
});
