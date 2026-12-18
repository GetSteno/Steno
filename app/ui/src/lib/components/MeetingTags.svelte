<script lang="ts">
  // The tags of a meeting (#1034), on its page: added (Entrée, virgule, or a suggested tag already
  // used elsewhere) and removed (×), each change saved at once. Typed by the user only.
  import { onMount, untrack } from 'svelte';
  import { api, onEvent } from '../api';
  import { t } from '../i18n.svelte';
  import { MAX_TAG_CHARS, meetingTags } from '../tags';
  import { TagSaves } from '../tagSaves.svelte';
  import TagInput from './TagInput.svelte';

  let { meetingId, tags = [] }: { meetingId: string; tags?: string[] } = $props();

  const saves = new TagSaves((next) => api.setMeetingTags(meetingId, next));
  $effect(() => {
    void tags;
    untrack(() => saves.reread());
  });
  const values = $derived(saves.pending ?? tags);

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

  const save = (next: string[]) => saves.save(next, values);
</script>

<TagInput
  bind:values={() => values, save}
  label={t('Étiquettes de la réunion')}
  placeholder={values.length ? t('Ajouter…') : t('Ajouter une étiquette…')}
  suggestions={known}
  maxlength={MAX_TAG_CHARS}
  compact
/>
