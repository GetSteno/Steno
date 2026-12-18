// A list of notes read from the core while a note is being written can come back after the
// `steno://memos` event of that write: the list read the note as it was before, and, put in place
// of the list the event had patched, it would show the old version until the next event (#1155).
// `MemoReads` remembers the notes that events changed while a read was in flight, and merges them
// into the read's rows when it lands: of the two versions of a note, the newer one stays.
import { recentFirst, type MemoListOrder } from './memos';
import type { MemoPage, MemoSummary, MemosChanged } from './types';

/** How the rows of a read are merged with the notes changed meanwhile (as for [`applyMemoChange`]). */
export type MemoReadOpts = {
  /** Whether a note belongs in the list (its filter); a changed note that no longer does leaves it. */
  keep?: (m: MemoSummary) => boolean;
  /**
   * `recent`: the rows are sorted by (updated_at, id) desc, a changed note missing from the read
   * is added where it sorts. `fixed` (a search, or a later page): rows are only replaced or removed.
   */
  order?: MemoListOrder;
  /** The read holds every note of its list: a changed note sorting after its last row belongs in it. */
  complete?: boolean;
  /** The list never holds more rows. */
  limit?: number;
};

/** One note changed by an event: its summary as stored now, `null` once deleted. */
type Change = { seq: number; memo: MemoSummary | null };

/** The instant of an `updated_at`; a string the browser cannot read counts as the oldest. */
const instant = (at: string) => {
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? -Infinity : ms;
};

/**
 * The notes changed while a list's reads are in flight. One per list (or per screen whose lists
 * listen to the same events): every `steno://memos` event goes to [`saw`], every read of the list
 * through [`read`]. Nothing is kept while no read is in flight.
 */
export class MemoReads {
  /** Events seen, in order: a read compares the number when it started with each change's. */
  private seq = 0;
  private inFlight = 0;
  /** The latest change of each note seen while a read was in flight. */
  private changes = new Map<number, Change>();

  /** A `steno://memos` event. One that names no note, or carries none, is left to the caller (it reloads). */
  saw(ev: MemosChanged): void {
    if (!this.inFlight || ev.id === null) return;
    if (ev.change === 'deleted') this.changes.set(ev.id, { seq: ++this.seq, memo: null });
    else if (ev.memo) this.changes.set(ev.id, { seq: ++this.seq, memo: ev.memo });
  }

  /**
   * Waits for a read started now (`page`: the core's answer to come) and gives its page with the
   * notes changed meanwhile merged in ([`merge`]). `complete` defaults to the page having no next one.
   */
  async read(page: Promise<MemoPage>, opts: MemoReadOpts = {}): Promise<MemoPage> {
    const from = this.seq;
    this.inFlight++;
    try {
      const got = await page;
      // A test backend may answer nothing: given back as it came.
      if (!got) return got;
      return { ...got, memos: this.merge(got.memos, from, { complete: got.next === null, ...opts }) };
    } finally {
      if (--this.inFlight === 0) this.changes.clear();
    }
  }

  /**
   * `rows`, read when [`seq`] was `from`, with the notes changed since: a deleted note leaves, a
   * changed one replaces its row unless the row read is newer (`updated_at` as an instant), and one
   * that no longer passes `keep` leaves. In `recent` order, a changed note the read missed is added
   * where it sorts. One pass over the rows; a sort only when a changed note had to move. The
   * same array is given back when nothing changed during the read.
   */
  private merge(rows: MemoSummary[], from: number, opts: MemoReadOpts): MemoSummary[] {
    const { keep = () => true, order = 'recent', complete = false, limit } = opts;
    const late = new Map<number, MemoSummary | null>();
    for (const [id, c] of this.changes) if (c.seq > from) late.set(id, c.memo);
    if (!late.size) return rows;
    let moved = false;
    const out: MemoSummary[] = [];
    for (const row of rows) {
      if (!late.has(row.id)) {
        out.push(row);
        continue;
      }
      const memo = late.get(row.id) ?? null;
      late.delete(row.id);
      if (memo && instant(memo.updated_at) < instant(row.updated_at)) out.push(row);
      else if (memo && keep(memo)) {
        out.push(memo);
        moved ||= memo.updated_at !== row.updated_at;
      }
    }
    if (order === 'fixed') return out;
    const last = rows.at(-1);
    for (const memo of late.values()) {
      // Sorting after the last row read: it belongs to a page not read yet, unless there is none.
      if (!memo || !keep(memo) || (!complete && last && recentFirst(memo, last) > 0)) continue;
      out.push(memo);
      moved = true;
    }
    if (moved) out.sort(recentFirst);
    return limit === undefined ? out : out.slice(0, limit);
  }
}
