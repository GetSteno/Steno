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

// Number of consecutive `ch` characters going away from `pos` (backwards or forwards).
function runLength(state: EditorState, pos: number, ch: string, dir: -1 | 1): number {
  const doc = state.doc;
  let n = 0;
  while (true) {
    const at = dir < 0 ? pos - n - 1 : pos + n;
    if (at < 0 || at >= doc.length || doc.sliceString(at, at + 1) !== ch) return n;
    n++;
  }
}

// Whether the mark is on, given the runs of its character on each side of the text. Bold and
// italic share `*`: a run of 1 or 3 includes italic, 2 or 3 includes bold.
function isOn(mark: Mark, left: number, right: number): boolean {
  const n = Math.min(left, right);
  if (mark === 'italic') return n % 2 === 1;
  if (mark === 'code') return n >= 1;
  return n >= 2;
}

type Change = { from: number; to: number; insert?: string };

/**
 * Wraps the selection in the mark's markers, or removes them when it is already wrapped. A
 * selection over several lines is handled line by line (markdown does not span line breaks);
 * empty lines are skipped.
 */
export function toggleMark(mark: Mark): StateCommand {
  const m = MARKERS[mark];
  const ch = m[0];
  const len = m.length;
  return ({ state, dispatch }) => {
    dispatch(
      state.update(
        state.changeByRange((range) => {
          if (range.empty) {
            return {
              changes: { from: range.from, insert: m + m },
              range: EditorSelection.cursor(range.from + len),
            };
          }
          const doc = state.doc;
          const changes: Change[] = [];
          for (let n = doc.lineAt(range.from).number; n <= doc.lineAt(range.to).number; n++) {
            const line = doc.line(n);
            const a = Math.max(line.from, range.from);
            const b = Math.min(line.to, range.to);
            if (doc.sliceString(a, b).trim() === '') continue;
            const outer = isOn(mark, runLength(state, a, ch, -1), runLength(state, b, ch, 1));
            const text = doc.sliceString(a, b);
            const inner =
              !outer &&
              text.length >= 2 * len &&
              isOn(mark, runLength(state, a, ch, 1), runLength(state, b, ch, -1));
            if (outer) {
              changes.push({ from: a - len, to: a }, { from: b, to: b + len });
            } else if (inner) {
              changes.push({ from: a, to: a + len }, { from: b - len, to: b });
            } else {
              changes.push({ from: a, to: a, insert: m }, { from: b, to: b, insert: m });
            }
          }
          if (changes.length === 0) return { range };
          const delta = (pos: number, strict: boolean) =>
            changes
              .filter((c) => (strict ? c.from < pos : c.to <= pos))
              .reduce((sum, c) => sum + (c.insert?.length ?? 0) - (c.to - c.from), 0);
          return {
            changes,
            range: EditorSelection.range(
              range.from + delta(range.from, false),
              range.to + delta(range.to, true),
            ),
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

/**
 * Sets the block kind of every selected line; applying the line's own kind clears it. The cursor
 * keeps its place in the line's text: inside the old prefix or at either end of it (an empty line,
 * for one), it goes after the new prefix, so typing goes on after the marker. In the indentation
 * before the prefix, it stays where it is.
 */
export function setBlock(kind: Block): StateCommand {
  return ({ state, dispatch }) => {
    const doc = state.doc;
    const { from, to } = state.selection.main;
    const first = doc.lineAt(from).number;
    // A triple-click selects the line and its line break: `to` is then the next line's start.
    const last = doc.lineAt(to > from && doc.lineAt(to).from === to ? to - 1 : to).number;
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
    const set = state.changes(changes);
    // A position inside or at either end of a replaced prefix lands after the new one; any other
    // position just follows the text. CodeMirror's default mapping would leave a cursor sitting
    // where the prefix is inserted before it.
    const map = (pos: number) => {
      const c = changes.find((ch) => ch.from <= pos && pos <= ch.to);
      return c ? set.mapPos(c.to, 1) : set.mapPos(pos, 1);
    };
    const selection = EditorSelection.create(
      state.selection.ranges.map((r) => EditorSelection.range(map(r.anchor), map(r.head))),
      state.selection.mainIndex,
    );
    dispatch(state.update({ changes: set, selection, userEvent: 'input.format', scrollIntoView: true }));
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
  const newlines = 2;
  const insideFirstCell = 2; // after "| "
  const cursor = header.length + separator.length + newlines + insideFirstCell;
  return insertBlock(`${header}\n${separator}\n${body}`, cursor)(target);
};

export const insertDivider: StateCommand = (target) => insertBlock('---', 3)(target);

export const formatKeymap: KeyBinding[] = [
  { key: 'Mod-b', run: toggleMark('bold') },
  { key: 'Mod-i', run: toggleMark('italic') },
  { key: 'Mod-e', run: toggleMark('code') },
  { key: 'Mod-k', run: insertLink },
];
