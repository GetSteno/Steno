// Opening the transcript panel from the meeting page: a new history entry (Back closes it), and a
// section route loses its section first (Back must not scroll the document back to it).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigate, router } from '../router.svelte';
import { goToTranscript, openTranscript, transcriptLinkClick, transcriptOpening } from '../openTranscript.svelte';

function link(to: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.setAttribute('href', to);
  document.body.append(a);
  return a;
}

/** Clicks `a` with `init`; returns whether the click was cancelled (left to the app). */
function click(a: HTMLAnchorElement, init: MouseEventInit = {}): boolean {
  let prevented = false;
  const onclick = (e: MouseEvent) => {
    transcriptLinkClick(e);
    prevented = e.defaultPrevented;
    // The test runs no real navigation: the link's own default is always cancelled here.
    e.preventDefault();
  };
  a.addEventListener('click', onclick);
  a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
  a.removeEventListener('click', onclick);
  return prevented;
}

describe('openTranscript', () => {
  let replace: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    navigate('/meetings/m1', { replace: true });
    transcriptOpening.byPage = false;
    transcriptOpening.opener = null;
    replace = vi.spyOn(history, 'replaceState');
  });
  afterEach(() => {
    replace.mockRestore();
    document.body.replaceChildren();
  });

  it('adds a history entry, and keeps the bare route under it', () => {
    const before = history.length;
    openTranscript({ segment: '5', sources: '5,6' });
    expect(location.hash).toBe('#/meetings/m1?tab=transcript&segment=5&sources=5%2C6');
    expect(router.route.query).toEqual({ tab: 'transcript', segment: '5', sources: '5,6' });
    expect(history.length).toBe(before + 1);
    expect(replace).not.toHaveBeenCalled();
    expect(transcriptOpening.byPage).toBe(true);
  });

  it('first strips a section or a request from the current entry', () => {
    for (const route of ['/meetings/m1?tab=report', '/meetings/m1?tab=requests&request=r1', '/meetings/m1?request=r1']) {
      navigate(route, { replace: true });
      replace.mockClear();
      openTranscript({ at: '2026-03-12T10:42:00Z' });
      expect(replace).toHaveBeenCalledWith(null, '', '#/meetings/m1');
      expect(router.route.query).toEqual({ tab: 'transcript', at: '2026-03-12T10:42:00Z' });
    }
  });

  it('a plain click on a link to this meeting’s transcript opens it, other clicks are the browser’s', () => {
    const a = link('#/meetings/m1?tab=transcript&segment=3');
    expect(click(a, { button: 1 })).toBe(false);
    expect(click(a, { ctrlKey: true })).toBe(false);
    expect(click(a, { metaKey: true })).toBe(false);
    expect(click(a, { shiftKey: true })).toBe(false);
    expect(router.route.query).toEqual({});

    expect(click(link('#/meetings/m2?tab=transcript&segment=3'))).toBe(false);
    expect(router.route.path).toBe('/meetings/m1');

    expect(click(a)).toBe(true);
    expect(router.route.query).toEqual({ tab: 'transcript', segment: '3' });
    expect(transcriptOpening.opener).toBe(a);
  });

  it('goToTranscript opens the panel here, or goes to another meeting', () => {
    const opener = document.createElement('button');
    goToTranscript('/meetings/m1?tab=transcript&segment=8', opener);
    expect(router.route.query).toEqual({ tab: 'transcript', segment: '8' });
    expect(transcriptOpening.opener).toBe(opener);

    goToTranscript('/meetings/m2?tab=transcript&segment=9');
    expect(router.route.path).toBe('/meetings/m2');
    expect(router.route.query).toEqual({ tab: 'transcript', segment: '9' });
  });
});
