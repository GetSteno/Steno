// The zoom mirror is started once with the page (`main.ts`), like Tauri's own zoom counter: a zoom
// during the first-run wizard, before the shell exists, still counts once the shell shows, and the
// shell mounting again does not start it over. Runs the whole app on the fake backend.
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { navigate } from '../router.svelte';
import { trackPageZoom } from '../pageZoom';
import App from '../../App.svelte';

let component: ReturnType<typeof mount> | null = null;
let stop: (() => void) | null = null;
let target: HTMLElement;
const showModal = HTMLDialogElement.prototype.showModal;
const scrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  Element.prototype.scrollIntoView = () => {};
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});
afterEach(async () => {
  if (component) await unmount(component);
  component = null;
  stop?.();
  stop = null;
  target.remove();
  document.documentElement.style.removeProperty('--page-zoom');
  HTMLDialogElement.prototype.showModal = showModal;
  Element.prototype.scrollIntoView = scrollIntoView;
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
  await tick();
}

const zoomOut = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', metaKey: true, bubbles: true }));
const zoom = () => Number(document.documentElement.style.getPropertyValue('--page-zoom'));

it('a zoom during the first-run wizard still counts once the shell shows', async () => {
  // What `main.ts` does at page load, in the macOS main window.
  stop = trackPageZoom();
  navigate('/onboarding');
  component = mount(App, { target });
  await settle();
  expect(target.querySelector('.shell')).toBeNull();
  zoomOut();
  zoomOut();
  expect(zoom()).toBeCloseTo(0.6);

  navigate('/today');
  await settle();
  expect(target.querySelector('.shell')).not.toBeNull();
  expect(zoom()).toBeCloseTo(0.6);
  zoomOut();
  expect(zoom()).toBeCloseTo(0.4);

  // The shell unmounted and mounted again: the count goes on.
  navigate('/onboarding');
  await settle();
  navigate('/today');
  await settle();
  expect(target.querySelector('.shell')).not.toBeNull();
  expect(zoom()).toBeCloseTo(0.4);
});
