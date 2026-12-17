<script lang="ts">
  // The tags of a note outside meetings (#1081), in its editor: as a meeting's (`MeetingTags`),
  // each change saved at once. Tags chosen before a new note exists are kept here and saved once
  // the note is created (`memoId` set).
  import { onMount, untrack } from 'svelte';
  import { api, onEvent } from '../api';
  import { t } from '../i18n.svelte';
  import { MAX_TAG_CHARS } from '../tags';
  import { toastError } from '../ui.svelte';
  import TagInput from './TagInput.svelte';

  let { memoId, tags = [] }: { memoId: number | null; tags?: string[] } = $props();

  // Chosen before the note exists.
  let draft = $state<string[]>([]);
  // What was just saved, shown until the note is read again with it. A reload that comes while a
  // save is on its way leaves it alone: the save's answer is newer.
  let pending = $state<string[] | null>(null);
  let saving = 0;
  $effect(() => {
    void tags;
    untrack(() => {
      if (!saving) pending = null;
    });
  });
  const values = $derived(memoId === null ? draft : (pending ?? tags));

  // The note was just created: the tags chosen before join it.
  $effect(() => {
    const id = memoId;
    untrack(() => {
      if (id === null || !draft.length) return;
      const chosen = draft;
      draft = [];
      save(chosen);
    });
  });

  // Tags are shared with meetings: every tag already used is suggested.
  let known = $state<string[]>([]);
  async function loadKnown() {
    try {
      known = (await api.listTags()).map((x) => x.tag);
    } catch {
      known = [];
    }
  }
  onMount(() => {
    void loadKnown();
    const offs = [
      // A body change never changes a tag.
      onEvent('steno://memos', (ev) => {
        if (ev.change !== 'body' || ev.id === null) void loadKnown();
      }),
      onEvent('steno://meetings', () => void loadKnown()),
    ];
    return () => offs.forEach((off) => off());
  });

  // Saves are queued: a tag added right after another one never overtakes it.
  let queue: Promise<unknown> = Promise.resolve();
  function save(next: string[]) {
    const id = memoId;
    if (id === null) {
      draft = next;
      return;
    }
    const before = values;
    pending = next;
    saving++;
    queue = queue.then(async () => {
      try {
        pending = await api.setMemoTags(id, next);
      } catch (e) {
        pending = before;
        toastError(e);
      } finally {
        saving--;
      }
    });
  }
</script>

<TagInput
  bind:values={() => values, save}
  label={t('Étiquettes de la note')}
  placeholder={values.length ? t('Ajouter…') : t('Ajouter une étiquette…')}
  suggestions={known}
  maxlength={MAX_TAG_CHARS}
  compact
/>
