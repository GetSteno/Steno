import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoSummary, MemosChanged } from '../types';
import MemoTags from '../components/MemoTags.svelte';

// A note's tags in its editor: the tags it suggests are read again only when tags may have
// changed, never at each save of the text (#1111).

const mocks = vi.hoisted(() => ({
  listTags: vi.fn(),
  handlers: new Map<string, Set<(p: unknown) => void>>(),
}));
vi.mock('../api', () => ({
  isTauri: false,
  api: new Proxy({}, { get: (_, k: string) => (k === 'listTags' ? mocks.listTags : async () => null) }),
  onEvent: (name: string, f: (p: unknown) => void) => {
    const set = mocks.handlers.get(name) ?? new Set();
    set.add(f);
    mocks.handlers.set(name, set);
    return () => set.delete(f);
  },
  onResync: () => () => {},
}));

const memo: MemoSummary = {
  id: 1, title: 'Atelier du jeudi', first_line: '', excerpt: '', project_id: null, confidential: false, source: 'typed', tags: ['idée'],
  created_at: '2026-12-10T11:00:00+01:00', updated_at: '2026-12-10T11:20:00+01:00', revision: 1,
};
const emit = (ev: MemosChanged) => {
  for (const f of mocks.handlers.get('steno://memos') ?? []) f(ev);
};
async function settle() {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
  await tick();
}

let target: HTMLElement;
let component: ReturnType<typeof mount> | undefined;
beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  mocks.handlers.clear();
  mocks.listTags.mockReset();
  mocks.listTags.mockResolvedValue([{ tag: 'idée', meetings: 0, memos: 1 }]);
});
afterEach(async () => {
  if (component) await unmount(component);
  component = undefined;
  target.remove();
});

describe('MemoTags', () => {
  it('reloads known tags on a meta or bulk event, not on a body event', async () => {
    component = mount(MemoTags, { target, props: { memoId: 1, tags: ['idée'] } });
    await settle();
    expect(mocks.listTags).toHaveBeenCalledTimes(1);
    emit({ id: 1, change: 'body', memo, write_id: null, links_changed: false });
    await settle();
    expect(mocks.listTags).toHaveBeenCalledTimes(1);
    emit({ id: 1, change: 'meta', memo, write_id: null, links_changed: false });
    await settle();
    expect(mocks.listTags).toHaveBeenCalledTimes(2);
    emit({ id: null, change: 'meta', memo: null, write_id: null, links_changed: false });
    await settle();
    expect(mocks.listTags).toHaveBeenCalledTimes(3);
    emit({ id: 1, change: 'deleted', memo: null, write_id: null, links_changed: false });
    await settle();
    expect(mocks.listTags).toHaveBeenCalledTimes(4);
  });
});
