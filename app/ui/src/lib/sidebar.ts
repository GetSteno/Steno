// Sidebar: two saved modes, expanded or collapsed to an icon rail. In a narrow window (text zoomed
// in) it is shown as the rail whatever the saved mode, and its toggle opens the full sidebar over
// the content until it is closed. Pure logic, tested on its own.

export type SidebarMode = 'expanded' | 'collapsed';
/** The full sidebar over the content, in a narrow window only: `hidden` or `shown`. */
export type PeekPhase = 'hidden' | 'shown';

export const STORAGE_KEY = 'steno.sidebar.collapsed';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * État mémorisé ; toute erreur d'accès au stockage (navigation privée, bac à sable) vaut « déployée ».
 * `key`: another collapsible part of the interface remembered the same way (« À venir »).
 */
export function readCollapsed(storage: StorageLike | null | undefined, key = STORAGE_KEY): boolean {
  try {
    return storage?.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function writeCollapsed(storage: StorageLike | null | undefined, collapsed: boolean, key = STORAGE_KEY): void {
  try {
    storage?.setItem(key, collapsed ? '1' : '0');
  } catch {
    // Stockage indisponible : l'état ne sera simplement pas mémorisé.
  }
}

export type SidebarState = { mode: SidebarMode; peek: PeekPhase };

export interface SidebarOptions {
  collapsed: boolean;
  onChange?: (s: SidebarState) => void;
  /** Called on every saved change (expanded / collapsed). */
  persist?: (collapsed: boolean) => void;
}

export class SidebarController {
  mode: SidebarMode;
  peek: PeekPhase = 'hidden';
  /** Window too narrow for the docked sidebar (text zoomed in): shown collapsed whatever the
   *  saved mode, which is kept for when the window is wide again. */
  private narrow = false;
  private saved: SidebarMode;
  private readonly onChange?: (s: SidebarState) => void;
  private readonly persist?: (collapsed: boolean) => void;

  constructor(o: SidebarOptions) {
    this.mode = o.collapsed ? 'collapsed' : 'expanded';
    this.saved = this.mode;
    this.onChange = o.onChange;
    this.persist = o.persist;
  }

  get collapsed(): boolean {
    return this.mode === 'collapsed';
  }
  /** The full sidebar is shown: expanded, or open over the content in a narrow window. */
  get visible(): boolean {
    return this.mode === 'expanded' || this.peek === 'shown';
  }
  get state(): SidebarState {
    return { mode: this.mode, peek: this.peek };
  }

  private emit() {
    this.onChange?.(this.state);
  }
  private setPeek(p: PeekPhase) {
    if (this.peek === p) return;
    this.peek = p;
    this.emit();
  }

  setMode(mode: SidebarMode) {
    this.saved = mode;
    this.persist?.(mode === 'collapsed');
    this.apply(this.narrow ? 'collapsed' : mode);
  }
  private apply(mode: SidebarMode) {
    const changed = mode !== this.mode || this.peek !== 'hidden';
    this.mode = mode;
    this.peek = 'hidden';
    if (changed) this.emit();
  }
  /** The window became too narrow for the docked sidebar, or wide enough again. Not saved. */
  setNarrow(on: boolean) {
    if (on === this.narrow) return;
    this.narrow = on;
    this.apply(on ? 'collapsed' : this.saved);
  }
  collapse() {
    this.setMode('collapsed');
  }
  expand() {
    this.setMode('expanded');
  }
  /** Button, ⌘\ and the command palette. In a narrow window, opens or closes the overlay. */
  toggle() {
    if (this.narrow) {
      if (this.peek === 'shown') this.dismiss();
      else this.show();
      return;
    }
    this.setMode(this.mode === 'expanded' ? 'collapsed' : 'expanded');
  }
  /** Opens the full sidebar over the content (narrow window only). */
  show() {
    if (!this.narrow || this.mode !== 'collapsed') return;
    this.setPeek('shown');
  }
  /** Closes the overlay (Escape, a navigation, the command palette). */
  dismiss() {
    this.setPeek('hidden');
  }
}
