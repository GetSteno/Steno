// Notes outside meetings (#1081): what the list shows for a note.
import { t } from './i18n.svelte';
import { plainLine } from './plainLine';
import type { Memo, MemoSummary, MemosChanged, SearchHit } from './types';

/**
 * First line of a body that holds text, as plain text ([`plainLine`], as the core reads it);
 * `''` when there is none. Only for the editor's own label and a search hit: a list reads
 * `first_line` from the note's summary.
 */
export function memoFirstLine(body: string): string {
  for (const line of body.split('\n')) {
    const text = plainLine(line);
    if (text) return text;
  }
  return '';
}

/** What names a note in a list: its title, else its first line, else its creation date. */
export function memoLabel(m: Pick<MemoSummary, 'title' | 'first_line' | 'created_at'>, lang: string): string {
  const title = m.title.trim();
  if (title) return title;
  const line = m.first_line.trim();
  if (line) return line;
  const d = new Date(m.created_at);
  if (!Number.isFinite(d.getTime())) return m.created_at;
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}

/**
 * The second line of text of a note, for a list: its first line when the note has a title (the
 * label is then the title), its next one otherwise, as the core gives them (plain text already: not
 * read again, an escaped `\*` stays a star), cut at `max` characters with `…`. Empty for a
 * confidential note: its text is never shown in a list.
 */
export function memoExcerpt(m: Pick<MemoSummary, 'title' | 'first_line' | 'excerpt' | 'confidential'>, max = 80): string {
  if (m.confidential) return '';
  const text = (m.title.trim() ? m.first_line : m.excerpt).trim();
  return text.length > max ? text.slice(0, max) + '…' : text;
}

/** What names a note in a mixed list: [`memoLabel`], but an untitled confidential note never gives its text. */
export function memoListLabel(m: Pick<MemoSummary, 'title' | 'first_line' | 'created_at' | 'confidential'>, lang: string): string {
  if (m.confidential && !m.title.trim()) return t('Note confidentielle');
  return memoLabel(m, lang);
}

/**
 * What names a note found by the search, by the rule of [`memoLabel`] with what the hit carries:
 * its title, else the first line of its excerpt (without the ellipsis the excerpt starts with),
 * else its date (`started_at`: when the note was last changed).
 */
export function memoHitLabel(h: Pick<SearchHit, 'title' | 'snippet' | 'started_at'>, lang: string): string {
  return memoLabel({ title: h.title ?? '', first_line: memoFirstLine(h.snippet.replace(/^\s*(…|\.\.\.)/, '')), created_at: h.started_at }, lang);
}

export type MemoListOrder = 'recent' | 'fixed';

/**
 * `recent` order: most recently updated first, then the highest id (as `list_memo_summaries`). By
 * instant: a date carries the offset of when it was written, and its text does not sort across a
 * clock change or a time zone (#1151).
 */
export const recentFirst = (a: MemoSummary, b: MemoSummary) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.id - a.id;

/**
 * The list after one `steno://memos` event, or `null` when the caller must fetch again: the event
 * names no note, or a row left a list that was full at `limit`. `recent`: by (updated_at, id) desc,
 * a row sorting after the last one is left for a later page unless `complete`. `fixed`: rows are
 * only replaced or removed, never inserted or moved (search results).
 */
export function applyMemoChange(
  list: readonly MemoSummary[],
  ev: MemosChanged,
  opts: { keep?: (m: MemoSummary) => boolean; order?: MemoListOrder; complete?: boolean; limit?: number } = {},
): MemoSummary[] | null {
  const { keep = () => true, order = 'recent', complete = false, limit } = opts;
  if (ev.id === null) return null;
  const memo = ev.change === 'deleted' ? null : ev.memo;
  // A change without the note as stored now: nothing to patch with.
  if (ev.change !== 'deleted' && !memo) return null;
  const at = list.findIndex((m) => m.id === ev.id);
  const full = limit !== undefined && list.length >= limit;
  if (!memo || !keep(memo)) {
    if (at < 0) return [...list];
    // The row that would come next is not loaded: only the core knows it.
    if (full) return null;
    return list.filter((_, i) => i !== at);
  }
  if (order === 'fixed') {
    if (at < 0) return [...list];
    const out = [...list];
    out[at] = memo;
    return out;
  }
  const rest = at < 0 ? [...list] : list.filter((_, i) => i !== at);
  const before = rest.findIndex((m) => recentFirst(memo, m) < 0);
  if (before >= 0) rest.splice(before, 0, memo);
  else if (complete) rest.push(memo);
  // Sorting after every loaded row: it belongs to a later page. Moved there from a full list, the
  // row that takes its place is not loaded.
  else if (at >= 0 && full) return null;
  return limit === undefined ? rest : rest.slice(0, limit);
}

/** What the user types in a note: its title and its body. */
export type MemoText = { title: string; body: string };
export type MemoField = keyof MemoText;
const FIELDS: readonly MemoField[] = ['title', 'body'];

/** Wait after the last key before a note is saved, as for the meeting notepad. */
export const MEMO_SAVE_AFTER_MS = 400;
/** The longest wait, for a note of [`MEMO_SAVE_SLOW_FROM`] characters or more. */
const MEMO_SAVE_AFTER_MAX_MS = 1500;
/** Below this size a note waits [`MEMO_SAVE_AFTER_MS`]. */
const MEMO_SAVE_SLOW_AFTER = 100_000;
const MEMO_SAVE_SLOW_FROM = 500_000;

/**
 * Wait after the last key before a note of `chars` characters is saved: [`MEMO_SAVE_AFTER_MS`]
 * below 100,000 characters, 1.5 s from 500,000, linear in between. Each save of a large note
 * serializes and sends all of it: a pause in typing is worth waiting a little longer for.
 */
export function memoSaveDelay(chars: number): number {
  const at = Math.min(Math.max((chars - MEMO_SAVE_SLOW_AFTER) / (MEMO_SAVE_SLOW_FROM - MEMO_SAVE_SLOW_AFTER), 0), 1);
  return Math.round(MEMO_SAVE_AFTER_MS + at * (MEMO_SAVE_AFTER_MAX_MS - MEMO_SAVE_AFTER_MS));
}

/** While the user keeps typing, a note is still saved at least this often (#1149). */
export const MEMO_SAVE_MAX_WAIT_MS = 5_000;
/** Waits before a failed write is tried again, the last one repeated (#1149). */
export const MEMO_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000];
/** The core's limit for a note's text, in UTF-8 bytes (`MAX_BODY_BYTES`). */
export const MEMO_MAX_BODY_BYTES = 1_048_576;
/** From this many bytes the editor says how full the note is. */
export const MEMO_NEAR_FULL_BYTES = Math.floor(MEMO_MAX_BODY_BYTES * 0.9);

/**
 * The size of a body in UTF-8 bytes, as the core counts it, when it may be near the limit; `null`
 * when it is surely below [`MEMO_NEAR_FULL_BYTES`] (a UTF-16 unit is 3 bytes at most): a small
 * note is never encoded to be measured.
 */
export function memoBodyBytes(body: string): number | null {
  if (body.length * 3 < MEMO_NEAR_FULL_BYTES) return null;
  return new TextEncoder().encode(body).length;
}

/** A note with neither a title nor a body (white space aside): the core refuses to create one. */
export const blankMemo = (x: MemoText) => !x.title.trim() && !x.body.trim();

/**
 * What a note is besides its text: what the editor keeps from a read (`Memo`) or a save
 * (`MemoSummary`, which `update_memo` answers with).
 */
export type MemoMeta = Omit<MemoSummary, 'first_line' | 'excerpt'>;

/** What the note editor gives [`MemoAutosave`]: its fields, the API, and where results go. */
export type MemoAutosaveIo = {
  /** The text in the editor now. Costly for a large note: read only when it is needed, never per key. */
  read: () => MemoText;
  /** The size of the body now, in characters, without serializing it (the title is ignored). */
  size: () => number;
  create: (text: MemoText) => Promise<Memo>;
  update: (id: number, patch: Partial<MemoText>) => Promise<MemoSummary>;
  remove: (id: number) => Promise<unknown>;
  /**
   * A write went through: the note as stored now (without its text); `created` for the write that
   * created it; `fields`, the text fields it wrote.
   */
  stored: (m: MemoMeta, created: boolean, fields: readonly MemoField[]) => void;
  /** A write failed after the ones before went through: reported once, not at every try. */
  failed: (e: unknown) => void;
  /**
   * Whether the text is saved: the error of the last write while writes fail (the text is kept
   * and tried again), `null` once one goes through.
   */
  unsaved?: (e: unknown) => void;
  /** The body's size in bytes at each write when it may be near the limit ([`memoBodyBytes`]). */
  bytes?: (n: number | null) => void;
};

/**
 * Saves the note being edited (#1081). Every write, and every reload the editor asks for, goes
 * through one queue: two writes never overlap, the note is created only once however fast the
 * user types, and a reload never reads the note in the middle of one of the editor's own writes.
 *
 * - A new note (`creates`) is created at the first character that is not white space; the text
 *   typed meanwhile is written once the core has answered. After a failed creation, it is tried
 *   again like any save, after the usual wait: not at every key, each failure being reported.
 * - The text is written [`memoSaveDelay`] after the last change ([`typed`]: 400 ms, up to 1.5 s
 *   for a large note), when a field is left and when the editor is ([`save`], [`leave`]); only
 *   the fields that changed are sent. A key reads the text only for a note not created yet.
 * - A note is never written empty. One the user emptied is deleted when the editor is left.
 * - A reload ([`merge`]) changes a field only when it has no unsaved change and no focus; the
 *   value for a focused field waits until it is left ([`blurred`]).
 */
/** The note editors open now, and those still writing after being left (#1124). */
const openSavers = new Set<MemoAutosave>();

/**
 * Writes now what was typed in every open note, without waiting for the save delay; resolves once
 * those writes, and the ones already queued, are done. The app asks for it before quitting.
 */
export async function saveOpenNotes(): Promise<void> {
  await Promise.all([...openSavers].map((s) => s.save()));
}

export class MemoAutosave {
  /** The note, once loaded or created; `null` before. */
  id: number | null = null;
  /** The text as stored: last read or last written. */
  private saved: MemoText = { title: '', body: '' };
  /** Newer stored values seen while their field had focus. */
  private later: Partial<MemoText> = {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private creating = false;
  /** The last creation failed: the next one waits for the usual delay after typing. */
  private createFailed = false;
  /** The user changed the text in this editor (a note only looked at is never deleted). */
  private touched = false;
  /** When the text typed since the last save must be written at the latest (0: nothing waits). */
  private due = 0;
  /** The error of the last write, while writes fail; `null` once one goes through. */
  private failure: unknown = null;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Deleted, or left for good: nothing more is written. */
  private done = false;
  /** Deleted, by the user or when left emptied. */
  private removed = false;
  private readonly creates: boolean;

  constructor(
    private io: MemoAutosaveIo,
    opts: { creates?: boolean } = {},
  ) {
    this.creates = opts.creates ?? true;
    openSavers.add(this);
  }

  /** The note as read from the core: what the editor shows from now on. */
  loaded(m: Memo): void {
    this.id = m.id;
    this.saved = { title: m.title, body: m.body };
    this.later = {};
  }

  /** The user changed the text: saved shortly, or created now for a new note's first character. */
  typed(): void {
    if (this.done) return;
    this.touched = true;
    clearTimeout(this.timer);
    if (this.id === null && this.creates && !this.creating && !this.createFailed && !blankMemo(this.io.read())) {
      void this.save();
      return;
    }
    // After the pause in typing, but never later than the longest wait since the first key.
    const now = Date.now();
    if (!this.due) this.due = now + MEMO_SAVE_MAX_WAIT_MS;
    this.timer = setTimeout(() => void this.save(), Math.min(memoSaveDelay(this.io.size()), Math.max(0, this.due - now)));
  }

  /** Whether the last write failed: the text shown is not saved (kept, and tried again). */
  get failing(): boolean {
    return this.failure !== null;
  }

  /** Writes the text now (after the writes already queued), if it changed. */
  save(): Promise<void> {
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    this.due = 0;
    if (this.id === null && this.creates && !blankMemo(this.io.read())) this.creating = true;
    return this.run(() => this.write()).finally(() => (this.creating = false));
  }

  /** The editor goes away: the text is written, or the note deleted if the user emptied it. */
  leave(): Promise<void> {
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    return this.run(async () => {
      if (this.done) return;
      if (!blankMemo(this.io.read())) await this.write();
      else if (this.id !== null && this.touched) {
        // Not something the user asked for in so many words: a failure (already deleted
        // elsewhere) is not reported.
        await this.io.remove(this.id).catch(() => {});
        this.removed = true;
      }
      this.done = true;
      openSavers.delete(this);
    });
  }

  /**
   * The editor was left, then its text changed (a note created from its `[[` menu got its
   * reference, #1108): writes `body`, after the writes already queued. `false` when there is no
   * note to write it to (never created, or deleted) or the write failed (reported).
   */
  amend(body: string): Promise<boolean> {
    return this.run(async () => {
      if (this.id === null || this.removed) return false;
      try {
        await this.io.update(this.id, { body });
        this.saved.body = body;
        return true;
      } catch (e) {
        this.io.failed(e);
        return false;
      }
    });
  }

  /** Whether the note was deleted, here or elsewhere ([`lost`]). */
  get gone(): boolean {
    return this.removed;
  }

  /** The note was deleted elsewhere: nothing more is written, and leaving deletes nothing. */
  lost(): void {
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    this.removed = this.done = true;
    openSavers.delete(this);
  }

  /** "Supprimer": deletes the note, after the writes already queued; nothing is written after. */
  remove(): Promise<void> {
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    return this.run(async () => {
      if (this.id !== null) await this.io.remove(this.id);
      this.removed = this.done = true;
      openSavers.delete(this);
    });
  }

  /** Runs `job` after the writes and reloads already queued, before the next ones. */
  run<T>(job: () => Promise<T>): Promise<T> {
    const p = this.queue.then(job);
    this.queue = p.catch(() => {});
    return p;
  }

  /**
   * The note read again from the core, or the fields an event carries (a `meta` event: the title):
   * the fields it may change now, with their new value. Only the fields given are looked at. A
   * field with an unsaved change keeps it (written later over the core's copy); a focused one
   * keeps its text until it is left.
   */
  merge(server: Partial<MemoText>, focused: Record<MemoField, boolean>): Partial<MemoText> {
    const local = this.io.read();
    const set: Partial<MemoText> = {};
    for (const f of FIELDS) {
      const value = server[f];
      if (value === undefined) continue;
      delete this.later[f];
      if (local[f] !== this.saved[f] || value === this.saved[f]) continue;
      if (focused[f]) this.later[f] = value;
      else set[f] = this.saved[f] = value;
    }
    return set;
  }

  /** Field `f` was left: the newer stored value to show, if one came while it had focus and it was not changed. */
  blurred(f: MemoField): string | undefined {
    const v = this.later[f];
    delete this.later[f];
    if (v === undefined || this.io.read()[f] !== this.saved[f]) return undefined;
    this.saved[f] = v;
    return v;
  }

  private async write(): Promise<void> {
    if (this.done) return;
    const text = this.io.read();
    // Emptied: nothing to write (leaving deletes it).
    if (blankMemo(text)) return this.succeeded();
    try {
      // Measured here, not at each key: a save of a large note waits 1 s or more already.
      const bytes = memoBodyBytes(text.body);
      this.io.bytes?.(bytes);
      if (bytes !== null && bytes > MEMO_MAX_BODY_BYTES && text.body !== this.saved.body) {
        // The core would refuse it: not sent (a megabyte over IPC for nothing), nor tried again
        // before the user shortens it.
        return this.failedWrite(new Error(t('Note trop longue pour être enregistrée : raccourcissez-la sous 1 Mo.')), false);
      }
      if (this.id === null) {
        if (!this.creates) return;
        let m: Memo;
        try {
          m = await this.io.create(text);
        } catch (e) {
          this.createFailed = true;
          throw e;
        }
        this.createFailed = false;
        this.id = m.id;
        this.saved = text;
        // What the user wrote is now the newest version: nothing from elsewhere waits for a blur.
        this.later = {};
        this.succeeded();
        this.io.stored(m, true, FIELDS);
        // What was typed while the core was creating it.
        return await this.write();
      }
      const patch: Partial<MemoText> = {};
      const fields = FIELDS.filter((f) => text[f] !== this.saved[f]);
      if (!fields.length) return this.succeeded();
      for (const f of fields) patch[f] = text[f];
      const m = await this.io.update(this.id, patch);
      Object.assign(this.saved, patch);
      // A value from elsewhere waiting for these fields to be left is older than this write.
      for (const f of fields) delete this.later[f];
      this.io.stored(m, false, fields);
      this.succeeded();
    } catch (e) {
      this.failedWrite(e);
    }
  }

  /** A write went through, or nothing was left to write: the text shown is saved. */
  private succeeded(): void {
    this.retries = 0;
    if (this.failure === null) return;
    this.failure = null;
    this.io.unsaved?.(null);
  }

  /**
   * A write failed: the text is kept, the failure shown (reported once in a row) and the write
   * tried again a little later ([`MEMO_RETRY_MS`]), unless the user types first.
   */
  private failedWrite(e: unknown, retry = true): void {
    const first = this.failure === null;
    this.failure = e;
    this.io.unsaved?.(e);
    if (first) this.io.failed(e);
    if (this.done || !retry) return;
    clearTimeout(this.retryTimer);
    const wait = MEMO_RETRY_MS[Math.min(this.retries, MEMO_RETRY_MS.length - 1)];
    this.retries++;
    this.retryTimer = setTimeout(() => void this.save(), wait);
  }
}
