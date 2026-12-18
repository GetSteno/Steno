// One line of a note read as plain text, as the core reads it for lists and for the title of a note
// without one (`plain_line`, `crates/steno-core/src/db/plain_line.rs`): the lists get it from the
// core already; the editor's own label, a search hit's excerpt and the fake backend (`mock.ts`) read
// it here. Both follow the cases of `fixtures/notes/plain-lines.json`, and read a line in time
// linear in its length, whatever it holds. Characters are code points, classes are Rust's
// (`char::is_whitespace`: White_Space, `char::is_alphanumeric`: Alphabetic or a number).

const SPACE = /^\p{White_Space}$/u;
const WORD = /^[\p{Alphabetic}\p{N}]$/u;
const PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const isSpace = (c: string | undefined) => c === undefined || SPACE.test(c);
const isWord = (c: string | undefined) => c !== undefined && WORD.test(c);
const trimStart = (s: string) => s.replace(/^\p{White_Space}+/u, '');
const trimEnd = (s: string) => s.replace(/\p{White_Space}+$/u, '');
const trim = (s: string) => trimEnd(trimStart(s));

/** At most this many digits make an ordered list mark, as CommonMark. */
const LIST_DIGITS = 9;

/** One line of a note as plain text, trimmed: see the core's `plain_line`. */
export function plainLine(line: string): string {
  const rest = blockText(trim(line.startsWith('﻿') ? line.slice(1) : line));
  if (rest === null) return '';
  return trim(inlineText(rest));
}

/** `line` (trimmed) without its block marks, or null when it is only a mark. */
function blockText(line: string): string | null {
  let s = line;
  for (;;) {
    const before = s.length;
    if (s.startsWith('>')) s = trimStart(s.slice(1));
    s = listMark(s) ?? s;
    if (s.length === before) break;
  }
  if (isFence(s) || ['-', '*', '_', '='].some((c) => only(s, c))) return null;
  let hashes = 0;
  while (hashes < 7 && s[hashes] === '#') hashes++;
  if (hashes >= 1 && hashes <= 6 && isSpace(firstChar(s.slice(hashes)))) {
    s = trim(s.slice(hashes));
    // A closing run: `# Titre ##`, not `# C#`.
    const end = s.replace(/#+$/, '');
    if (end === '' || isSpace(lastChar(end))) s = trimEnd(end);
  }
  return s;
}

const firstChar = (s: string): string | undefined => s.codePointAt(0) !== undefined ? String.fromCodePoint(s.codePointAt(0)!) : undefined;
const lastChar = (s: string): string | undefined => (s === '' ? undefined : [...s.slice(-2)].at(-1));

/** Whether `s` is three or more `c` and nothing else but spaces. */
function only(s: string, c: string): boolean {
  let count = 0;
  for (const x of s) {
    if (x === c) count++;
    else if (!SPACE.test(x)) return false;
  }
  return count >= 3;
}

/** Whether `s` opens or closes a fenced code block: three or more `` ` `` (then no `` ` ``) or `~`. */
function isFence(s: string): boolean {
  let backticks = 0;
  while (s[backticks] === '`') backticks++;
  return (backticks >= 3 && !s.slice(backticks).includes('`')) || s.startsWith('~~~');
}

/** `s` after a list item mark and the task box after it, if it starts with one followed by a space or nothing. */
function listMark(s: string): string | null {
  let digits = 0;
  while (digits <= LIST_DIGITS && s[digits] >= '0' && s[digits] <= '9') digits++;
  let mark: number;
  if (s[0] === '-' || s[0] === '+' || s[0] === '*') mark = 1;
  else if (digits >= 1 && digits <= LIST_DIGITS && (s[digits] === '.' || s[digits] === ')')) mark = digits + 1;
  else return null;
  const after = s.slice(mark);
  if (!isSpace(firstChar(after))) return null;
  const rest = trimStart(after);
  for (const task of ['[ ]', '[x]', '[X]']) {
    if (rest.startsWith(task) && isSpace(firstChar(rest.slice(task.length)))) return trimStart(rest.slice(task.length));
  }
  return rest;
}

const NONE = Number.MAX_SAFE_INTEGER;

/** The inline text of `s`: see `plainLine`. Where what each character opens closes is found once, before reading. */
function inlineText(s: string): string {
  const chars = [...s];
  const n = chars.length;
  const escaped = chars.map(() => false);
  for (let i = 1; i < n; i++) escaped[i] = chars[i - 1] === '\\' && !escaped[i - 1];
  const nextBracket = new Array<number>(n + 1).fill(n);
  const nextAngle = new Array<number>(n + 1).fill(n);
  for (let i = n - 1; i >= 0; i--) {
    nextBracket[i] = chars[i] === ']' && !escaped[i] ? i : nextBracket[i + 1];
    nextAngle[i] = chars[i] === '>' ? i : nextAngle[i + 1];
  }
  const parenClose = new Array<number>(n).fill(NONE);
  const open: number[] = [];
  for (let i = 0; i < n; i++) {
    if (chars[i] === '(' && !escaped[i]) open.push(i);
    else if (chars[i] === ')' && !escaped[i] && open.length) parenClose[open.pop()!] = i;
  }
  // Backtick runs: a run opens a code span closed by the next run of the same length.
  const runs: [number, number][] = [];
  for (let i = 0; i < n; ) {
    if (chars[i] === '`') {
      let len = 0;
      while (chars[i + len] === '`') len++;
      if (!escaped[i]) runs.push([i, len]);
      i += len;
    } else i++;
  }
  const byLen = new Map<number, number[]>();
  for (const [start, len] of runs) {
    const queue = byLen.get(len);
    if (queue) queue.push(start);
    else byLen.set(len, [start]);
  }
  const heads = new Map<number, number>();
  const codeClose = new Map<number, number>();
  let after = 0;
  for (const [start, len] of runs) {
    if (start < after) continue;
    const queue = byLen.get(len)!;
    let h = heads.get(len) ?? 0;
    while (h < queue.length && queue[h] <= start) h++;
    if (h < queue.length) {
      codeClose.set(start, queue[h]);
      after = queue[h] + len;
      h++;
    }
    heads.set(len, h);
  }

  const link = (i: number, to: number): [number, number] | null => {
    const o = chars[i] === '!' ? i + 1 : i;
    if (o >= to || chars[o] !== '[') return null;
    const close = nextBracket[o + 1];
    if (close + 1 >= to || chars[close + 1] !== '(') return null;
    const end = parenClose[close + 1];
    return end < to ? [close, end + 1] : null;
  };

  const text = (from: number, to: number): string => {
    let out = '';
    let i = from;
    while (i < to) {
      const c = chars[i];
      if (c === '\\' && i + 1 < to && PUNCTUATION.test(chars[i + 1])) {
        out += chars[i + 1];
        i += 2;
      } else if (c === '`') {
        let len = 0;
        while (i + len < to && chars[i + len] === '`') len++;
        const close = codeClose.get(i);
        if (close !== undefined && close + len <= to) {
          out += codeText(chars.slice(i + len, close));
          i = close + len;
        } else {
          out += chars.slice(i, i + len).join('');
          i += len;
        }
      } else if (c === '*' || c === '_' || c === '~') {
        let run = 0;
        while (i + run < to && chars[i + run] === c) run++;
        const before = i > from ? chars[i - 1] : undefined;
        const next = i + run < to ? chars[i + run] : undefined;
        const mark =
          c === '~' ? run === 2 && !(isSpace(before) && isSpace(next)) : !(isSpace(before) && isSpace(next)) && !(isWord(before) && isWord(next));
        if (!mark) out += chars.slice(i, i + run).join('');
        i += run;
      } else if (c === '[' || c === '!') {
        const l = link(i, to);
        if (l) {
          out += text(c === '!' ? i + 2 : i + 1, l[0]);
          i = l[1];
        } else {
          out += c;
          i++;
        }
      } else if (c === '<') {
        const close = Math.min(nextAngle[i + 1], to);
        if (close < to && autolink(chars, i + 1, close)) {
          out += chars.slice(i + 1, close).join('');
          i = close + 1;
        } else {
          out += c;
          i++;
        }
      } else if (c === 'h' && (i === from || !isWord(chars[i - 1])) && bareAddress(chars, i, to)) {
        while (i < to && !SPACE.test(chars[i])) out += chars[i++];
      } else {
        out += c;
        i++;
      }
    }
    return out;
  };
  return text(0, n);
}

/** A code span's text: as typed, one space each side left out when both are there and it is not only spaces. */
function codeText(inside: string[]): string {
  const strip = inside.length >= 2 && inside[0] === ' ' && inside[inside.length - 1] === ' ' && inside.some((c) => c !== ' ');
  return (strip ? inside.slice(1, -1) : inside).join('');
}

/**
 * Whether `chars[from..to]`, an autolink's inside, is a URI (`scheme:` then no space) or an email
 * address, without `<` or a space (read once: the insides of successive `<` do not overlap past
 * their first space or `<`).
 */
function autolink(chars: string[], from: number, to: number): boolean {
  if (from === to) return false;
  let at = false;
  for (let i = from; i < to; i++) {
    if (SPACE.test(chars[i]) || chars[i] === '<') return false;
    if (chars[i] === '@') at = true;
  }
  let scheme = 0;
  while (from + scheme < to && /^[A-Za-z0-9+.-]$/.test(chars[from + scheme])) scheme++;
  return (scheme >= 2 && scheme <= 32 && chars[from + scheme] === ':') || at;
}

/** Whether `chars[i..to]` starts with a bare web address (`http://` or `https://`). */
function bareAddress(chars: string[], i: number, to: number): boolean {
  return ['http://', 'https://'].some((p) => i + p.length <= to && chars.slice(i, i + p.length).join('') === p);
}
