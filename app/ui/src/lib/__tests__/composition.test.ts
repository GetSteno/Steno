import { describe, expect, it } from 'vitest';
import { composing } from '../composition';

// WebKit sends the Enter that confirms an input method's text after `compositionend`, with
// `isComposing` false and `keyCode` 229: the guard must still see it as the input method's.
// Still to confirm on a Mac with a Japanese or Pinyin input source.

const key = (k: string, init: KeyboardEventInit & { keyCode?: number } = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  if (init.keyCode !== undefined) Object.defineProperty(e, 'keyCode', { value: init.keyCode });
  return e;
};
const nextTask = () => new Promise((r) => setTimeout(r, 0));

describe('composing', () => {
  it('is false for a plain Enter or Escape', () => {
    expect(composing(key('Enter'))).toBe(false);
    expect(composing(key('Escape'))).toBe(false);
  });

  it('is true during a composition, and for a key the input method handles (keyCode 229)', () => {
    expect(composing(key('Enter', { isComposing: true }))).toBe(true);
    expect(composing(key('Enter', { keyCode: 229 }))).toBe(true);
    expect(composing(key('Process', { keyCode: 229 }))).toBe(true);
  });

  it('is true for an Enter or Escape in the same task right after compositionend, false after it', async () => {
    const field = document.createElement('input');
    document.body.appendChild(field);
    try {
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }));
      expect(composing(key('Enter'))).toBe(true);
      expect(composing(key('Escape'))).toBe(true);
      await nextTask();
      expect(composing(key('Enter'))).toBe(false);
      expect(composing(key('Escape'))).toBe(false);
    } finally {
      field.remove();
    }
  });
});
