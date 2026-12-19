<script lang="ts">
  import { MARK_CENTER, MARK_LEFT, MARK_RIGHT, appIconStyle } from './appIcons';
  // App logo: two open pages framing a fountain-pen nib in negative space.
  // `tile` adds the app icon's gradient background: the `icon` chosen (`profile.app_icon`), the
  // default sage-and-forest one otherwise. Same drawing as the Dock icons (`appIcons.ts`).
  // Decorative unless given a `title`: every place that shows it today writes the app name or a
  // heading right next to it, so assistive technology skips it (WCAG 1.1.1, issue #302). Give a
  // translated `title` only where the logo stands alone.
  let { size = 24, tile = false, title, icon }: { size?: number; tile?: boolean; title?: string; icon?: string | null } = $props();
  const uid = Math.random().toString(36).slice(2, 8);
  const style = $derived(appIconStyle(icon));
</script>

<svg
  width={size}
  height={size}
  viewBox={tile ? '0 0 100 100' : '16 16 68 68'}
  role={title ? 'img' : undefined}
  aria-label={title || undefined}
  aria-hidden={title ? undefined : 'true'}
  class="logo"
  style={tile ? '' : 'color: currentColor'}
>
  {#if tile}
    <defs>
      <linearGradient id="lg-{uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color={style.top} />
        <stop offset="1" stop-color={style.bottom} />
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="100" height="100" rx="22.4" fill="url(#lg-{uid})" />
    {#if style.edge}<rect x="0.4" y="0.4" width="99.2" height="99.2" rx="22" fill="none" stroke={style.edge} stroke-width="0.8" />{/if}
  {/if}
  <path d={MARK_LEFT} fill={tile ? style.stroke : 'currentColor'} />
  <path d={MARK_RIGHT} fill={tile ? (style.stroke2 ?? style.stroke) : 'currentColor'} />
  <path d={MARK_CENTER} fill={tile ? style.stroke : 'currentColor'} />
</svg>

<style>
  .logo {
    display: block;
    flex: none;
  }
</style>
