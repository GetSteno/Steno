// What `api.updateMemo` puts on the wire: the Tauri app cannot tell an absent `projectId` from
// `null`, so `projectId: null` must travel with `clearProject: true`. What comes back: the note's
// summary (no body), and a `steno://memos` saying which note changed and how.
import { describe, expect, it, vi } from 'vitest';

const wire = vi.hoisted(() => ({ calls: [] as { cmd: string; args?: Record<string, unknown> }[] }));
vi.mock('../mock', async (importOriginal) => {
  const real = await importOriginal<typeof import('../mock')>();
  return {
    ...real,
    createMockBackend: () => {
      const b = real.createMockBackend();
      const invoke = b.invoke.bind(b);
      b.invoke = ((cmd: string, args?: Record<string, unknown>) => {
        wire.calls.push({ cmd, args });
        return invoke(cmd, args);
      }) as typeof b.invoke;
      return b;
    },
  };
});

import { api, onEvent } from '../api';

describe('api.updateMemo wire arguments', () => {
  it('sends clearProject with a null projectId, and neither key for another patch', async () => {
    const m = await api.createMemo({ title: 'Plan', projectId: 1 });
    wire.calls.length = 0;
    await api.updateMemo(m.id, { projectId: null });
    expect(wire.calls).toEqual([{ cmd: 'update_memo', args: { id: m.id, projectId: null, clearProject: true } }]);
    wire.calls.length = 0;
    await api.updateMemo(m.id, { title: 'x' });
    const sent = wire.calls[0]?.args ?? {};
    expect(sent).toEqual({ id: m.id, title: 'x' });
    expect('clearProject' in sent || 'projectId' in sent).toBe(false);
  });
});

describe('update_memo answer and steno://memos payload', () => {
  it('answers with a summary and tells listeners the note, the change and its summary', async () => {
    const m = await api.createMemo({ title: 'Plan', body: 'Trois écrans' });
    const seen: unknown[] = [];
    const off = onEvent('steno://memos', (p) => seen.push(p));
    // The listener is registered once the backend is ready.
    await new Promise((r) => setTimeout(r, 0));
    // The writer's id comes back with its change (#1125).
    const up = await api.updateMemo(m.id, { body: 'Deux salles', writeId: 7 });
    off();
    expect('body' in up).toBe(false);
    expect(up.first_line).toBe('Deux salles');
    expect(seen).toEqual([{ id: m.id, change: 'body', memo: up, write_id: 7, links_changed: false }]);
  });
});

describe('create_memo steno://memos payload', () => {
  it('gives the creating writer its id back, and none to a creation without one (#1155)', async () => {
    const seen: unknown[] = [];
    const off = onEvent('steno://memos', (p) => seen.push(p));
    await new Promise((r) => setTimeout(r, 0));
    const mine = await api.createMemo({ title: 'Atelier', writeId: 8 });
    const theirs = await api.createMemo({ title: 'Relecture' });
    off();
    expect(seen).toEqual([
      expect.objectContaining({ id: mine.id, change: 'body', write_id: 8 }),
      expect.objectContaining({ id: theirs.id, change: 'body', write_id: null }),
    ]);
  });
});
