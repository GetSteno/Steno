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
 * The start of a line (after any `>` or list markers) that could begin a block of its own: HTML,
 * a setext underline, a list item, a rule, a table row, a quote, a heading, a fence or a link
 * definition. Inside a paragraph CommonMark reads such a line as text (or as the paragraph's
 * underline); cut there, it would start that block. A transcript's `[00:00:01]` stays eligible.
 */
const MAY_START_BLOCK = /^[ \t]*(?:[<=\-+*_|>#`~]|\d{1,9}[.)](?:\s|$)|\[[^\]]*\]:)/;
/** A next line that makes the line before it part of a block: a setext underline or a delimiter row. */
const UNDERLINE = /^(?:=+|-+)[ \t]*$/;

/**
 * Whether a paragraph line may start a new block: about one line in 16, chosen by its first
 * characters and its length. As it depends on the line alone, typing elsewhere, even a line break,
 * leaves the other blocks where they were, so the parser can reuse them.
 */
export function startsBlock(text: string): boolean {
  let h = text.length | 0;
  for (let i = 0, n = Math.min(text.length, 32); i < n; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x5bd1e995);
  return h >>> 28 === 0;
}

/** What the `@lezer/markdown` extension below reads of the parser's objects. */
type MarkdownExtension = {
  parseBlock: {
    name: string;
    endLeaf(cx: { peekLine(): string }, line: { text: string; pos: number }, leaf: { content: string }): boolean;
  }[];
  parseInline: { name: string; before: string; parse(cx: { offset: number; end: number }, next: number, pos: number): number }[];
};

/** Lines seen in each block being parsed, and whether it is a table (its second line a delimiter row). */
const leaves = new WeakMap<object, { lines: number; table: boolean }>();

/**
 * Whether the paragraph may end before `line` without changing what the lines are: `line` would
 * not start another block, and the line after it does not make it a heading or a table's header.
 * A lazy continuation line of a quote (one without `>`) may still start the new paragraph outside
 * the quote: the tree changes, but nothing shows, as the quote's look is drawn per `>` line.
 */
function mayCut(cx: { peekLine(): string }, content: string): boolean {
  if (MAY_START_BLOCK.test(content.slice(0, 1_100))) return false;
  const next = cx.peekLine().slice(0, 1_100).replace(/^[ \t>]*/, '').trim();
  return !UNDERLINE.test(next) && !DELIMITER_ROW.test(next);
}

const longBlocks: MarkdownExtension = {
  parseBlock: [
    {
      name: 'LongParagraph',
      // Asked for each line that would continue the block.
      endLeaf: (cx, line, leaf) => {
        const content = line.text.slice(line.pos);
        let seen = leaves.get(leaf);
        if (!seen) leaves.set(leaf, (seen = { lines: 1, table: leaf.content.includes('|') && DELIMITER_ROW.test(content.trim()) }));
        seen.lines++;
        if (seen.lines > SPLIT_MAX_LINES) return mayCut(cx, content);
        // A table is never cut by its content: its rows would show as text.
        return !seen.table && seen.lines > SPLIT_MIN_LINES && startsBlock(content) && mayCut(cx, content);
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
