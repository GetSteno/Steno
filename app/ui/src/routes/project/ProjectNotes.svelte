<script lang="ts">
  // The project's « Notes » tab (#1081): its notes outside meetings, most recently updated first.
  import { href } from '../../lib/router.svelte';
  import type { MemoSummary } from '../../lib/types';
  import { isoDate, shortDate, time } from '../../lib/format';
  import { memoListLabel } from '../../lib/memos';
  import Icon from '../../lib/components/Icon.svelte';
  import { i18n, t } from '../../lib/i18n.svelte';

  let {
    id,
    notes,
    archived = false,
    more = false,
    loading = false,
    onmore,
  }: {
    id: number;
    notes: MemoSummary[];
    archived?: boolean;
    /** Older notes follow the ones listed: a button asks for the next page (`onmore`). */
    more?: boolean;
    loading?: boolean;
    onmore?: () => void;
  } = $props();

  /** The time for a note updated today, the date otherwise. */
  const when = (m: MemoSummary) => (isoDate(new Date(m.updated_at)) === isoDate(new Date()) ? time(m.updated_at) : shortDate(m.updated_at));
</script>

{#if !archived}
  <div class="bar"><a class="btn sm" href={href(`/notes/new?project=${id}`)}><Icon name="notes" size={14} /> {t('Nouvelle note')}</a></div>
{/if}
{#each notes as m (m.id)}
  <a class="nrow" href={href(`/notes/${m.id}`)}>
    <span class="title ellipsis">{memoListLabel(m, i18n.lang)}</span>
    {#if m.confidential}<span class="lock" title={t('Confidentielle')}><Icon name="lock" size={12} /></span>{/if}
    <span class="when">{when(m)}</span>
  </a>
{:else}
  <div class="empty"><Icon name="notes" size={24} stroke={1.5} /><p>{t('Aucune note dans ce projet.')}</p></div>
{/each}
{#if more && notes.length}
  <button class="btn ghost sm older" onclick={() => onmore?.()} disabled={loading}>{t('Afficher les notes plus anciennes')}</button>
{/if}

<style>
  .bar { display: flex; justify-content: flex-end; margin-bottom: 8px; }
  .nrow { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 10px; text-decoration: none; color: inherit; }
  .nrow:hover { background: var(--hover); }
  .nrow:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
  .title { flex: 1; min-width: 0; }
  .lock { color: var(--text-3); display: inline-flex; }
  .when { color: var(--text-3); font-size: var(--fs-meta); }
  .older { display: flex; margin: 10px auto 0; }
</style>
