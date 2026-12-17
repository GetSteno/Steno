import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ShortcutRecorder from '../components/ShortcutRecorder.svelte';

vi.mock('../platform', async (orig) => ({ ...(await orig<typeof import('../platform')>()), platform: 'windows', isMac: false, isWindows: true, isLinux: false }));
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
  if (component) await unmount(component);
  component = null;
  target.remove();
});

const NOTE = 'Sous Windows, un appui seul sur Alt ou sur Windows ouvre le menu de l’app ou le menu Démarrer.';

describe('Windows note for double presses', () => {
  it.each(['Alt+Alt', 'alt+alt', 'Option+Option', 'Super+Super', 'Cmd+Cmd'])('is shown for %s', async (value) => {
    expect(await render(value)).toContain(NOTE);
  });

  it.each(['Shift+Shift', 'Ctrl+Ctrl', 'Ctrl+Alt+Space', ''])('is not shown for "%s"', async (value) => {
    expect(await render(value)).not.toContain(NOTE);
  });
});

const FN_NOTE = 'Fn deux fois ne marche que sur Mac.';

describe('Fn note', () => {
  it.each(['Fn+Fn', 'fn+fn'])('is shown for %s', async (value) => {
    expect(await render(value)).toContain(FN_NOTE);
  });

  it.each(['Alt+Alt', 'Ctrl+Alt+Space', ''])('is not shown for "%s"', async (value) => {
    expect(await render(value)).not.toContain(FN_NOTE);
  });
});
