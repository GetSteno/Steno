import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLang } from '../i18n.svelte';
import ShortcutRecorder from '../components/ShortcutRecorder.svelte';

vi.mock('../platform', async (orig) => ({ ...(await orig<typeof import('../platform')>()), platform: 'linux', isMac: false, isWindows: false, isLinux: true }));
vi.mock('../api', () => ({
  isTauri: false,
  api: new Proxy({}, { get: () => async () => null }),
  onEvent: () => () => {},
  onResync: () => () => {},
  openExternal: () => {},
}));

let component: ReturnType<typeof mount> | null = null;
let target: HTMLElement;

async function render(value: string) {
  target = document.createElement('div');
  document.body.appendChild(target);
  component = mount(ShortcutRecorder, { target, props: { label: 'Aparté (maintenir)', value, onchange: () => {} } });
  flushSync();
  await tick();
  return target.textContent ?? '';
}

afterEach(async () => {
  setLang('fr');
  if (component) await unmount(component);
  component = null;
  target.remove();
});

describe('Fn note on Linux', () => {
  it('says that Fn twice only works on a Mac, in both languages', async () => {
    expect(await render('Fn+Fn')).toContain('Fn deux fois ne marche que sur Mac.');
    if (component) await unmount(component);
    target.remove();
    setLang('en');
    expect(await render('Fn+Fn')).toContain('Fn twice only works on a Mac.');
  });

  it('is not shown for another double press, nor the Windows note', async () => {
    const text = await render('Alt+Alt');
    expect(text).not.toContain('Fn deux fois');
    expect(text).not.toContain('Sous Windows');
  });
});

describe('shortcut label on Linux', () => {
  it('keeps the key names, not the macOS symbols, as « En direct » shows them', async () => {
    for (const [value, shown] of [
      ['Ctrl+Alt+S', 'Ctrl+Alt+S'],
      ['Alt+Alt', 'Alt Alt'],
      ['Ctrl+Alt+Space', 'Ctrl+Alt+Espace'],
      ['Ctrl+Shift+K', 'Ctrl+Maj+K'],
    ]) {
      await render(value);
      expect(target.querySelector('.val')?.textContent?.trim()).toBe(shown);
      if (component) await unmount(component);
      component = null;
      target.remove();
    }
  });
});
