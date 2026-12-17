import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Unlisten } from '../api';

// Each window runs the same page, and the core addresses some events to one window only
// (`emit_to`). Tauri still delivers those to a page that listens without a target: the island
// followed the main window's `steno://navigate` and showed the whole interface.

type Target = { kind: string; label?: string };
type Listener = { event: string; target: Target; handler: (e: unknown) => void };

const listeners: Listener[] = [];

/** The part of Tauri a window's page talks to, for the window `label`. */
function installTauri(label: string) {
  const callbacks = new Map<number, (e: unknown) => void>();
  vi.stubGlobal('__TAURI_INTERNALS__', {
    metadata: { currentWindow: { label }, currentWebview: { windowLabel: label, label } },
    transformCallback: (cb: (e: unknown) => void) => {
      callbacks.set(callbacks.size + 1, cb);
      return callbacks.size;
    },
    invoke: async (cmd: string, args: { event: string; target: Target; handler: number }) => {
      if (cmd !== 'plugin:event|listen') return null;
      return listeners.push({ event: args.event, target: args.target, handler: callbacks.get(args.handler)! });
    },
  });
}

/** Tauri's rule (`match_any_or_filter`): `to` is a window's label, or null for every window. */
function emit(event: string, payload: unknown, to: string | null) {
  for (const l of listeners) {
    if (l.event !== event) continue;
    if (to === null || l.target.kind === 'Any' || l.target.label === to) l.handler({ event, id: 0, payload });
  }
}

async function listenIn(label: string, event: 'steno://navigate' | 'steno://meetings', cb: (p: unknown) => void): Promise<Unlisten> {
  installTauri(label);
  const { onEvent } = await import('../api');
  const off = onEvent(event, cb);
  await vi.waitFor(() => expect(listeners).toHaveLength(1));
  return off;
}

beforeEach(() => {
  listeners.length = 0;
  vi.resetModules();
  return () => vi.unstubAllGlobals();
});

describe('events addressed to one window', () => {
  it.each(['island', 'tray'])('the %s window ignores an event sent to the main window', async (label) => {
    const cb = vi.fn();
    await listenIn(label, 'steno://navigate', cb);
    emit('steno://navigate', { route: '/meetings/synthetic' }, 'main');
    expect(cb).not.toHaveBeenCalled();
  });

  it('the main window gets it', async () => {
    const cb = vi.fn();
    await listenIn('main', 'steno://navigate', cb);
    emit('steno://navigate', { route: '/meetings/synthetic' }, 'main');
    expect(cb).toHaveBeenCalledExactlyOnceWith({ route: '/meetings/synthetic' });
  });

  it('every window gets an event sent to all', async () => {
    const cb = vi.fn();
    await listenIn('island', 'steno://meetings', cb);
    emit('steno://meetings', null, null);
    expect(cb).toHaveBeenCalledOnce();
  });
});
