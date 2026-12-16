import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Permissions } from '../types';
import { ShortcutRecording, SHORTCUT_REFUSAL } from '../shortcuts';
import ShortcutRecorder from '../components/ShortcutRecorder.svelte';

const mocks = vi.hoisted(() => ({ getPermissions: vi.fn(), openPermissionSettings: vi.fn(async () => null) }));
vi.mock('../platform', async (orig) => ({ ...(await orig<typeof import('../platform')>()), isMac: true, isWindows: false, isLinux: false }));
vi.mock('../api', () => ({
  isTauri: false,
  api: new Proxy({}, { get: (_, k: string) => (k in mocks ? mocks[k as keyof typeof mocks] : async () => null) }),
  onEvent: () => () => {},
  onResync: () => () => {},
  openExternal: () => {},
}));

const k = (key: string, code: string, timeStamp = 0) => ({ key, code, timeStamp });

describe('ShortcutRecording', () => {
  it('records modifiers and a key at once', () => {
    const r = new ShortcutRecording(true);
    expect(r.keydown(k('Control', 'ControlLeft'))).toBeNull();
    expect(r.keydown(k('Alt', 'AltLeft'))).toBeNull();
    expect(r.keydown(k('d', 'KeyD'))).toEqual({ text: 'Ctrl+Alt+D' });
    const r2 = new ShortcutRecording(true);
    r2.keydown(k('Control', 'ControlLeft'));
    expect(r2.keydown(k('d', 'KeyD'))).toEqual({ text: 'Ctrl+D' });
  });

  it('refuses three modifiers with a key', () => {
    const r = new ShortcutRecording(true);
    for (const m of ['Control', 'Alt', 'Shift']) r.keydown(k(m, m));
    expect(r.keydown(k('k', 'KeyK'))).toEqual({ error: SHORTCUT_REFUSAL });
  });

  it('refuses modifiers only', () => {
    const r = new ShortcutRecording(true);
    r.keydown(k('Control', 'ControlLeft'));
    r.keydown(k('Alt', 'AltLeft'));
    expect(r.keyup(k('Control', 'ControlLeft'))).toBeNull();
    expect(r.keyup(k('Alt', 'AltLeft'))).toEqual({ error: SHORTCUT_REFUSAL });
  });

  it('records a double press within 400 ms', () => {
    const r = new ShortcutRecording(true);
    r.keydown(k('Alt', 'AltLeft', 0));
    expect(r.keyup(k('Alt', 'AltLeft', 80))).toBeNull();
    expect(r.keydown(k('Alt', 'AltLeft', 300))).toEqual({ text: 'Alt+Alt' });
  });

  it('refuses a lone tap once the window is over, then starts again', () => {
    const r = new ShortcutRecording(true);
    r.keydown(k('Alt', 'AltLeft', 0));
    r.keyup(k('Alt', 'AltLeft', 80));
    expect(r.expire(400)).toBeNull();
    expect(r.expire(401)).toEqual({ error: SHORTCUT_REFUSAL });
    r.keydown(k('Alt', 'AltLeft', 1000));
    r.keyup(k('Alt', 'AltLeft', 1050));
    expect(r.keydown(k('Alt', 'AltLeft', 1200))).toEqual({ text: 'Alt+Alt' });
  });

  it('does not take a second press that comes too late', () => {
    const r = new ShortcutRecording(true);
    r.keydown(k('Shift', 'ShiftLeft', 0));
    r.keyup(k('Shift', 'ShiftLeft', 50));
    expect(r.keydown(k('Shift', 'ShiftLeft', 500))).toBeNull();
  });

  it('refuses a key alone and cancels on Escape alone', () => {
    expect(new ShortcutRecording(true).keydown(k('s', 'KeyS'))).toEqual({ error: SHORTCUT_REFUSAL });
    expect(new ShortcutRecording(true).keydown(k('Escape', 'Escape'))).toEqual({ cancelled: true });
  });

  it('keeps recording after a refused key alone, and so can be cancelled', () => {
    const r = new ShortcutRecording(true);
    expect(r.keydown(k('s', 'KeyS'))).toEqual({ error: SHORTCUT_REFUSAL });
    expect(r.keydown(k('Escape', 'Escape'))).toEqual({ cancelled: true });
  });

  it('names Meta after the system and the keys as the plugin does', () => {
    const mac = new ShortcutRecording(true);
    mac.keydown(k('Meta', 'MetaLeft'));
    expect(mac.keydown(k(' ', 'Space'))).toEqual({ text: 'Cmd+Space' });
    const other = new ShortcutRecording(false);
    other.keydown(k('Meta', 'MetaLeft'));
    expect(other.keydown(k(' ', 'Space'))).toEqual({ text: 'Super+Space' });
    for (const [code, name] of [['F5', 'F5'], ['ArrowUp', 'Up'], ['Digit1', '1']] as const) {
      const r = new ShortcutRecording(true);
      r.keydown(k('Control', 'ControlLeft'));
      expect(r.keydown(k('x', code))).toEqual({ text: `Ctrl+${name}` });
    }
  });

  it('refuses Fn with a key', () => {
    const r = new ShortcutRecording(true);
    r.keydown(k('Fn', 'Fn'));
    expect(r.keydown(k('F5', 'F5'))).toEqual({ error: SHORTCUT_REFUSAL });
  });
});

let target: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

async function render(value: string) {
  mocks.getPermissions.mockResolvedValue({ accessibility: 'denied', available: true, platform: 'macos' } as Permissions);
  component = mount(ShortcutRecorder, { target, props: { label: 'Aparté (maintenir)', value, onchange: () => {} } });
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
  await tick();
}

beforeEach(() => {
  mocks.openPermissionSettings.mockClear();
  target = document.createElement('div');
  document.body.appendChild(target);
});
afterEach(async () => {
  if (component) await unmount(component);
  component = null;
  target.remove();
});

describe('ShortcutRecorder', () => {
  it('accessibility hint for double-press shortcuts', async () => {
    await render('Alt+Alt');
    expect(target.textContent).toContain('Autorisation Accessibilité nécessaire');
    const button = [...target.querySelectorAll('button')].find((b) => b.textContent?.includes('Ouvrir les Réglages Système'));
    button?.click();
    expect(mocks.openPermissionSettings).toHaveBeenCalledWith('accessibility');
  });

  it('shows no hint for a key combination', async () => {
    await render('Ctrl+Alt+Space');
    expect(target.textContent).not.toContain('Accessibilité');
  });

  it('shows Désactivé for an empty value', async () => {
    await render('');
    expect(target.textContent).toContain('Désactivé');
  });
});
