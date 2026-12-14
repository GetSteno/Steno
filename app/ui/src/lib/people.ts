// A page per participant (#1035): links to it and the words it uses.
import { href } from './router.svelte';
import { tk } from './i18n.svelte';
import type { PersonMeeting } from './types';

export type PersonRole = PersonMeeting['roles'][number];

/** Address of a person's page; the key only holds letters, digits, `-`, `_` and spaces. */
export function personHref(key: string): string {
  return href(`/people/${encodeURIComponent(key)}`);
}

/** What a person was in a meeting, as the page says it. */
export const PERSON_ROLE: Record<PersonRole, string> = {
  guest: tk('Invité'),
  speaker: tk('Intervenant'),
  owner: tk('Responsable d’une action'),
};
