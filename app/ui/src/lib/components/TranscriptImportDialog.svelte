<script lang="ts">
  // Import window of a transcript made by another tool: the file (or, outside the app, its path),
  // what the core read in it (sentences, speakers, notes, times), then the meeting it becomes (title
  // and date from the file, both editable; project, confidential, context). Nothing is written
  // before « Importer ». A file already imported (same id) offers to open that meeting instead.
  import { api } from '../api';
  import { navigate } from '../router.svelte';
  import { closeTranscriptImport, openTranscriptPath, transcripts } from '../transcriptImport.svelte';
  import { loadProjects, pickable, projects } from '../projects.svelte';
  import { toast } from '../ui.svelte';
  import { t, tn } from '../i18n.svelte';

  let el: HTMLDialogElement | undefined = $state();
  let path = $state('');
  let title = $state('');
  let date = $state('');
  let hour = $state('');
  let project = $state('');
  let confidential = $state(false);
  let context = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  const preview = $derived(transcripts.preview);
  const pad = (n: number) => String(n).padStart(2, '0');

  $effect(() => {
    if (transcripts.open && el && !el.open) {
      error = null;
      el.showModal();
    } else if (!transcripts.open && el?.open) el.close();
  });

  // A new file: its title and date fill the form.
  $effect(() => {
    const p = transcripts.preview;
    if (!p) return;
    title = p.title;
    const d = p.started_at ? new Date(p.started_at) : new Date();
    date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    hour = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    project = '';
    confidential = false;
    context = '';
    error = null;
    void loadProjects();
  });

  const FORMAT: Record<string, () => string> = { vtt: () => 'WebVTT', srt: () => 'SubRip', txt: () => t('Texte'), md: () => 'Markdown' };

  /** « 5 phrases · 3 intervenants · minutées », or « notes seulement ». */
  const summary = $derived.by(() => {
    const p = preview;
    if (!p) return '';
    const parts: string[] = [(FORMAT[p.format] ?? FORMAT.txt)()];
    if (p.sentences) parts.push(tn(p.sentences, '{n} phrase', '{n} phrases'));
    if (p.speakers.length) parts.push(tn(p.speakers.length, '{n} intervenant', '{n} intervenants'));
    if (p.notes) parts.push(t('notes'));
    if (p.sentences) parts.push(p.timed ? t('horodatée') : t('sans horaires'));
    return parts.join(' · ');
  });

  async function choosePath() {
    if (!path.trim()) return;
    await openTranscriptPath(path.trim());
  }

  function openExisting() {
    if (!preview?.existing) return;
    const id = preview.existing;
    closeTranscriptImport();
    navigate(`/meetings/${id}`);
  }

  async function submit() {
    if (!preview || busy) return;
    busy = true;
    error = null;
    try {
      const at = date && hour ? new Date(`${date}T${hour}:00`) : null;
      const r = await api.importTranscript(preview.path, {
        title: title.trim(),
        ...(at && !Number.isNaN(at.getTime()) ? { startedAt: at.toISOString() } : {}),
        projectId: project ? Number(project) : null,
        confidential,
        context: context.trim(),
      });
      closeTranscriptImport();
      navigate(`/meetings/${r.meeting_id}`);
      toast(r.created ? t('Transcription importée.') : t('Cette transcription était déjà importée.'));
    } catch (e) {
      // The core's message, already in the interface language.
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

<dialog bind:this={el} oncancel={(e) => { e.preventDefault(); closeTranscriptImport(); }} aria-labelledby="transcript-import-title">
  {#if transcripts.open}
    <div class="body">
      <h2 id="transcript-import-title">{t('Importer une transcription')}</h2>
      {#if !preview && transcripts.askPath}
        <form class="col" onsubmit={(e) => { e.preventDefault(); void choosePath(); }}>
          <label class="col">
            <span class="small muted">{t('Chemin du fichier de transcription')}</span>
            <input class="input" bind:value={path} placeholder="/home/…/reunion.vtt" aria-label={t('Chemin du fichier de transcription')} />
          </label>
          <p class="faint small">{t('WebVTT (.vtt), SubRip (.srt), texte (.txt) ou Markdown (.md).')}</p>
          <div class="row actions">
            <button type="button" class="btn" onclick={closeTranscriptImport}>{t('Annuler')}</button>
            <button type="submit" class="btn primary" disabled={!path.trim()}>{t('Continuer')}</button>
          </div>
        </form>
      {:else if preview}
        <form class="col" onsubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div class="card">
            <p class="mtitle name">{preview.file_name}</p>
            <p class="small muted">{summary}</p>
            {#if preview.speakers.length}
              <!-- Names read from the file: plain text, never trusted. -->
              <p class="small faint name">{preview.speakers.join(', ')}</p>
            {/if}
          </div>
          {#if preview.existing}
            <p class="small" role="status">{t('Cette transcription a déjà été importée : la réunion existe.')}</p>
            <div class="row actions">
              <button type="button" class="btn" onclick={closeTranscriptImport}>{t('Fermer')}</button>
              <button type="button" class="btn primary" onclick={openExisting}>{t('Ouvrir la réunion')}</button>
            </div>
          {:else}
            <label class="col">
              <span class="small muted">{t('Titre')}</span>
              <input class="input" bind:value={title} aria-label={t('Titre de la réunion importée')} />
            </label>
            <div class="row when">
              <label class="col grow"><span class="small muted">{t('Date')}</span><input class="input" type="date" bind:value={date} aria-label={t('Date de la réunion importée')} /></label>
              <label class="col"><span class="small muted">{t('Heure')}</span><input class="input" type="time" bind:value={hour} aria-label={t('Heure de la réunion importée')} /></label>
            </div>
            <label class="col">
              <span class="small muted">{t('Projet')}</span>
              <select class="input" bind:value={project} aria-label={t('Projet de la réunion importée')}>
                <option value="">{t('Sans projet')}</option>
                {#each pickable(projects.list) as p (p.id)}<option value={String(p.id)}>{p.name}</option>{/each}
              </select>
            </label>
            <label class="check">
              <input type="checkbox" bind:checked={confidential} />
              <span>{t('Confidentielle')}<span class="faint small">{' — '}{t('aucun appel à une IA qui quitte l’ordinateur')}</span></span>
            </label>
            <label class="col">
              <span class="small muted">{t('Contexte')}<span class="faint">{' — '}{t('facultatif')}</span></span>
              <textarea class="input" rows="3" bind:value={context} placeholder={t('De quoi parle la réunion, qui y participe…')} aria-label={t('Contexte de la réunion importée')}></textarea>
            </label>
            <p class="faint small">{t('Le fichier est lu sur cet ordinateur, ni copié ni modifié. La réunion n’a pas d’audio. Le compte rendu est rédigé quand vous le demandez.')}</p>
            {#if error}<p class="err small" role="alert">{error}</p>{/if}
            <div class="row actions">
              <button type="button" class="btn" onclick={closeTranscriptImport}>{t('Annuler')}</button>
              <button type="submit" class="btn primary" disabled={busy}>{t('Importer')}</button>
            </div>
          {/if}
        </form>
      {/if}
    </div>
  {/if}
</dialog>

<style>
  dialog { width: min(480px, calc(100vw - 32px)); padding: 22px 22px 18px; border: 1px solid var(--line); border-radius: 16px; background: var(--surface); color: var(--text); box-shadow: var(--shadow); }
  dialog::backdrop { background: rgba(15, 17, 23, 0.38); }
  .body, form { display: flex; flex-direction: column; gap: 12px; }
  h2 { font-size: var(--fs-h3); }
  .card { display: flex; flex-direction: column; gap: 3px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface-2); }
  .mtitle { font-weight: 600; }
  .name { overflow-wrap: anywhere; }
  .col { display: flex; flex-direction: column; gap: 6px; }
  .when { gap: 10px; }
  .check { display: flex; align-items: center; gap: 8px; cursor: pointer; }
  textarea { resize: vertical; font: inherit; }
  .err { color: var(--err); }
  .actions { justify-content: flex-end; gap: 8px; margin-top: 6px; }
</style>
