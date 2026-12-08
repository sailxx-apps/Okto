<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { store } from '../lib/store.svelte';

  let { title, onclose, children, head, footer, top = false }: { title: string; onclose: () => void; children: Snippet; head?: Snippet; footer?: Snippet; top?: boolean } = $props();
  let dialog: HTMLDialogElement;

  onMount(() => {
    dialog.showModal();
    (document.activeElement as HTMLElement | null)?.blur();
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
  class="sheet"
  class:top
  class:editor={Boolean(footer)}
  bind:this={dialog}
  aria-label={title}
  onclose={onclose}
  onclick={(e) => {
    if (e.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) dialog.close();
  }}
>
  <div class="sheet-head">
    <h2>{title}</h2>
    <div class="sheet-tools">
      {@render head?.()}
      <button class="icon-btn" type="button" aria-label={store.t('close')} onclick={() => dialog.close()}><Icon name="close" /></button>
    </div>
  </div>
  {#if footer}
    <div class="editor-body">{@render children()}</div>
    <footer>{@render footer()}</footer>
  {:else}
    {@render children()}
  {/if}
</dialog>

<style>
  .sheet-tools { display: flex; align-items: center; gap: 4px; }
  .sheet.editor[open] { display: flex; flex-direction: column; padding: 0; overflow: hidden; }
  .editor .sheet-head { flex: none; position: relative; z-index: 1; margin: 0; padding: 8px 12px 4px 16px; border: 0; }
  .editor-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 4px 16px 10px; scrollbar-width: thin; }
  footer { flex: none; padding: 8px 16px max(10px, env(safe-area-inset-bottom)); border-top: 1px solid var(--line); }
  footer :global(.row-btns) { margin-top: 0; }
  footer :global(.row-btns > button) { height: 44px; }
  @media (max-width: 560px) {
    .sheet.editor:not(.top) { --sheet-top: max(8px, env(safe-area-inset-top)); --sheet-bottom: max(8px, env(safe-area-inset-bottom)); }
  }
  @media (min-width: 561px) {
    .sheet.editor.top { height: min(720px, calc(100dvh - 56px)); }
  }
</style>
