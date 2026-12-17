<script lang="ts">
  // The meeting's extracts (issue #947) and the extracts its summary suggests (issue #1030), as a
  // section of the document: the user keeps or dismisses a suggestion (nothing becomes an extract
  // without them). The whole section is left out when there is neither. It lives outside the
  // transcript panel, which is mounted only while open, and follows the `steno://meetings` event
  // the core sends when an extract is made, renamed or deleted, or a summary is written again.
  import { onMount, untrack } from 'svelte';
  import { api, onEvent, onResync } from '../../lib/api';
  import type { Extract, ExtractSuggestion, MeetingDetail } from '../../lib/types';
  import { offset } from '../../lib/format';
  import { href } from '../../lib/router.svelte';
  import { transcriptLinkClick } from '../../lib/openTranscript.svelte';
  import { toast, toastError } from '../../lib/ui.svelte';
  import { t, tn } from '../../lib/i18n.svelte';
  import { player } from '../../lib/audioPlayer.svelte';
  import { extractLabel, extractRouteOf } from '../../lib/extracts';
  import ExtractList from '../../lib/components/ExtractList.svelte';

  // `settledFor`: the id of the meeting whose extracts have been read once (or failed to be). The
  // page waits for it before scrolling to a section, or this one would push the sections after it
  // down when it appears. It is not reset by a refresh: a refresh never scrolls the document.
  let { detail, settledFor = $bindable(null) }: { detail: MeetingDetail; settledFor?: string | null } = $props();
  const m = $derived(detail.meeting);
  // The id string, not `m.id`: the page replaces `detail` on every reload.
  const meetingId = $derived(detail.meeting.id);

  let extracts = $state.raw<Extract[]>([]);
  let suggestions = $state.raw<ExtractSuggestion[]>([]);
  // Each request is numbered: a reply that comes back after a newer one is dropped.
  let seq = 0;
  async function load() {
    const mine = ++seq;
    const id = meetingId;
    try {
      const [e, x] = await Promise.all([api.listExtracts({ meetingId }), api.listExtractSuggestions(meetingId)]);
      if (mine !== seq) return;
      extracts = e ?? [];
      suggestions = x ?? [];
    } catch (err) {
      if (mine === seq) toastError(err);
    } finally {
      if (mine === seq) settledFor = id;
    }
  }
  $effect(() => {
    void meetingId;
    untrack(() => void load());
  });
  onMount(() => {
    const uns = [onEvent('steno://meetings', () => void load()), onResync(() => void load())];
    return () => uns.forEach((u) => u());
  });

  let deciding = $state<number | null>(null);
  async function keepSuggestion(x: ExtractSuggestion) {
    if (deciding !== null) return;
    deciding = x.id;
    try {
      const e = await api.keepExtractSuggestion(x.id);
      toast(t('Extrait enregistré : {name}', { name: extractLabel(e) }));
      await load();
    } catch (err) {
      toastError(err);
    } finally {
      deciding = null;
    }
  }
  async function dismissSuggestion(x: ExtractSuggestion) {
    if (deciding !== null) return;
    deciding = x.id;
    try {
      await api.dismissExtractSuggestion(x.id);
      await load();
    } catch (err) {
      toastError(err);
    } finally {
      deciding = null;
    }
  }
</script>

{#if extracts.length || suggestions.length}
  <section id="extracts" class="sec" aria-labelledby="extracts-title">
    <h2 id="extracts-title" class="sec-h">{t('Extraits')}</h2>
    <div class="wrap">
      {#if extracts.length}
        <ExtractList {extracts} meeting={m} audioOf={(id) => (player.audio?.meeting_id === id ? player.audio : null)} onchanged={load} />
      {/if}
      {#if suggestions.length}
        <div class="sugg-sec">
          <h3 id="suggested-title" class="label">{t('Extraits suggérés')} <span class="faint tnum">{suggestions.length}</span></h3>
          <p class="faint small">{t('Le compte rendu propose ces passages, où une décision a été prise ou une action donnée. Aucun n’est gardé sans vous.')}</p>
          <ul class="suggested">
            {#each suggestions as x (x.id)}
              <li class="suggestion" data-suggestion={x.id}>
                <a class="sugg-open" href={href(extractRouteOf(meetingId, x.sentences[0]?.segment_id ?? null))} onclick={transcriptLinkClick} title={t('Voir ce passage dans la transcription')}>
                  <span class="sugg-title">{x.title}</span>
                  <span class="faint small tnum">{x.t0 != null ? `${offset(x.t0)} · ` : ''}{tn(x.sentences.length, '{n} phrase', '{n} phrases')}</span>
                </a>
                <button class="btn sm primary" disabled={deciding !== null} onclick={() => keepSuggestion(x)} aria-label={t('Garder l’extrait suggéré « {title} »', { title: x.title })}>{t('Garder')}</button>
                <button class="btn sm ghost" disabled={deciding !== null} onclick={() => dismissSuggestion(x)} aria-label={t('Écarter l’extrait suggéré « {title} »', { title: x.title })}>{t('Écarter')}</button>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    </div>
  </section>
{/if}

<style>
  .sec { border-top: 1px solid var(--line); }
  .sec-h { margin: 0; padding: 26px 32px 0; font-size: var(--fs-h2); font-weight: 600; }
  .wrap { padding: 12px 32px 24px; max-width: calc(72ch + 64px); display: flex; flex-direction: column; gap: 14px; }
  .sugg-sec { display: flex; flex-direction: column; gap: 8px; }
  .suggested { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .suggestion { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border: 1px dashed var(--line); border-radius: 10px; }
  .sugg-open { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; color: inherit; text-decoration: none; border-radius: 6px; }
  .sugg-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .sugg-title { overflow-wrap: anywhere; }
</style>
