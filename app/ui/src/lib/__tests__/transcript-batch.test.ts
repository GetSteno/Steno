import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptBatchPreview } from '../types';
import { batch, closeTranscriptBatch, isGranolaExportPath, openBatchPath, openTranscriptBatch } from '../transcriptImport.svelte';
import { toasts } from '../ui.svelte';
import TranscriptBatchDialog from '../components/TranscriptBatchDialog.svelte';

const env = vi.hoisted(() => ({ tauri: true }));
const mocks = vi.hoisted(() => ({
  pickTranscriptBatch: vi.fn(),
  inspectTranscriptBatch: vi.fn(),
  importTranscriptBatch: vi.fn(),
  listProjects: vi.fn(),
}));
vi.mock('../api', () => ({
  get isTauri() {
    return env.tauri;
  },
  api: {
    pickTranscriptBatch: (...a: unknown[]) => mocks.pickTranscriptBatch(...a),
    inspectTranscriptBatch: (...a: unknown[]) => mocks.inspectTranscriptBatch(...a),
    importTranscriptBatch: (...a: unknown[]) => mocks.importTranscriptBatch(...a),
    listProjects: (...a: unknown[]) => mocks.listProjects(...a),
  },
  onEvent: () => () => {},
}));

const preview: TranscriptBatchPreview = {
  path: '/home/demo/granola-export.csv',
  name: 'granola-export.csv',
  source: 'granola_csv',
  truncated: false,
  items: [
    { key: 'row-2', title: 'Point Orion', started_at: '2026-10-05T14:00:00+02:00', sentences: 3, notes: true, participants: 2, granola: true, existing: null, error: null },
    { key: 'row-3', title: 'Revue budget Hublot', started_at: '2026-10-06T09:30:00+02:00', sentences: 0, notes: true, participants: 1, granola: true, existing: 'm-1', error: null },
    { key: 'row-4', title: 'Note Granola 3', started_at: null, sentences: 0, notes: false, participants: 0, granola: false, existing: null, error: 'Ni transcription ni notes dans cette note.' },
    { key: 'row-5', title: 'Atelier recette', started_at: null, sentences: 2, notes: false, participants: 0, granola: true, existing: null, error: null },
  ],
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

const boxes = () => [...target.querySelectorAll<HTMLInputElement>('ul input[type="checkbox"]')];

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
  closeTranscriptBatch();
  toasts.list = [];
});

afterEach(() => {
  for (const c of components.splice(0)) unmount(c);
  target.remove();
});

describe('transcript batch', () => {
  it('knows a Granola export by its extension', () => {
    expect(isGranolaExportPath('/a/granola-export.CSV')).toBe(true);
    for (const p of ['/a/b.vtt', '/a/Granola', '/a/b.csv.md']) expect(isGranolaExportPath(p)).toBe(false);
  });

  it('explains how to export from Granola, then picks a folder or an export', async () => {
    components.push(mount(TranscriptBatchDialog, { target }));
    openTranscriptBatch();
    await settle();
    expect(target.textContent).toContain('Generate CSV');
    expect(target.textContent).toContain('ne se connecte pas à son service');
    mocks.pickTranscriptBatch.mockResolvedValue('/home/demo/Granola');
    mocks.inspectTranscriptBatch.mockResolvedValue({ ...preview, path: '/home/demo/Granola', name: 'Granola', source: 'folder' });
    button('Choisir un dossier…').click();
    await settle();
    expect(mocks.pickTranscriptBatch).toHaveBeenCalledWith(true);
    expect(mocks.inspectTranscriptBatch).toHaveBeenCalledWith('/home/demo/Granola');
    expect(target.textContent).toContain('Dossier · 4 éléments');
  });

  it('outside the app asks for the path', async () => {
    env.tauri = false;
    components.push(mount(TranscriptBatchDialog, { target }));
    openTranscriptBatch();
    await settle();
    expect(target.querySelector('input[aria-label="Chemin du dossier ou de l’export (.csv)"]')).not.toBeNull();
    expect(() => button('Choisir un dossier…')).toThrow();
  });

  it('lists the items, only the importable ones chosen, and imports the chosen ones', async () => {
    components.push(mount(TranscriptBatchDialog, { target }));
    mocks.inspectTranscriptBatch.mockResolvedValue(preview);
    await openBatchPath(preview.path);
    await settle();
    expect(batch.open).toBe(true);
    expect(target.textContent).toContain('Export Granola · 4 éléments · 2 non importables ou déjà présents');
    expect(target.textContent).toContain('Déjà importée');
    expect(target.textContent).toContain('Ni transcription ni notes dans cette note.');
    expect(boxes().map((b) => [b.checked, b.disabled])).toEqual([[true, false], [false, true], [false, true], [true, false]]);
    // One left out.
    boxes()[3].click();
    await settle();
    mocks.importTranscriptBatch.mockResolvedValue({ created: ['m-2'], existing: 0, failed: [] });
    button('Importer 1 réunion').click();
    await settle();
    expect(mocks.importTranscriptBatch).toHaveBeenCalledWith(preview.path, ['row-2'], { projectId: null, confidential: false });
    expect(batch.open).toBe(false);
    expect(toasts.list.map((x) => x.text)).toContain('1 réunion importée.');
  });

  it('shows what could not be imported', async () => {
    components.push(mount(TranscriptBatchDialog, { target }));
    mocks.inspectTranscriptBatch.mockResolvedValue(preview);
    await openBatchPath(preview.path);
    await settle();
    mocks.importTranscriptBatch.mockResolvedValue({ created: ['m-2'], existing: 0, failed: [{ key: 'row-5', title: 'Atelier recette', error: 'Ce projet est archivé.' }] });
    button('Importer 2 réunions').click();
    await settle();
    expect(batch.open).toBe(true);
    expect(target.textContent).toContain('1 élément n’a pas pu être importé');
    expect(target.textContent).toContain('Ce projet est archivé.');
    button('Fermer').click();
    await settle();
    expect(batch.open).toBe(false);
  });

  it('a folder the core refuses says why and opens nothing', async () => {
    components.push(mount(TranscriptBatchDialog, { target }));
    mocks.inspectTranscriptBatch.mockRejectedValue('Ni un dossier ni un export Granola (.csv).');
    await openBatchPath('/home/demo/photo.png');
    await settle();
    expect(batch.open).toBe(false);
    expect(toasts.list.map((x) => x.text).join(' ')).toContain('Ni un dossier ni un export Granola');
  });
});
