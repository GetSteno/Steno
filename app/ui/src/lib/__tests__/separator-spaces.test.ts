import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// Svelte 5 trims the whitespace at the start of a block's content: `{#if x} · …{/if}` renders
// « hier· v2 », the separator stuck to the word before it (#1117). A separator opening a block is
// written `{' · '}`, which keeps both spaces.

const SRC = join(__dirname, '../..');

function svelteFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : svelteFiles(path);
    return e.name.endsWith('.svelte') ? [path] : [];
  });
}

/** A block opening (`{#if …}`, `{:else …}`, `{#each …}`) followed by whitespace then `·`. */
const STUCK = /\{(?:#if|:else|#each)\b[^}]*\}\s+·/g;

describe('separators at the start of a Svelte block', () => {
  it('are written {\' · \'} everywhere', () => {
    const found: string[] = [];
    for (const file of svelteFiles(SRC)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(STUCK)) {
        const line = text.slice(0, m.index).split('\n').length;
        found.push(`${relative(SRC, file)}:${line}: ${m[0]}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('the rule finds the stuck form and leaves the fixed one', () => {
    expect('{#if r.version > 1} · v{r.version}{/if}'.match(STUCK)).toHaveLength(1);
    expect("{#if r.version > 1}{' · '}v{r.version}{/if}".match(STUCK)).toBeNull();
    expect('{:else} · {t(\'x\')}'.match(STUCK)).toHaveLength(1);
  });
});
