// Notes performance (issue #1111), against the fake backend (mock.ts): with 5,000 notes and one
// 1 MiB note, typing in the big note stays smooth and its save costs one small call. The big note
// is tried on many short lines and on a single line, where a scan of the whole line would show.
import { expect, test, type Page } from '@playwright/test';

type Mock = {
  seedMemos(n: number, opts?: { bigBytes?: number; bigSingleLine?: boolean }): { bigId: number | null };
  resetCounts(): void;
  responseBytes(): number;
  callCount(cmd: string): number;
  memoBody(id: number): string;
};
type Perf = { long: number[]; keyDelays: number[] };

const callCount = (page: Page, cmd: string) =>
  page.evaluate((c) => (window as unknown as { __stenoMock: Mock }).__stenoMock.callCount(c), cmd);

// 200 made-up characters, with nothing that opens a menu (`/`, `[[`, `@`).
const TYPED = (
  'Arroser les bacs du fond avant midi, puis ranger la cabane et noter les graines qui manquent. ' +
  'Prevoir un atelier de semis samedi prochain avec les voisins du quartier et un gouter partage.'
).padEnd(200, ' ');

for (const bigSingleLine of [false, true])
  for (const middle of [false, true]) {
    const shape = `${bigSingleLine ? 'on a single line' : 'on many lines'}, typed ${middle ? 'in its middle' : 'at its start'}`;
    test(`5,000 notes and a 1 MiB note ${shape} stay responsive while typing, and one save costs one small call`, async ({ page }) => {
      test.setTimeout(60_000);
      expect(TYPED).toHaveLength(200);
      await page.goto('/#/notes');
      const main = page.locator('main');
      await expect(main.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
      const { bigId } = await page.evaluate(
        (single) =>
          (window as unknown as { __stenoMock: Mock }).__stenoMock.seedMemos(5000, { bigBytes: 1_048_576, bigSingleLine: single }),
        bigSingleLine,
      );
      expect(bigId).not.toBeNull();
      await page.goto(`/#/notes/${bigId}`);
      const body = main.getByRole('textbox', { name: 'Texte de la note' });
      await expect(body).toBeVisible();
      await expect(body).toContainText('Releve 00000 du grand carnet');
      if (middle) {
        // Halfway down the note, at the end of the (visual) line in the middle of the editor.
        const scroller = main.locator('.cm-scroller');
        await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
        // About 13,600 sentences in all: the middle ones are shown.
        await expect(body).toContainText(/Releve 0(?:5|6|7|8)\d{3} du grand carnet/);
        const box = (await scroller.boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      } else {
        // At the end of the first (visual) line: on a single line, that is inside the megabyte.
        await body.locator('.cm-line').first().click();
      }
      await page.keyboard.press('End');
      // The note is already at the core's limit (1 MiB): the text typed replaces as many characters,
      // so the save is accepted.
      for (let i = 0; i < TYPED.length; i++) await page.keyboard.press('Shift+ArrowRight');
      // Let the navigation's loads, the first references' resolution and the background parse of the
      // note (a few slices of 8 ms) finish before measuring.
      await page.waitForTimeout(1_000);
      await page.evaluate(() => new Promise((done) => requestIdleCallback(() => done(null), { timeout: 2_000 })));

      await page.evaluate(() => {
        const perf: Perf = { long: [], keyDelays: [] };
        (window as unknown as { __perf: Perf }).__perf = perf;
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) perf.long.push(e.duration);
        }).observe({ type: 'longtask' });
        new PerformanceObserver((list) => {
          for (const e of list.getEntries() as PerformanceEventTiming[])
            if (e.name === 'keydown') perf.keyDelays.push(e.processingStart - e.startTime);
        }).observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
      });
      await page.evaluate(() => (window as unknown as { __stenoMock: Mock }).__stenoMock.resetCounts());

      await page.keyboard.type(TYPED, { delay: 15 });
      await expect.poll(() => callCount(page, 'update_memo'), { timeout: 5_000 }).toBe(1);
      // Any call the save would bring after it.
      await page.waitForTimeout(500);

      const perf = await page.evaluate(() => (window as unknown as { __perf: Perf }).__perf);
      const counts = await page.evaluate(() => {
        const m = (window as unknown as { __stenoMock: Mock }).__stenoMock;
        return {
          update: m.callCount('update_memo'),
          get: m.callCount('get_memo'),
          lists: m.callCount('list_memo_summaries') + m.callCount('list_memos') + m.callCount('list_tags'),
          bytes: m.responseBytes(),
          resolve: m.callCount('resolve_links'),
        };
      });
      // Measured numbers, for the record (CI logs).
      console.log(
        `[notes-perf ${shape}] long tasks: ${JSON.stringify(perf.long.map(Math.round))}; ` +
          `keydowns of 16 ms or more: ${perf.keyDelays.length}, waiting 16 ms or more: ${perf.keyDelays.filter((d) => d >= 16).length} ` +
          `(longest wait ${Math.round(Math.max(0, ...perf.keyDelays))} ms); calls: ${JSON.stringify(counts)}`,
      );
      expect(perf.long.filter((d) => d > 50)).toEqual([]);
      // p95 of 200 keys under 16 ms: at most 10 keydowns waited 16 ms or more.
      expect(perf.keyDelays.filter((d) => d >= 16).length).toBeLessThanOrEqual(10);
      expect(counts.update).toBe(1);
      expect(counts.get).toBe(0);
      // The save patches the big note's row in place: no list is read again.
      expect(counts.lists).toBe(0);
      expect(counts.bytes).toBeLessThan(100_000);
      // The save went through: the note holds the text typed, and is still 1 MiB.
      const saved = await page.evaluate(
        ([id, typed]) => {
          const text = (window as unknown as { __stenoMock: Mock }).__stenoMock.memoBody(id);
          return { at: text.indexOf(typed), bytes: new TextEncoder().encode(text).length };
        },
        [bigId!, TYPED] as const,
      );
      if (middle) expect(saved.at).toBeGreaterThan(300_000);
      else expect(saved.at).toBeGreaterThanOrEqual(0);
      expect(saved.bytes).toBe(1_048_576);
    });
  }
