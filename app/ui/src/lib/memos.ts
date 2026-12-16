// Notes outside meetings (#1081): what the list shows for a note.
import type { Memo } from './types';

/** First line of the body that holds text, trimmed; `''` when there is none. */
export function memoFirstLine(m: Pick<Memo, 'body'>): string {
  return m.body.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
}

/** What names a note in a list: its title, else its first line, else its creation date. */
export function memoLabel(m: Pick<Memo, 'title' | 'body' | 'created_at'>, lang: string): string {
  const title = m.title.trim();
  if (title) return title;
  const line = memoFirstLine(m);
  if (line) return line;
  const d = new Date(m.created_at);
  if (!Number.isFinite(d.getTime())) return m.created_at;
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}
