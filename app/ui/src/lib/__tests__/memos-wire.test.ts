// What `api.updateMemo` puts on the wire: the Tauri app cannot tell an absent `projectId` from
// `null`, so `projectId: null` must travel with `clearProject: true`.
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

import { api } from '../api';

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
