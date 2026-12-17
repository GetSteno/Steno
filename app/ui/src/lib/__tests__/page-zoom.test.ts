// The page zoom mirror (`pageZoom.ts`): the same steps as Tauri's zoom hotkeys, written to
// `--page-zoom` so that the offsets clearing the macOS window buttons stay in screen pixels.
import { afterEach, describe, expect, it } from 'vitest';
import { nextZoom, trackPageZoom } from '../pageZoom';

const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => new KeyboardEvent('keydown', { key: k, ...mods });
const zoomVar = (root: HTMLElement) => Number(root.style.getPropertyValue('--page-zoom'));

describe('nextZoom', () => {
  it('follows ⌘− / ⌘+ / ⌘0 by steps of 0.2 on macOS', () => {
    expect(nextZoom(1, key('-', { metaKey: true }), 'macos')).toBeCloseTo(0.8);
    expect(nextZoom(0.8, key('-', { metaKey: true }), 'macos')).toBeCloseTo(0.6);
    expect(nextZoom(1, key('=', { metaKey: true }), 'macos')).toBeCloseTo(1.2);
    expect(nextZoom(1, key('+', { metaKey: true }), 'macos')).toBeCloseTo(1.2);
    expect(nextZoom(0.4, key('0', { metaKey: true }), 'macos')).toBe(1);
  });
  it('stays between 0.2 and 10', () => {
    expect(nextZoom(0.2, key('-', { metaKey: true }), 'macos')).toBeCloseTo(0.2);
    expect(nextZoom(10, key('+', { metaKey: true }), 'macos')).toBe(10);
  });
  it('ignores other keys and the wrong modifier', () => {
    expect(nextZoom(1, key('k', { metaKey: true }), 'macos')).toBeNull();
    expect(nextZoom(1, key('-', { ctrlKey: true }), 'macos')).toBeNull();
    expect(nextZoom(1, key('-'), 'macos')).toBeNull();
    // Ctrl elsewhere, as Tauri does.
    expect(nextZoom(1, key('-', { ctrlKey: true }), 'linux')).toBeCloseTo(0.8);
  });
});

describe('trackPageZoom', () => {
  let stop: (() => void) | undefined;
  afterEach(() => stop?.());

  it('writes the zoom to --page-zoom on each zoom key and on ctrl + wheel', () => {
    const root = document.createElement('div');
    stop = trackPageZoom(window, root, 'macos');
    expect(zoomVar(root)).toBe(1);
    window.dispatchEvent(key('-', { metaKey: true }));
    window.dispatchEvent(key('-', { metaKey: true }));
    expect(zoomVar(root)).toBeCloseTo(0.6);
    // A trackpad pinch: ctrl + wheel, up zooms in.
    window.dispatchEvent(Object.assign(new Event('mousewheel'), { ctrlKey: true, deltaY: -1 }));
    expect(zoomVar(root)).toBeCloseTo(0.8);
    window.dispatchEvent(key('0', { metaKey: true }));
    expect(zoomVar(root)).toBe(1);
    stop();
    stop = undefined;
    window.dispatchEvent(key('-', { metaKey: true }));
    expect(zoomVar(root)).toBe(1);
  });
});
