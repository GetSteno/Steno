import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { completionStatus, startCompletion } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';
import { navigate } from '../router.svelte';
import App from '../../App.svelte';

// The app's own shortcuts leave the note body's alone: ⌘K there inserts a link instead of
// opening the command palette, and Escape closes the / menu instead of leaving the body.
// Runs the whole app on the fake backend.

let component: ReturnType<typeof mount> | null = null;
let target: HTMLElement;
const showModal = HTMLDialogElement.prototype.showModal;
const close = HTMLDialogElement.prototype.close;
const scrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  // jsdom has neither modal dialogs, `scrollIntoView` (the palette's list) nor
  // `isContentEditable`, which App's Escape handler reads.
  Element.prototype.scrollIntoView = () => {};
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  Object.defineProperty(HTMLElement.prototype, 'isContentEditable', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute('contenteditable') === 'true';
    },
  });
});
afterEach(async () => {
  if (component) await unmount(component);
  component = null;
  target.remove();
  HTMLDialogElement.prototype.showModal = showModal;
  HTMLDialogElement.prototype.close = close;
  Element.prototype.scrollIntoView = scrollIntoView;
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).isContentEditable;
});

async function settle(ms = 0) {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
  if (ms) await new Promise((r) => setTimeout(r, ms));
  await tick();
}

/** A new note: its body has the focus. */
async function newNote(): Promise<EditorView> {
  component = mount(App, { target });
  await settle();
  navigate('/notes/new');
  await settle(30);
  const body = target.querySelector<HTMLElement>('[data-memo-body]')!;
  expect(document.activeElement).toBe(body);
  return EditorView.findFromDOM(body)!;
}

const mod = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
const press = (el: EventTarget, key: string, extra: KeyboardEventInit = {}) => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
  el.dispatchEvent(ev);
  flushSync();
  return ev;
};
const palette = () => document.querySelector('dialog.palette[open]');

describe('Note body shortcuts in the app', () => {
  it('⌘K in the body inserts a link and does not open the command palette', async () => {
    const view = await newNote();
    press(view.contentDOM, 'k', mod);
    await settle();
    expect(view.state.doc.toString()).toBe('[](https://)');
    expect(palette()).toBeNull();
    // Out of the body, ⌘K still opens it.
    view.contentDOM.blur();
    press(document.body, 'k', mod);
    await settle();
    expect(palette()).not.toBeNull();
  });

  it('Escape with the / menu open keeps the focus in the body', async () => {
    const view = await newNote();
    view.dispatch({ changes: { from: 0, insert: '/' }, selection: { anchor: 1 }, userEvent: 'input.type' });
    startCompletion(view);
    await settle(250);
    expect(completionStatus(view.state)).toBe('active');
    press(view.contentDOM, 'Escape');
    expect(completionStatus(view.state)).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
    // With the menu closed, Escape leaves the body as before.
    press(view.contentDOM, 'Escape');
    expect(document.activeElement).not.toBe(view.contentDOM);
  });
});
