// The note editor's only `autocompletion()`: the `/` menu and, given a host, the `[[` / `@`
// reference menu. Two `autocompletion()` configurations with different `override` values
// conflict in CodeMirror, so both sources live in this one.
import { autocompletion } from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import { referenceMenu, referenceOptionParts, referenceSource } from './referenceMenu';
import type { ReferenceHost } from './references';
import { slashSource } from './slashMenu';

/** Wait after a keystroke before the sources are asked (the reference menu's debounce). */
const QUERY_AFTER_MS = 120;

export function noteAutocomplete(host?: ReferenceHost): Extension {
  const config = autocompletion({
    override: host ? [slashSource, referenceSource(host)] : [slashSource],
    icons: false,
    activateOnTypingDelay: QUERY_AFTER_MS,
    addToOptions: referenceOptionParts,
  });
  return host ? [referenceMenu(), config] : config;
}
