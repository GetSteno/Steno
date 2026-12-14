// Import of a transcript made by another tool (WebVTT, SubRip, text, Markdown) as a meeting: the
// file is picked (system dialog in the app, a path typed elsewhere) or dropped on the window, read
// and parsed by the core, then the import window (`TranscriptImportDialog`) shows what it holds and
// asks for its title, date, project, confidentiality and context. The import itself is immediate.
import { api, isTauri } from './api';
import { toastError } from './ui.svelte';
import type { TranscriptPreview } from './types';

/** Extensions offered for import (as `inbound::transcript::EXTENSIONS` in the core). */
export const TRANSCRIPT_EXTENSIONS = ['vtt', 'srt', 'txt', 'md', 'markdown'];

/** Whether `path` names a transcript Sténo imports (by its extension). */
export function isTranscriptPath(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 && TRANSCRIPT_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase());
}

export const transcripts = $state<{
  /** The window is open. */
  open: boolean;
  /** The file chosen, once the core has read it. */
  preview: TranscriptPreview | null;
  /** Outside the app: no file dialog, the window asks for the path. */
  askPath: boolean;
}>({ open: false, preview: null, askPath: false });

/** Opens the import window on the file at `path` once the core has read it. */
export async function openTranscriptPath(path: string): Promise<void> {
  try {
    transcripts.preview = await api.inspectTranscript(path);
    transcripts.askPath = false;
    transcripts.open = true;
  } catch (e) {
    toastError(e);
  }
}

/** « Import a transcript… »: the system's file dialog in the app; elsewhere, the window asks for a path. */
export async function pickTranscript(): Promise<void> {
  const path = isTauri ? await api.pickTranscript().catch((e) => (toastError(e), null)) : null;
  if (path) return openTranscriptPath(path);
  if (!isTauri) {
    transcripts.preview = null;
    transcripts.askPath = true;
    transcripts.open = true;
  }
}

export function closeTranscriptImport(): void {
  transcripts.open = false;
  transcripts.preview = null;
  transcripts.askPath = false;
}
