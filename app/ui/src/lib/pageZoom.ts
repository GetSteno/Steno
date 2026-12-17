// The main window's page zoom, as `--page-zoom` on <html>.
//
// ⌘+ / ⌘− / ⌘0 (Ctrl elsewhere) and ctrl + wheel (a trackpad pinch) zoom the page through Tauri's
// injected script (`zoomHotkeysEnabled`), which sets WKWebView's page zoom. The page cannot read
// that value (WebKit's `devicePixelRatio` does not follow it), so this mirrors the script: same
// events, same steps, same bounds (tauri `src/webview/scripts/zoom-hotkey.js`). Like the script, it
// starts at 1 when the page loads.
//
// The CSS divides by it what must stay in screen pixels whatever the zoom: the offsets that clear
// the macOS window buttons, which do not zoom with the page (`Shell.svelte`).
import { platform as currentPlatform, type Platform } from './platform';

const STEP = 0.2;
const MIN = 0.2;
const MAX = 10;

const clamp = (z: number) => Math.min(Math.max(z, MIN), MAX);

/** The zoom after a key press, or `null` when the key does not zoom. */
export function nextZoom(level: number, e: KeyboardEvent, platform: Platform = currentPlatform): number | null {
  if (!(platform === 'macos' ? e.metaKey : e.ctrlKey)) return null;
  if (e.key === '-') return clamp(level - STEP);
  if (e.key === '=' || e.key === '+') return clamp(level + STEP);
  if (e.key === '0') return 1;
  return null;
}

/** Follows the zoom on `target` and writes it to `root`; returns the function that stops. */
export function trackPageZoom(
  target: Window = window,
  root: HTMLElement = document.documentElement,
  platform: Platform = currentPlatform,
): () => void {
  let level = 1;
  const write = () => root.style.setProperty('--page-zoom', String(level));
  const onkey = (e: Event) => {
    const z = nextZoom(level, e as KeyboardEvent, platform);
    if (z === null) return;
    level = z;
    write();
  };
  const onwheel = (e: Event) => {
    const w = e as WheelEvent;
    if (!w.ctrlKey) return;
    level = clamp(w.deltaY < 0 ? level + STEP : level - STEP);
    write();
  };
  write();
  target.addEventListener('keydown', onkey);
  target.addEventListener('mousewheel', onwheel);
  return () => {
    target.removeEventListener('keydown', onkey);
    target.removeEventListener('mousewheel', onwheel);
  };
}
