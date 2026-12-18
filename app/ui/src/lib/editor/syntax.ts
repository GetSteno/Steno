// Where a position sits in the note's syntax tree, for the menus and commands that stay out of
// some kinds of text (code, links).
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

/** Code: inline code, fenced code and indented code. */
export const CODE: ReadonlySet<string> = new Set(['InlineCode', 'FencedCode', 'CodeBlock']);

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>;

/**
 * Whether `pos` is inside one of the nodes named in `names` (the text just before it, so a
 * position right after a code span's closing mark is still in it). Reads the tree as parsed so
 * far: a part of a very large note not parsed yet counts as outside.
 */
export function insideNode(state: EditorState, pos: number, names: ReadonlySet<string>): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent)
    if (names.has(n.name)) return true;
  return false;
}
