<script lang="ts">
  // The home screen (« Aujourd’hui »): a capture field, the day's meetings and notes in time order
  // with a « now » line, and a rail with the open actions and the recent notes. It only reads:
  // nothing starts on its own, and it never asks for the calendar permission.
  import { onMount } from 'svelte';
  import { api, onEvent } from '../lib/api';
  import { href, navigate } from '../lib/router.svelte';
  import type { Action, MeetingSummary, Memo, Meeting, UpcomingEvent } from '../lib/types';
  import { buildDay, msUntilMidnight, type DayItem } from '../lib/today';
  import { memoExcerpt, memoListLabel } from '../lib/memos';
  import { duration, fullDate, isoDate, relDay, shortDate, time } from '../lib/format';
  import { ownerName } from '../lib/components/speakers';
  import { toastError } from '../lib/ui.svelte';
  import Icon from '../lib/components/Icon.svelte';
  import { i18n, t, tn } from '../lib/i18n.svelte';

  const RAIL_ITEMS = 5;

  let now = $state(new Date());
  let meetings = $state<MeetingSummary[]>([]);
  let planned = $state<Meeting[]>([]);
  let events = $state<UpcomingEvent[]>([]);
  let dayMemos = $state<Memo[]>([]);
  let recent = $state<Memo[]>([]);
  let openActions = $state<Action[]>([]);
  let loaded = $state(false);
  let announcement = $state('');

  const day = $derived(buildDay({ now, meetings, planned, events, memos: dayMemos }));

  // A newer load replaces an older one still in flight. Each source keeps what it last loaded when
  // another fails; the timeline only claims the day is empty once its own sources have loaded.
  let seq = 0;
  let timelineFailed = $state(false);
  let toasted = false;
  async function load() {
    const my = ++seq;
    now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const results = await Promise.allSettled([
      api.listMeetings({ from: isoDate(yesterday), planned: false }),
      api.upcoming(1),
      api.listMemos({ limit: 200 }),
      api.listActions({ status: 'open' }),
    ]);
    if (my !== seq) return;
    const [m, up, memos, actions] = results;
    if (m.status === 'fulfilled') meetings = m.value;
    if (up.status === 'fulfilled') {
      planned = up.value.planned;
      events = up.value.events;
    }
    if (memos.status === 'fulfilled') {
      dayMemos = memos.value;
      recent = memos.value.slice(0, RAIL_ITEMS);
    }
    if (actions.status === 'fulfilled') openActions = actions.value.slice(0, RAIL_ITEMS);
    const timelineOk = m.status === 'fulfilled' && up.status === 'fulfilled' && memos.status === 'fulfilled';
    timelineFailed = !timelineOk;
    if (timelineOk) loaded = true;
    const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (!failure) toasted = false;
    else if (!toasted) {
      toasted = true; // once, until a load succeeds: focus and event reloads do not repeat it
      toastError(failure.reason);
    }
  }

  let tick: ReturnType<typeof setInterval> | undefined;
  let midnight: ReturnType<typeof setTimeout> | undefined;
  function armMidnight() {
    clearTimeout(midnight);
    midnight = setTimeout(() => {
      void load();
      armMidnight();
    }, msUntilMidnight(new Date()) + 50);
  }
  onMount(() => {
    void load();
    const offs = (['steno://meetings', 'steno://report', 'steno://memos', 'steno://live'] as const).map((e) => onEvent(e, () => void load()));
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    tick = setInterval(() => (now = new Date()), 60_000);
    armMidnight();
    return () => {
      for (const off of offs) off();
      window.removeEventListener('focus', onFocus);
      clearInterval(tick);
      clearTimeout(midnight);
    };
  });

  // --- Capture field ---
  let text = $state('');
  let busy = false;
  async function captureKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      text = '';
      return;
    }
    // Enter that ends an IME composition only confirms the characters.
    if (e.key !== 'Enter' || e.isComposing || busy) return;
    e.preventDefault();
    const body = text.trim();
    if (!body) {
      navigate('/notes/new');
      return;
    }
    busy = true;
    try {
      const m = await api.createMemo({ body });
      text = '';
      navigate(`/notes/${m.id}?focus=end`);
    } catch (err) {
      toastError(err);
    } finally {
      busy = false;
    }
  }

  // --- Items ---
  async function prepareEvent(e: UpcomingEvent) {
    try {
      const m = await api.planMeeting(e.title, e.start, e.id);
      navigate(`/meetings/${m.id}`);
    } catch (err) {
      toastError(err);
    }
  }
  function meetingHref(m: MeetingSummary): string {
    return m.status === 'live' ? '/live' : `/meetings/${m.id}`;
  }
  const memoSub = (m: Memo) => (m.confidential ? t('Confidentielle') : memoExcerpt(m));

  async function done(a: Action, checked: boolean) {
    if (!checked) return;
    try {
      await api.setActionStatus(a.id, 'done');
      openActions = openActions.filter((x) => x.id !== a.id);
      announcement = t('Action faite : {text}', { text: a.text });
      void load();
    } catch (err) {
      toastError(err);
    }
  }
  const itemKey = (i: DayItem) => (i.kind === 'event' ? `e-${i.event.id}` : i.kind === 'memo' ? `n-${i.memo.id}` : `${i.kind}-${i.meeting.id}`);
</script>

{#snippet itemBody(i: DayItem)}
  <span class="h tnum">{time(i.at)}</span>
  <span class="body">
    {#if i.kind === 'meeting'}
      <span class="ti ellipsis">{i.meeting.title ?? t('Réunion sans titre')}</span>
      <span class="sub">
        {#if i.meeting.status === 'live'}<span class="pill live">{t('En direct')}</span>{:else}<span class="tnum">{duration(i.meeting.started_at, i.meeting.ended_at)}</span>{/if}
        {#if i.meeting.open_actions}<span class="pill acc"><Icon name="actions" size={11} /> {tn(i.meeting.open_actions, '{n} action', '{n} actions')}</span>{/if}
        {#if i.meeting.status === 'processing'}<span class="pill">{t('Traitement…')}</span>{/if}
        {#if i.meeting.status === 'error'}<span class="pill err"><Icon name="warn" size={11} /> {t('Erreur')}</span>{/if}
        {#if i.meeting.confidential}<span class="pill"><Icon name="lock" size={11} /> {t('Confidentielle')}</span>{/if}
      </span>
    {:else if i.kind === 'planned'}
      <span class="ti ellipsis">{i.meeting.title ?? t('Réunion sans titre')}</span>
      <span class="sub"><span class="pill acc"><Icon name="calendar" size={11} /> {t('Prévue')}</span>
        {#if i.meeting.confidential}<span class="pill"><Icon name="lock" size={11} /> {t('Confidentielle')}</span>{/if}</span>
    {:else if i.kind === 'event'}
      <span class="ti ellipsis">{i.event.title}</span>
      <span class="sub"><Icon name="calendar" size={12} /> {i.event.calendar ?? ''}</span>
    {:else}
      <span class="ti ellipsis">{memoListLabel(i.memo, i18n.lang)}</span>
      <span class="sub ellipsis">{#if i.memo.confidential}<Icon name="lock" size={11} /> {/if}{memoSub(i.memo)}</span>
    {/if}
  </span>
{/snippet}

<div class="page scroll">
  <div class="today">
    <header>
      <p class="date faint small">{fullDate(now.toISOString())}</p>
      <h1>{t('Aujourd’hui')}</h1>
    </header>

    <input
      class="capture"
      type="text"
      placeholder={t('Écrire une note…')}
      aria-label={t('Écrire une note…')}
      autocomplete="off"
      bind:value={text}
      onkeydown={captureKeydown}
    />

    <div class="cols">
      <section aria-labelledby="day-h">
        <h2 id="day-h" class="sec">{t('La journée')}</h2>
        {#if day.allDay.length}
          <p class="allday small faint">
            <span>{t('Toute la journée')}</span>
            {#each day.allDay as e (e.id)}<span class="pill">{e.title}</span>{/each}
          </p>
        {/if}
        {#if timelineFailed}
          <p class="empty faint" role="alert">{t('La journée n’a pas pu être chargée.')}</p>
        {:else if loaded && !day.items.length}
          <p class="empty faint">{t('Rien encore aujourd’hui.')}</p>
        {/if}
        <ol class="tl" aria-labelledby="day-h">
          {#each day.items as i, n (itemKey(i))}
            {#if n === day.nowIndex}<li class="nowline"><span role="separator">{t('maintenant · {time}', { time: time(now.toISOString()) })}</span></li>{/if}
            {#if i.kind === 'event'}
              <li class="ev next">
                {@render itemBody(i)}
                <button class="btn sm" onclick={() => prepareEvent(i.event)}>{t('Préparer')}</button>
              </li>
            {:else}
              <li class="ev" class:note={i.kind === 'memo'}>
                <a class="evlink" href={href(i.kind === 'memo' ? `/notes/${i.memo.id}` : i.kind === 'meeting' ? meetingHref(i.meeting) : `/meetings/${i.meeting.id}`)}>
                  {@render itemBody(i)}
                </a>
              </li>
            {/if}
          {/each}
          {#if day.nowIndex >= day.items.length && day.items.length}
            <li class="nowline"><span role="separator">{t('maintenant · {time}', { time: time(now.toISOString()) })}</span></li>
          {/if}
        </ol>
      </section>

      <aside class="rail">
        <p class="sr-only" role="status">{announcement}</p>
        <section aria-labelledby="act-h">
          <h2 id="act-h" class="sec"><span>{t('Actions ouvertes')}</span> <a href={href('/actions')}>{t('Tout voir')}</a></h2>
          {#if openActions.length}
            <ul class="card">
              {#each openActions as a (a.id)}
                <li class="act">
                  <input class="tick" type="checkbox" onchange={(e) => done(a, e.currentTarget.checked)} aria-label={t('Fait : {text}', { text: a.text })} />
                  <span>
                    <span class="txt">{a.text}</span>
                    <span class="m small faint">
                      {ownerName(a)}{#if a.due} · {shortDate(a.due)}{/if}
                      · <a href={href(`/meetings/${a.meeting_id}`)}>{a.meeting_title ?? t('Réunion')}</a>
                    </span>
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
        </section>

        <section aria-labelledby="rec-h">
          <h2 id="rec-h" class="sec"><span>{t('Notes récentes')}</span> <a href={href('/notes')}>{t('Toutes les notes')}</a></h2>
          {#if recent.length}
            <ul class="card">
              {#each recent as m (m.id)}
                <li class="nt">
                  <a href={href(`/notes/${m.id}`)}>
                    <span class="row">
                      <span class="ti grow ellipsis">{memoListLabel(m, i18n.lang)}</span>
                      {#if m.confidential}<span class="lock" title={t('Confidentielle')}><Icon name="lock" size={12} /><span class="sr-only">{t('Confidentielle')}</span></span>{/if}
                      <span class="small faint">{relDay(m.updated_at)}</span>
                    </span>
                    {#if memoExcerpt(m)}<span class="ex small faint ellipsis">{memoExcerpt(m)}</span>{/if}
                  </a>
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      </aside>
    </div>
  </div>
</div>

<style>
  .page { height: 100%; }
  .today { container-type: inline-size; padding: 24px 28px 32px; max-width: 1100px; margin: 0 auto; }
  .date { text-transform: capitalize; }
  h1 { font-size: var(--fs-h2); margin: 2px 0 14px; }
  .capture {
    width: 100%;
    height: 44px;
    padding: 0 14px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--field-border);
    box-shadow: var(--shadow-xs);
    color: var(--text);
    font: inherit;
    font-size: 14px;
  }
  .capture:focus-visible { border-color: var(--focus); box-shadow: var(--field-ring); outline: none; }
  .cols { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: 24px; align-items: start; }
  @container (max-width: 900px) {
    .cols { grid-template-columns: minmax(0, 1fr); }
  }
  .sec { display: flex; justify-content: space-between; align-items: baseline; font-size: 12px; font-weight: 650; color: var(--text-2); margin: 18px 0 8px; }
  .sec a { font-weight: 500; color: var(--accent-text); text-decoration: none; }
  .sec a:hover { text-decoration: underline; }
  .allday { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 8px; }
  .empty { margin: 8px 0; }
  .tl { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .ev {
    display: grid;
    grid-template-columns: 46px minmax(0, 1fr) auto;
    gap: 10px;
    align-items: center;
    padding: 8px 10px;
    border-radius: 9px;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .ev.next { background: transparent; box-shadow: inset 0 0 0 1px var(--line); }
  .ev.note { box-shadow: inset 3px 0 0 var(--accent), inset 0 0 0 1px var(--line); }
  .evlink { grid-column: 1 / -1; display: grid; grid-template-columns: 46px minmax(0, 1fr); gap: 10px; align-items: center; color: inherit; text-decoration: none; margin: -8px -10px; padding: 8px 10px; border-radius: 9px; }
  .evlink:hover { background: var(--hover); }
  .h { color: var(--text-2); font-size: 12px; }
  .body { display: flex; flex-direction: column; min-width: 0; gap: 2px; }
  .ti { font-weight: 600; font-size: 13.5px; }
  .sub { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; color: var(--text-2); font-size: 12px; min-width: 0; }
  .nowline { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--accent-text); }
  .nowline::after { content: ''; flex: 1; height: 1px; background: var(--accent); opacity: 0.5; }
  .nowline [role='separator'] { flex: none; }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 19px;
    padding: 0 7px;
    border-radius: var(--r-pill);
    background: var(--surface-2);
    box-shadow: inset 0 0 0 1px var(--line);
    font-size: var(--fs-micro);
    font-weight: 500;
    color: var(--text-2);
  }
  .rail { min-width: 0; }
  .card { list-style: none; margin: 0; padding: 4px 12px; background: var(--surface); border-radius: 10px; box-shadow: inset 0 0 0 1px var(--line); }
  .act { display: flex; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--line); }
  .act:last-child, .nt:last-child { border-bottom: 0; }
  .act .txt, .act .m { display: block; }
  .tick { margin-top: 3px; flex: none; }
  .nt { padding: 7px 0; border-bottom: 1px solid var(--line); }
  .nt a { display: flex; flex-direction: column; gap: 2px; color: inherit; text-decoration: none; min-width: 0; }
  .nt .row { display: flex; gap: 6px; align-items: baseline; }
  .lock { color: var(--text-3); display: inline-flex; }
</style>
