// The page zoom mirror (`pageZoom.ts`): the same steps as Tauri's zoom hotkeys on macOS, written
// to `--page-zoom` so that the offsets clearing the window buttons stay in screen pixels.
import { afterEach, describe, expect, it } from 'vitest';
import { mirrorsZoom, nextZoom, trackPageZoom } from '../pageZoom';

const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => new KeyboardEvent('keydown', { key: k, ...mods });
const zoomVar = (root: HTMLElement) => Number(root.style.getPropertyValue('--page-zoom'));

describe('nextZoom', () => {
  it('follows ⌘− / ⌘+ / ⌘0 by steps of 0.2', () => {
    expect(nextZoom(1, key('-', { metaKey: true }))).toBeCloseTo(0.8);
    expect(nextZoom(0.8, key('-', { metaKey: true }))).toBeCloseTo(0.6);
    expect(nextZoom(1, key('=', { metaKey: true }))).toBeCloseTo(1.2);
    expect(nextZoom(1, key('+', { metaKey: true }))).toBeCloseTo(1.2);
    expect(nextZoom(0.4, key('0', { metaKey: true }))).toBe(1);
  });
  it('stays between 0.2 and 10', () => {
    expect(nextZoom(0.2, key('-', { metaKey: true }))).toBeCloseTo(0.2);
    expect(nextZoom(10, key('+', { metaKey: true }))).toBe(10);
  });
  it('ignores other keys, and Ctrl (macOS zooms with ⌘ only)', () => {
    expect(nextZoom(1, key('k', { metaKey: true }))).toBeNull();
    expect(nextZoom(1, key('-', { ctrlKey: true }))).toBeNull();
    expect(nextZoom(1, key('-'))).toBeNull();
  });
});

describe('mirrorsZoom', () => {
  it('only in the macOS app, in the main window', () => {
    expect(mirrorsZoom(true, 'main')).toBe(true);
    // The menu bar panel and the island have no zoom keys.
    expect(mirrorsZoom(true, 'tray')).toBe(false);
    expect(mirrorsZoom(true, 'island')).toBe(false);
    // Linux and Windows (and a browser): nothing changes.
    expect(mirrorsZoom(false, 'main')).toBe(false);
    expect(mirrorsZoom(false, undefined)).toBe(false);
  });
});

describe('trackPageZoom', () => {
  let stop: (() => void) | undefined;
  afterEach(() => stop?.());

  it('writes the zoom to --page-zoom on each zoom key and on ctrl + wheel', () => {
    const root = document.createElement('div');
    stop = trackPageZoom(window, root);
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
