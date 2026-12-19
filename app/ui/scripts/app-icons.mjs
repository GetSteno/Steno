// Renders the app icons of `src/lib/appIcons.ts` to `app/src-tauri/icons/variants/<id>.png`
// (512 × 512, the size of the largest Dock icon), with the tile placed like the bundle's own icon
// (`app/src-tauri/icons/icon.png`). The default icon is that bundle icon: it is not rendered.
// Run again after changing an icon: `cd app/ui && npm run icons` (Playwright's Chromium; set
// CHROMIUM_PATH to use another Chromium build).

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { APP_ICONS, DEFAULT_APP_ICON, MARK_CENTER, MARK_LEFT, MARK_RIGHT } from '../src/lib/appIcons.ts';

const SIZE = 512;
// The bundle icon's tile spans 92 to 930 of its 1024 pixels.
const TILE_FROM = (92 / 1024) * SIZE;
const TILE = ((930 - 92) / 1024) * SIZE;
const out = join(dirname(fileURLToPath(import.meta.url)), '../../src-tauri/icons/variants');

/** The icon as SVG: the gradient tile and the mark, in the 100 × 100 box of `Logo.svelte`. */
function svg(icon) {
  const scale = TILE / 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${icon.top}"/><stop offset="1" stop-color="${icon.bottom}"/></linearGradient></defs>
  <g transform="translate(${TILE_FROM} ${TILE_FROM}) scale(${scale})">
    <rect width="100" height="100" rx="22.4" fill="url(#g)"/>
    ${icon.edge ? `<rect x="0.4" y="0.4" width="99.2" height="99.2" rx="22" fill="none" stroke="${icon.edge}" stroke-width="0.8"/>` : ''}
    <path d="${MARK_LEFT}" fill="${icon.stroke}"/>
    <path d="${MARK_RIGHT}" fill="${icon.stroke2 ?? icon.stroke}"/>
    <path d="${MARK_CENTER}" fill="${icon.stroke}"/>
  </g>
</svg>`;
}

mkdirSync(out, { recursive: true });
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
for (const icon of APP_ICONS.filter((i) => i.id !== DEFAULT_APP_ICON)) {
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg(icon)}</body></html>`);
  const png = await page.locator('svg').screenshot({ omitBackground: true });
  writeFileSync(join(out, `${icon.id}.png`), png);
  console.log(`${icon.id}.png`);
}
await browser.close();
