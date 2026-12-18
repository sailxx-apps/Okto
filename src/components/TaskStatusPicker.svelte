<script lang="ts">
  import Icon from './Icon.svelte';
  import { store } from '../lib/store.svelte';
  import { TASK_STATUSES, type TaskStatus } from '../lib/taskWorkflow';

  let { value, onchange, compact = false }: { value: TaskStatus; onchange: (status: TaskStatus) => void; compact?: boolean } = $props();
</script>

<div class="status-picker" class:compact role="group" aria-label={store.t('taskStatus')}>
  {#each TASK_STATUSES as option (option.id)}
    <button type="button" class="status-option" style:--status-color={option.color} aria-pressed={value === option.id} onclick={() => onchange(option.id)}>
      <Icon name={option.icon} size={18} />
      <span>{store.t(option.label)}</span>
    </button>
  {/each}
</div>

<style>
  .status-picker { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
  .status-option { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 8px 11px; border-radius: 12px; text-align: left; font-size: 13px; font-weight: 600; color: var(--ink); background: var(--well); border: 1px solid var(--line); touch-action: manipulation; }
  .status-option :global(svg) { flex-shrink: 0; color: var(--status-color); }
  .status-option[aria-pressed='true'] { background: color-mix(in srgb, var(--status-color) 13%, var(--bg)); border-color: var(--status-color); }
  .status-option:active { transform: scale(.98); }
  .compact .status-option { min-height: 36px; border-radius: 8px; padding: 6px 8px; }
  @media (max-width: 325px) { .status-picker { grid-template-columns: 1fr; } }
</style>
