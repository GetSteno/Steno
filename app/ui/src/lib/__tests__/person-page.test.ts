// A page per participant (#1035): the person's meetings, open actions and decisions as the core
// gives them, two spellings merged and separated again, and the people the Search page links to.
// Made-up data only.
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action, Meeting, Person, PersonSummary } from '../types';
import { router } from '../router.svelte';
import { projects } from '../projects.svelte';
import { personHref } from '../people';
import PersonPage from '../../routes/Person.svelte';
import Search from '../../routes/Search.svelte';

const mocks = vi.hoisted(() => ({
  getPerson: vi.fn(),
  findPeople: vi.fn(),
  mergePeople: vi.fn(),
  separatePerson: vi.fn(),
  setActionStatus: vi.fn(),
  search: vi.fn(),
}));
vi.mock('../api', () => ({
  isTauri: false,
  api: new Proxy({}, { get: (_, k: string) => (k in mocks ? mocks[k as keyof typeof mocks] : async () => null) }),
  onEvent: () => () => {},
  onResync: () => () => {},
}));
vi.mock(import('../ui.svelte'), async (original) => ({ ...(await original()), confirmDialog: async () => true }));

const meeting = (id: string, title: string, day: number, confidential = false, project_id: number | null = null): Meeting => ({
  id, title, title_source: 'user', started_at: `2026-11-${String(day).padStart(2, '0')}T10:00:00+01:00`, ended_at: null,
  status: 'done', confidential, agent_provider: null, correlation: 'off', call_app: null, project_id,
});
const action = (id: number, text: string, due: string | null, m: Meeting): Action => ({
  id, meeting_id: m.id, owner: 'Léa Martin', text, due, status: 'open', meeting_title: m.title, meeting_started_at: m.started_at,
});
const PAIE = meeting('paie', 'Point paie', 16, true);
const CYGNE = meeting('cygne', 'Daily Cygne', 9, false, 2);
const LEA: Person = {
  key: 'lea martin',
  name: 'Léa Martin',
  spellings: [
    { name: 'Léa Martin', key: 'lea martin', merged: false },
    { name: 'L. Martin', key: 'l martin', merged: true },
  ],
  meetings: [
    { ...PAIE, roles: ['owner'] },
    { ...CYGNE, roles: ['speaker', 'owner'] },
  ],
  open_actions: [action(1, 'Envoyer le tableau', '2026-11-20', PAIE), action(2, 'Écrire la note Cygne', '2999-01-10', CYGNE)],
  decisions: [{ id: 5, meeting_id: 'cygne', text: 'Livrer le module Cygne en janvier', created_at: CYGNE.started_at, meeting_title: 'Daily Cygne' }],
};

let components: ReturnType<typeof mount>[] = [];
let target: HTMLElement;

async function settle(ms = 0) {
  if (ms) await new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
  await tick();
}
const button = (text: string) => [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
const labelled = (label: string) => target.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const section = (title: string) => [...target.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent?.startsWith(title))!;

async function open(key: string) {
  router.route = { path: `/people/${key}`, parts: ['people', key], query: {} };
  components.push(mount(PersonPage, { target, props: { personKey: key } }));
  await settle();
}

beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  projects.list = [{ id: 2, name: 'Cygne' } as (typeof projects.list)[number]];
  projects.loaded = true;
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.getPerson.mockResolvedValue(structuredClone(LEA));
});
afterEach(() => {
  components.forEach((c) => unmount(c));
  components = [];
  target.remove();
});

describe('a person page', () => {
  it('lists their open actions, the late one first, their meetings across projects and their decisions', async () => {
    await open('lea martin');
    expect(mocks.getPerson).toHaveBeenCalledWith('lea martin');
    expect(target.querySelector('h1')?.textContent).toBe('Léa Martin');
    expect(target.textContent).toContain('2 réunions');

    const actions = [...section('Actions en attente').querySelectorAll('li')];
    expect(actions.map((li) => li.querySelector('.txt')?.textContent)).toEqual(['Envoyer le tableau', 'Écrire la note Cygne']);
    expect(actions[0].querySelector('.due.late')).not.toBeNull();
    expect(actions[1].querySelector('.due.late')).toBeNull();

    const meetings = [...section('Réunions').querySelectorAll('li')];
    expect(meetings.map((li) => li.querySelector('.mtitle')?.textContent)).toEqual(['Point paie', 'Daily Cygne']);
    expect(meetings[0].textContent).toContain('Confidentielle');
    expect(meetings[0].querySelector('a')?.getAttribute('href')).toBe('#/meetings/paie');
    expect(meetings[1].textContent).toContain('Cygne');
    expect(meetings[1].textContent).toContain('Intervenant, Responsable d’une action');

    expect(section('Décisions de ces réunions').textContent).toContain('Livrer le module Cygne en janvier');
    expect(target.textContent).toContain('Rien n’est envoyé, aucune IA n’est appelée.');
  });

  it('says so when no meeting holds the name', async () => {
    mocks.getPerson.mockResolvedValue(null);
    await open('inconnu');
    expect(target.textContent).toContain('Aucune réunion ne mentionne ce nom.');
  });

  it('merges another spelling found by name, and separates a merged one', async () => {
    await open('lea martin');
    const others: PersonSummary[] = [
      { key: 'lea martin', name: 'Léa Martin', meetings: 2, last_met: PAIE.started_at },
      { key: 'martin lea', name: 'MARTIN Léa', meetings: 1, last_met: CYGNE.started_at },
    ];
    mocks.findPeople.mockResolvedValue(others);
    mocks.mergePeople.mockResolvedValue({ ...structuredClone(LEA), spellings: [...LEA.spellings, { name: 'MARTIN Léa', key: 'martin lea', merged: true }] });
    button('Même personne qu’un autre nom…')!.click();
    await settle();
    const field = labelled('Nom à réunir') as HTMLInputElement;
    field.value = 'martin';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(200);
    expect(mocks.findPeople).toHaveBeenCalledWith('martin');
    // The person themself is not offered.
    const offered = [...target.querySelectorAll('.found button')].map((b) => b.querySelector('.grow')?.textContent);
    expect(offered).toEqual(['MARTIN Léa']);
    (target.querySelector('.found button') as HTMLButtonElement).click();
    await settle();
    expect(mocks.mergePeople).toHaveBeenCalledWith('lea martin', 'martin lea');
    expect(target.querySelector('.spellings')?.textContent).toContain('MARTIN Léa');

    mocks.separatePerson.mockResolvedValue(true);
    labelled('Séparer « L. Martin »').click();
    await settle();
    expect(mocks.separatePerson).toHaveBeenCalledWith('l martin');
    expect(mocks.getPerson).toHaveBeenCalledTimes(2);
  });
});

describe('the Search page', () => {
  it('links the people whose name matches to their page', async () => {
    mocks.search.mockResolvedValue([]);
    mocks.findPeople.mockResolvedValue([{ key: 'lea martin', name: 'Léa Martin', meetings: 3, last_met: PAIE.started_at }]);
    router.route = { path: '/search', parts: ['search'], query: { q: 'Léa' } };
    components.push(mount(Search, { target }));
    await settle();
    expect(mocks.findPeople).toHaveBeenCalledWith('Léa');
    const link = target.querySelector<HTMLAnchorElement>('a.person')!;
    expect(link.getAttribute('href')).toBe('#/people/lea%20martin');
    expect(link.getAttribute('href')).toBe(personHref('lea martin'));
    expect(link.textContent).toContain('Léa Martin');
    expect(link.textContent).toContain('3 réunions');
  });
});
