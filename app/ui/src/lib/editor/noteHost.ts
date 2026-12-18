// What a note page offers its editor for references (`ReferenceHost`): the core's answers, a
// note created on the fly, opening a chip, and the warning that a confidential pick makes the
// note confidential.
import { api } from '../api';
import { t } from '../i18n.svelte';
import { referenceRoute } from '../references';
import { toast, toastError } from '../ui.svelte';
import { FIND_LIMIT } from './linkMatch';
import type { ReferenceHost } from './references';

export type NoteHostState = {
  /** The project of the note being edited. */
  projectId: () => number | null;
  /** The note being edited, `null` while it is not created yet. */
  selfId: () => number | null;
  /** Whether the note is confidential now. */
  confidential: () => boolean;
  navigate: (route: string) => void;
};

export function noteHost(s: NoteHostState): ReferenceHost {
  return {
    resolve: async (links) => (await api.resolveLinks(links)) ?? [],
    async find(query, kinds) {
      const projectId = s.projectId();
      // One more than shown: with the note itself left out, fewer than `FIND_LIMIT` still means
      // the core had no other match, which lets the menu narrow its list as the user types.
      const found = await api.findLinkTargets({ query, kinds, projectId: projectId ?? undefined, limit: FIND_LIMIT + 1 });
      const self = s.selfId();
      // A note cannot cite itself from the menu.
      return (found ?? []).filter((x) => !(self !== null && x.kind === 'note' && x.target === String(self))).slice(0, FIND_LIMIT);
    },
    async createNote(title) {
      try {
        // Same project as this note; not confidential by itself (the core makes it so if needed).
        return (await api.createMemo({ title, projectId: s.projectId() })).id;
      } catch (e) {
        toastError(e);
        return null;
      }
    },
    open(r) {
      const route = referenceRoute(r);
      if (route) s.navigate(route);
    },
    picked() {
      if (!s.confidential()) toast(t('Cette note deviendra confidentielle : elle cite un contenu confidentiel.'));
    },
    selfId: s.selfId,
  };
}
