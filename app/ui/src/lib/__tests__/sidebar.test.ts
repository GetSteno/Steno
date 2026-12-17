import { describe, expect, it } from 'vitest';
import { STORAGE_KEY, SidebarController, readCollapsed, writeCollapsed, type SidebarState } from '../sidebar';

function make(collapsed = true) {
  const changes: SidebarState[] = [];
  const saved: boolean[] = [];
  const c = new SidebarController({ collapsed, onChange: (s) => changes.push(s), persist: (v) => saved.push(v) });
  return { c, changes, saved };
}

describe('mémorisation', () => {
  it('lit et écrit « 1 » / « 0 »', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(readCollapsed(s)).toBe(false);
    writeCollapsed(s, true);
    expect(store.get(STORAGE_KEY)).toBe('1');
    expect(readCollapsed(s)).toBe(true);
    writeCollapsed(s, false);
    expect(readCollapsed(s)).toBe(false);
  });

  it('tolère un stockage absent ou qui lève', () => {
    const bad = { getItem: () => { throw new Error('refusé'); }, setItem: () => { throw new Error('refusé'); } };
    expect(readCollapsed(bad)).toBe(false);
    expect(() => writeCollapsed(bad, true)).not.toThrow();
    expect(readCollapsed(null)).toBe(false);
  });
});

describe('expanded and collapsed (icon rail)', () => {
  it('collapse and expand are saved', () => {
    const { c, saved } = make(false);
    expect(c.mode).toBe('expanded');
    expect(c.visible).toBe(true);
    c.collapse();
    expect(c.mode).toBe('collapsed');
    expect(c.collapsed).toBe(true);
    // Collapsed is the rail: no overlay.
    expect(c.peek).toBe('hidden');
    expect(c.visible).toBe(false);
    c.expand();
    expect(c.mode).toBe('expanded');
    expect(saved).toEqual([true, false]);
  });

  it('toggle switches between the two saved modes', () => {
    const { c, saved } = make(false);
    c.toggle();
    expect(c.mode).toBe('collapsed');
    c.toggle();
    expect(c.mode).toBe('expanded');
    expect(saved).toEqual([true, false]);
  });

  it('no overlay in a wide window', () => {
    const { c, changes } = make(true);
    c.show();
    expect(c.peek).toBe('hidden');
    expect(changes).toEqual([]);
  });

  it('the controller has no hover API', () => {
    const { c } = make();
    for (const name of ['edgeEnter', 'edgeLeave', 'panelEnter', 'panelLeave', 'pin']) expect(name in c, name).toBe(false);
  });
});

describe('narrow window (text zoomed in)', () => {
  it('narrow window shows collapsed without changing the saved mode', () => {
    const { c, changes, saved } = make(false);
    c.setNarrow(true);
    expect(c.mode).toBe('collapsed');
    expect(c.visible).toBe(false);
    expect(changes).toEqual([{ mode: 'collapsed', peek: 'hidden' }]);
    c.setNarrow(true);
    expect(changes).toHaveLength(1);
    c.setNarrow(false);
    expect(c.mode).toBe('expanded');
    expect(saved).toEqual([]);
  });

  it('toggle in a narrow window opens and closes the overlay', () => {
    const { c, saved } = make(false);
    c.setNarrow(true);
    expect(c.peek).toBe('hidden');
    c.toggle();
    expect(c.peek).toBe('shown');
    expect(c.visible).toBe(true);
    expect(c.mode).toBe('collapsed');
    c.toggle();
    expect(c.peek).toBe('hidden');
    expect(c.mode).toBe('collapsed');
    expect(saved).toEqual([]);
  });

  it('dismiss closes the overlay (Escape, navigation)', () => {
    const { c } = make(true);
    c.setNarrow(true);
    c.toggle();
    c.dismiss();
    expect(c.peek).toBe('hidden');
    expect(c.mode).toBe('collapsed');
  });

  it('a collapsed saved mode stays collapsed when wide again', () => {
    const { c } = make(true);
    c.setNarrow(true);
    c.toggle();
    c.setNarrow(false);
    expect(c.mode).toBe('collapsed');
    expect(c.peek).toBe('hidden');
  });
});
