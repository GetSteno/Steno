import { afterEach, describe, expect, it, vi } from 'vitest';

// A refused shortcut names the keys as the system does (#1121): macOS symbols on a Mac, Ctrl, Alt,
// Maj and Super on Linux, Win on Windows; the same texts as the core (`shortcut_rule`).

async function refusalOn(system: { isLinux: boolean; isWindows: boolean }) {
  vi.resetModules();
  vi.doMock('../platform', async (original) => ({ ...(await original<typeof import('../platform')>()), ...system }));
  const { SHORTCUT_REFUSAL } = await import('../shortcuts');
  const { setLang, t } = await import('../i18n.svelte');
  setLang('fr');
  const fr = t(SHORTCUT_REFUSAL);
  setLang('en');
  const en = t(SHORTCUT_REFUSAL);
  setLang('fr');
  return { fr, en };
}

afterEach(() => {
  vi.doUnmock('../platform');
  vi.resetModules();
});

describe('the shortcut refusal on each system', () => {
  it('Linux: Ctrl, Alt, Maj or Super', async () => {
    expect(await refusalOn({ isLinux: true, isWindows: false })).toEqual({
      fr: 'Un raccourci doit combiner une ou deux touches comme Ctrl, Alt, Maj ou Super avec une autre touche, ou appuyer deux fois sur une touche comme Alt ou Maj',
      en: 'A shortcut must combine one or two keys such as Ctrl, Alt, Shift or Super with another key, or press a key such as Alt or Shift twice',
    });
  });

  it('Windows: Ctrl, Alt, Maj or Win', async () => {
    expect(await refusalOn({ isLinux: false, isWindows: true })).toEqual({
      fr: 'Un raccourci doit combiner une ou deux touches comme Ctrl, Alt, Maj ou Win avec une autre touche, ou appuyer deux fois sur une touche comme Alt ou Maj',
      en: 'A shortcut must combine one or two keys such as Ctrl, Alt, Shift or Win with another key, or press a key such as Alt or Shift twice',
    });
  });

  it('macOS (and a browser elsewhere): the macOS symbols', async () => {
    const { fr, en } = await refusalOn({ isLinux: false, isWindows: false });
    expect(fr).toContain('comme ⌃ ⌥ ⇧ ⌘ avec');
    expect(en).toContain('such as ⌃ ⌥ ⇧ ⌘ with');
  });
});
