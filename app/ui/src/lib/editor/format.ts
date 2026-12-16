// Formatting commands for the note editor: pure state commands (no view needed) plus the
// keymap that binds them. The document stays markdown text; these only edit that text.
import { EditorSelection, type EditorState, type Transaction } from '@codemirror/state';
import type { KeyBinding } from '@codemirror/view';
import { t } from '../i18n.svelte';

export type StateCommand = (target: {
  state: EditorState;
  dispatch: (tr: Transaction) => void;
}) => boolean;

export type Mark = 'bold' | 'italic' | 'strike' | 'code';
export type Block = 'paragraph' | 'h1' | 'h2' | 'h3' | 'bullet' | 'ordered' | 'task' | 'quote';

const MARKERS: Record<Mark, string> = { bold: '**', italic: '*', strike: '~~', code: '`' };

/** Wraps the selection in the mark's markers, or removes them when it is already wrapped. */
export function toggleMark(mark: Mark): StateCommand {
  const m = MARKERS[mark];
  return ({ state, dispatch }) => {
    dispatch(
      state.update(
        state.changeByRange((range) => {
          const doc = state.doc;
          const len = m.length;
          if (!range.empty) {
            const before = doc.sliceString(Math.max(0, range.from - len), range.from);
            const after = doc.sliceString(range.to, Math.min(doc.length, range.to + len));
            // `*` must not be taken from a `**` pair (italic inside bold).
            const extra = (s: string) => (m === '*' ? s === '*' : false);
            const outerBefore = doc.sliceString(Math.max(0, range.from - len - 1), Math.max(0, range.from - len));
            const outerAfter = doc.sliceString(range.to + len, Math.min(doc.length, range.to + len + 1));
            if (before === m && after === m && !(extra(outerBefore) && extra(outerAfter))) {
              return {
                changes: [
                  { from: range.from - len, to: range.from },
                  { from: range.to, to: range.to + len },
                ],
                range: EditorSelection.range(range.from - len, range.to - len),
              };
            }
            const text = doc.sliceString(range.from, range.to);
            if (text.length >= 2 * len && text.startsWith(m) && text.endsWith(m)) {
              return {
                changes: [
                  { from: range.from, to: range.from + len },
                  { from: range.to - len, to: range.to },
                ],
                range: EditorSelection.range(range.from, range.to - 2 * len),
              };
            }
          }
          return {
            changes: [
              { from: range.from, insert: m },
              { from: range.to, insert: m },
            ],
            range: EditorSelection.range(range.anchor + len, range.head + len),
          };
        }),
        { userEvent: 'input.format', scrollIntoView: true },
      ),
    );
    return true;
  };
}

/** `[selection](https://)` with the address selected; `[](https://)` with the cursor in `[]`. */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  dispatch(
    state.update(
      state.changeByRange((range) => {
        const text = state.doc.sliceString(range.from, range.to);
        const url = 'https://';
        const insert = `[${text}](${url})`;
        if (range.empty) {
          return {
            changes: { from: range.from, insert },
            range: EditorSelection.cursor(range.from + 1),
          };
        }
        const start = range.from + text.length + 3;
        return {
          changes: { from: range.from, to: range.to, insert },
          range: EditorSelection.range(start, start + url.length),
        };
      }),
      { userEvent: 'input.format', scrollIntoView: true },
    ),
  );
  return true;
};

const PREFIX = /^(\s*)(#{1,6} |[-*+] \[[ xX]\] |[-*+] |\d+[.)] |> )?/;

function kindOf(prefix: string | undefined): Block {
  if (!prefix) return 'paragraph';
  if (prefix.startsWith('#')) {
    const n = prefix.length - 1;
    return n === 1 ? 'h1' : n === 2 ? 'h2' : n === 3 ? 'h3' : 'paragraph';
  }
  if (prefix.startsWith('>')) return 'quote';
  if (/^[-*+] \[/.test(prefix)) return 'task';
  if (/^\d/.test(prefix)) return 'ordered';
  return 'bullet';
}

function prefixFor(kind: Block, index: number): string {
  switch (kind) {
    case 'h1':
      return '# ';
    case 'h2':
      return '## ';
    case 'h3':
      return '### ';
    case 'bullet':
      return '- ';
    case 'ordered':
      return `${index + 1}. `;
    case 'task':
      return '- [ ] ';
    case 'quote':
      return '> ';
    default:
      return '';
  }
}

/** Sets the block kind of every selected line; applying the line's own kind clears it. */
export function setBlock(kind: Block): StateCommand {
  return ({ state, dispatch }) => {
    const doc = state.doc;
    const first = doc.lineAt(state.selection.main.from).number;
    const last = doc.lineAt(state.selection.main.to).number;
    const lines = [];
    for (let n = first; n <= last; n++) lines.push(doc.line(n));
    const same = lines.every((l) => kindOf(PREFIX.exec(l.text)?.[2]) === kind);
    const target: Block = same ? 'paragraph' : kind;
    const changes = lines.map((l, i) => {
      const match = PREFIX.exec(l.text);
      const indent = match?.[1] ?? '';
      const oldPrefix = match?.[2] ?? '';
      return {
        from: l.from + indent.length,
        to: l.from + indent.length + oldPrefix.length,
        insert: prefixFor(target, i),
      };
    });
    dispatch(state.update({ changes, userEvent: 'input.format', scrollIntoView: true }));
    return true;
  };
}

// Inserts `text` on the current line when it is empty, otherwise on a new line after it.
// `cursor` is the offset inside `text` where the cursor goes.
function insertBlock(text: string, cursor: number): StateCommand {
  return ({ state, dispatch }) => {
    const line = state.doc.lineAt(state.selection.main.head);
    const empty = line.text.trim() === '';
    const from = empty ? line.from : line.to;
    const insert = empty ? text : `\n${text}`;
    const at = from + (empty ? 0 : 1) + cursor;
    dispatch(
      state.update({
        changes: { from, to: line.to, insert },
        selection: EditorSelection.cursor(at),
        userEvent: 'input.format',
        scrollIntoView: true,
      }),
    );
    return true;
  };
}

export const insertCodeBlock: StateCommand = (target) => insertBlock('```\n\n```', 4)(target);

export const insertTable: StateCommand = (target) => {
  const col = t('Colonne');
  const header = `| ${col} | ${col} |`;
  const separator = '| --- | --- |';
  const body = '|  |  |';
  return insertBlock(`${header}\n${separator}\n${body}`, header.length + separator.length + 2 + 2)(target);
};

export const insertDivider: StateCommand = (target) => insertBlock('---', 3)(target);

export const formatKeymap: KeyBinding[] = [
  { key: 'Mod-b', run: toggleMark('bold') },
  { key: 'Mod-i', run: toggleMark('italic') },
  { key: 'Mod-e', run: toggleMark('code') },
  { key: 'Mod-k', run: insertLink },
];
