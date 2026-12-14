import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptPreview } from '../types';
import { closeTranscriptImport, isTranscriptPath, openTranscriptPath, pickTranscript, transcripts } from '../transcriptImport.svelte';
import { toasts } from '../ui.svelte';
import TranscriptImportDialog from '../components/TranscriptImportDialog.svelte';

const env = vi.hoisted(() => ({ tauri: true }));
const mocks = vi.hoisted(() => ({
  pickTranscript: vi.fn(),
  inspectTranscript: vi.fn(),
  importTranscript: vi.fn(),
  listProjects: vi.fn(),
}));
vi.mock('../api', () => ({
  get isTauri() {
    return env.tauri;
  },
  api: {
    pickTranscript: () => mocks.pickTranscript(),
    inspectTranscript: (...a: unknown[]) => mocks.inspectTranscript(...a),
    importTranscript: (...a: unknown[]) => mocks.importTranscript(...a),
    listProjects: (...a: unknown[]) => mocks.listProjects(...a),
  },
  onEvent: () => () => {},
}));

const preview: TranscriptPreview = {
  path: '/home/demo/atelier-hublot.vtt', file_name: 'atelier-hublot.vtt', size: 1_240, format: 'vtt', title: 'atelier-hublot',
  started_at: '2026-10-05T14:00:00+02:00', sentences: 5, speakers: ['Inès Moreau', 'Sacha Lefèvre'], notes: false, timed: true,
  duration: 24, existing: null,
};

let target: HTMLElement;
const components: ReturnType<typeof mount>[] = [];

async function settle() {
  for (let i = 0; i < 4; i++) {
    await tick();
    await Promise.resolve();
  }
  flushSync();
}

function button(name: string): HTMLButtonElement {
  const b = [...target.querySelectorAll('button')].find((x) => x.textContent?.trim() === name);
  if (!b) throw new Error(`no button ${name}`);
  return b;
}

beforeEach(() => {
  env.tauri = true;
  location.hash = '#/meetings';
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.open = false;
  };
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.listProjects.mockResolvedValue([]);
  target = document.createElement('div');
  document.body.appendChild(target);
  closeTranscriptImport();
  toasts.list = [];
});

afterEach(() => {
  for (const c of components.splice(0)) unmount(c);
  target.remove();
});

describe('transcript import', () => {
  it('knows transcripts by their extension', () => {
    for (const p of ['/a/b.vtt', 'C:\\x\\Point.SRT', '/a/notes.txt', '/a/n.md', '/a/n.markdown']) expect(isTranscriptPath(p)).toBe(true);
    for (const p of ['/a/b.m4a', '/a/b.steno', '/a/.vtt', '/a/vtt', '/a/b.docx']) expect(isTranscriptPath(p)).toBe(false);
  });

  it('shows what the file holds and imports it, then opens the meeting', async () => {
    components.push(mount(TranscriptImportDialog, { target }));
    mocks.inspectTranscript.mockResolvedValue(preview);
    mocks.importTranscript.mockResolvedValue({ meeting_id: '2026-10-05-1400-atelier-hublot', created: true });
    await openTranscriptPath(preview.path);
    await settle();
    expect(target.textContent).toContain('WebVTT · 5 phrases · 2 intervenants · horodatée');
    expect(target.textContent).toContain('Inès Moreau, Sacha Lefèvre');
    button('Importer').click();
    await settle();
    expect(mocks.importTranscript).toHaveBeenCalledWith(preview.path, expect.objectContaining({ title: 'atelier-hublot', confidential: false }));
    expect(transcripts.open).toBe(false);
    expect(location.hash).toBe('#/meetings/2026-10-05-1400-atelier-hublot');
    expect(toasts.list.map((t) => t.text)).toContain('Transcription importée.');
  });

  it('offers to open the meeting a file was already imported into', async () => {
    components.push(mount(TranscriptImportDialog, { target }));
    mocks.inspectTranscript.mockResolvedValue({ ...preview, format: 'md', existing: '2026-10-01-0900-point' });
    await openTranscriptPath('/home/demo/point.md');
    await settle();
    expect(target.textContent).toContain('Cette transcription a déjà été importée');
    expect([...target.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Importer')).toBe(false);
    button('Ouvrir la réunion').click();
    await settle();
    expect(location.hash).toBe('#/meetings/2026-10-01-0900-point');
    expect(mocks.importTranscript).not.toHaveBeenCalled();
  });

  it('asks for the path outside the app, and reports a refused file without opening the window', async () => {
    env.tauri = false;
    await pickTranscript();
    expect(mocks.pickTranscript).not.toHaveBeenCalled();
    expect(transcripts.open && transcripts.askPath).toBe(true);
    closeTranscriptImport();
    mocks.inspectTranscript.mockRejectedValue(new Error('aucune phrase trouvée dans ce fichier'));
    await openTranscriptPath('/home/demo/vide.srt');
    expect(transcripts.open).toBe(false);
    expect(toasts.list.map((t) => t.text).join(' ')).toContain('aucune phrase trouvée');
  });

  it('opens the system dialog in the app, and does nothing when it is cancelled', async () => {
    mocks.pickTranscript.mockResolvedValue(null);
    await pickTranscript();
    expect(transcripts.open).toBe(false);
    mocks.pickTranscript.mockResolvedValue(preview.path);
    mocks.inspectTranscript.mockResolvedValue(preview);
    await pickTranscript();
    expect(mocks.inspectTranscript).toHaveBeenCalledWith(preview.path);
    expect(transcripts.open).toBe(true);
  });
});
