<script lang="ts">
  import type { Block } from '../../domain/simple-entry';
  import { stashSettingsTarget } from '../../lib/settings-target';
  import { link } from '../../router.svelte';
  import { m } from '../../paraglide/messages';
  import { reasonLabel } from './labels';

  interface Props {
    block: Block;
    ondetailed: () => void;
    onsearchagain: () => void;
  }

  let { block, ondetailed, onsearchagain }: Props = $props();
  const linkClass = 'inline-block rounded border px-3 py-1.5 text-sm hover:bg-accent';
</script>

<div class="space-y-2 rounded-lg border border-amber-500 px-3 py-2 text-sm" role="status">
  <p class="text-warning">{reasonLabel(block.reason)}</p>
  <div class="flex flex-wrap gap-2">
    {#if block.reason === 'assetRefund'}
      <a href="/journal" {@attach link} class={linkClass}>{m.simple_open_journal()}</a>
    {/if}
    {#if block.type === 'detailed'}
      <button type="button" onclick={ondetailed} class={linkClass}>
        {m.simple_open_detailed()}
      </button>
    {:else if block.type === 'openingSetup'}
      <a
        href="/opening-setup"
        {@attach link}
        onclick={() => stashSettingsTarget('basic')}
        class={linkClass}
      >
        {m.simple_open_opening()}
      </a>
    {:else if block.type === 'searchAgain'}
      <button type="button" onclick={onsearchagain} class={linkClass}>
        {m.simple_search_again()}
      </button>
    {/if}
  </div>
</div>
