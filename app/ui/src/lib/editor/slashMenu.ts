// The `/` menu: typing `/` at the start of a line lists the blocks that can be inserted.
// Built on CodeMirror's autocompletion; its Escape binding (`closeCompletion`) closes the menu
// and prevents the event, so app-level Escape handlers see `defaultPrevented`.
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { t } from '../i18n.svelte';
import { insertCodeBlock, insertDivider, insertTable, setBlock, type StateCommand } from './format';

const LINE = /^\s*\/([\p{L}\d]*)$/u;

type Item = { label: () => string; command: StateCommand };

// Labels are read when the menu opens: the UI language can change while the app runs.
const ITEMS: Item[] = [
  { label: () => t('Titre 1'), command: setBlock('h1') },
  { label: () => t('Titre 2'), command: setBlock('h2') },
  { label: () => t('Titre 3'), command: setBlock('h3') },
  { label: () => t('Liste à puces'), command: setBlock('bullet') },
  { label: () => t('Liste numérotée'), command: setBlock('ordered') },
  { label: () => t('Liste de cases'), command: setBlock('task') },
  { label: () => t('Citation'), command: setBlock('quote') },
  { label: () => t('Bloc de code'), command: insertCodeBlock },
  { label: () => t('Tableau'), command: insertTable },
  { label: () => t('Séparateur'), command: insertDivider },
];

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const matches = (label: string, query: string) =>
  fold(label)
    .split(/\s+/)
    .some((word) => word.startsWith(query));

function apply(command: StateCommand) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    view.dispatch({ changes: { from, to, insert: '' }, selection: { anchor: from } });
    command({ state: view.state, dispatch: (tr) => view.dispatch(tr) });
  };
}

export function slashSource(ctx: CompletionContext): CompletionResult | null {
  if (ctx.view?.composing) return null;
  const line = ctx.state.doc.lineAt(ctx.pos);
  const m = LINE.exec(ctx.state.sliceDoc(line.from, ctx.pos));
  if (!m) return null;
  const query = fold(m[1]);
  const options = ITEMS.map((i) => ({ label: i.label(), command: i.command }))
    .filter((i) => matches(i.label, query))
    .map((i): Completion => ({ label: i.label, apply: apply(i.command) }));
  if (options.length === 0) return null;
  return { from: ctx.pos - m[1].length - 1, options, filter: false };
}

export function slashMenu(): Extension {
  return autocompletion({ override: [slashSource], icons: false });
}
