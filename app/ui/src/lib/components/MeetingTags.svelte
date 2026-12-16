<script lang="ts">
  // The tags of a meeting (#1034), on its page: added (Entrée, virgule, or a suggested tag already
  // used elsewhere) and removed (×), each change saved at once. Typed by the user only.
  import { onMount } from 'svelte';
  import { api, onEvent } from '../api';
  import { t } from '../i18n.svelte';
  import { MAX_TAG_CHARS, meetingTags } from '../tags';
  import { toastError } from '../ui.svelte';
  import TagInput from './TagInput.svelte';

  let { meetingId, tags = [] }: { meetingId: string; tags?: string[] } = $props();

  // What was just saved, shown until the meeting is read again with it.
  let pending = $state<string[] | null>(null);
  $effect(() => {
    void tags;
    pending = null;
  });
  const values = $derived(pending ?? tags);

  let known = $state<string[]>([]);
  async function loadKnown() {
    try {
      known = meetingTags(await api.listTags()).map((x) => x.tag);
    } catch {
      known = [];
    }
  }
  onMount(() => {
    void loadKnown();
    return onEvent('steno://meetings', () => void loadKnown());
  });

  // Saves are queued: a tag added right after another one never overtakes it.
  let queue: Promise<unknown> = Promise.resolve();
  function save(next: string[]) {
    const before = values;
    pending = next;
    queue = queue.then(async () => {
      try {
        pending = await api.setMeetingTags(meetingId, next);
      } catch (e) {
        pending = before;
        toastError(e);
      }
    });
  }
</script>

<TagInput
  bind:values={() => values, save}
  label={t('Étiquettes de la réunion')}
  placeholder={values.length ? t('Ajouter…') : t('Ajouter une étiquette…')}
  suggestions={known}
  maxlength={MAX_TAG_CHARS}
  compact
/>
