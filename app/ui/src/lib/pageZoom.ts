// The macOS main window's page zoom, as `--page-zoom` on <html>.
//
// On macOS, ⌘+ / ⌘− / ⌘0 and ctrl + wheel (a trackpad pinch) zoom the main window's page
// through Tauri's injected script (`zoomHotkeysEnabled`, on the `main` window only), which sets
// WKWebView's page zoom. The page cannot read that value (WebKit's `devicePixelRatio` does not
// follow it), so this mirrors the script: same events, same steps, same bounds (tauri
// `src/webview/scripts/zoom-hotkey.js`). Like the script, it starts at 1 when the page loads, so
// it is started once then (`main.ts`), never by a screen that mounts later (the first-run wizard
// comes before the shell).
//
// Only there: on Windows Tauri does not inject that script (WebView2 zooms by its own steps), and
// only macOS has window buttons that keep their size while the page zooms. The CSS divides by it
// what must stay in screen pixels, under `html.native-vibrancy` only (`Shell.svelte`).

const STEP = 0.2;
const MIN = 0.2;
const MAX = 10;

const clamp = (z: number) => Math.min(Math.max(z, MIN), MAX);

/** The zoom after a key press (⌘ with `-`, `=`, `+`, `0`), or `null` when the key does not zoom. */
export function nextZoom(level: number, e: KeyboardEvent): number | null {
  if (!e.metaKey) return null;
  if (e.key === '-') return clamp(level - STEP);
  if (e.key === '=' || e.key === '+') return clamp(level + STEP);
  if (e.key === '0') return 1;
  return null;
}

/** Follows the zoom on `target` and writes it to `root`; returns the function that stops. */
export function trackPageZoom(target: Window = window, root: HTMLElement = document.documentElement): () => void {
  let level = 1;
  const write = () => root.style.setProperty('--page-zoom', String(level));
  const onkey = (e: Event) => {
    const z = nextZoom(level, e as KeyboardEvent);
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

/** The Tauri window this page runs in (`main`, `tray`, `island`), read as `getCurrentWindow` does. */
export function currentWindowLabel(): string | undefined {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } }).__TAURI_INTERNALS__;
  return internals?.metadata?.currentWindow?.label;
}

/** Whether this page mirrors the zoom: the main window, in the macOS app (`nativeVibrancy`). */
export function mirrorsZoom(macApp: boolean, label: string | undefined): boolean {
  return macApp && label === 'main';
}
