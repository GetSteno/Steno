// The markdown language of the note editor: `markdownLanguage` (GFM and the rest) with bounds that
// keep typing cheap in a very large note. The parser reads a whole paragraph again on every key
// typed in it, and CodeMirror only reuses an unfinished syntax tree up to its last blank line: a
// 1 MiB note without blank lines (a pasted log, one very long line) made each key cost tens of
// milliseconds. So long paragraphs are parsed in blocks whose ends depend on the text only, the
// tail of a very long line is left plain, and the whole note is parsed once, in small slices.
import { Language, ensureSyntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';

/** UTF-16 units of a block read for inline markup: past them, a longer line shows as plain text. */
export const LONG_BLOCK = 20_000;
/** Lines a paragraph keeps before one of its lines may start a new block. */
export const SPLIT_MIN_LINES = 16;
/** Lines after which a paragraph (or a table) always starts a new block. */
export const SPLIT_MAX_LINES = 1_000;
/** Longest slice of the background parse, in milliseconds: a key typed meanwhile waits at most that. */
const PARSE_SLICE_MS = 8;
/** Pause between two slices where `requestIdleCallback` is missing (WebKit). */
const PARSE_PAUSE_MS = 10;

/** GFM's delimiter row (`| --- | :-: |`), which makes the lines before and after it a table. */
const DELIMITER_ROW = /^\|?(\s*:?-+:?\s*\|)+(\s*:?-+:?\s*)?$/;

/**
 * Whether a paragraph line may start a new block: about one line in 16, chosen by its first
 * characters and its length. As it depends on the line alone, typing elsewhere, even a line break,
 * leaves the other blocks where they were, so the parser can reuse them.
 */
function startsBlock(text: string): boolean {
  let h = text.length;
  for (let i = 0, n = Math.min(text.length, 32); i < n; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return (h & 15) === 0;
}

/** What the `@lezer/markdown` extension below reads of the parser's objects. */
type MarkdownExtension = {
  parseBlock: { name: string; endLeaf(cx: unknown, line: { text: string }, leaf: { content: string }): boolean }[];
  parseInline: { name: string; before: string; parse(cx: { offset: number; end: number }, next: number, pos: number): number }[];
};

/** Lines seen in each block being parsed, and whether it is a table (its second line a delimiter row). */
const leaves = new WeakMap<object, { lines: number; table: boolean }>();

const longBlocks: MarkdownExtension = {
  parseBlock: [
    {
      name: 'LongParagraph',
      // Asked for each line that would continue the block.
      endLeaf: (_cx, line, leaf) => {
        let seen = leaves.get(leaf);
        if (!seen) leaves.set(leaf, (seen = { lines: 1, table: leaf.content.includes('|') && DELIMITER_ROW.test(line.text.trim()) }));
        seen.lines++;
        if (seen.lines > SPLIT_MAX_LINES) return true;
        // A table is never cut by its content: its rows would show as text.
        return !seen.table && seen.lines > SPLIT_MIN_LINES && startsBlock(line.text);
      },
    },
  ],
  // Tried first at each position; past the limit it takes the rest of the block as plain text.
  parseInline: [{ name: 'LongBlockTail', before: 'Escape', parse: (cx, _next, pos) => (pos - cx.offset >= LONG_BLOCK ? cx.end : -1) }],
};

/** `markdownLanguage` with `longBlocks`: same language data, so the markdown commands still apply. */
export const noteMarkdown = new Language(
  markdownLanguage.data,
  (markdownLanguage.parser as typeof markdownLanguage.parser & { configure(ext: MarkdownExtension): typeof markdownLanguage.parser }).configure(longBlocks),
  [],
  'markdown',
);

/**
 * Parses the note to its end, a slice at a time while the page is idle. CodeMirror stops about
 * 100,000 characters past the visible part, and the tree it leaves can only be reused up to its
 * last blank line: without one, each key would parse everything again up to there. A complete
 * tree is reused around the edit, so keys stay cheap.
 */
export const parseToEnd = ViewPlugin.fromClass(
  class {
    private idle: number | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(readonly view: EditorView) {
      this.schedule();
    }

    update(u: ViewUpdate) {
      if (u.docChanged) this.schedule();
    }

    schedule() {
      if (this.idle !== null || this.timer !== null) return;
      if (typeof requestIdleCallback === 'function') this.idle = requestIdleCallback(this.step);
      else this.timer = setTimeout(this.step, PARSE_PAUSE_MS);
    }

    step = () => {
      this.idle = null;
      this.timer = null;
      const { state } = this.view;
      if (syntaxTreeAvailable(state, state.doc.length)) return;
      ensureSyntaxTree(state, state.doc.length, PARSE_SLICE_MS);
      this.schedule();
    };

    destroy() {
      if (this.idle !== null) cancelIdleCallback(this.idle);
      if (this.timer !== null) clearTimeout(this.timer);
    }
  },
);
