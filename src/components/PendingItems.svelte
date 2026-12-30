<script lang="ts">
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import type { PendingItem } from '../db/types';
  import { deletePendingItem } from '../domain/pending-items';
  import { formatStoredAmount } from '../lib/amount-input';
  import { describeStorageError } from '../lib/storage-error';
  import { ledger } from '../stores/ledger.svelte';
  import { m } from '../paraglide/messages';
  import { openAssetRegistration } from './simple-entry/open-asset';

  interface Props {
    ondecide: (item: PendingItem) => void;
  }

  let { ondecide }: Props = $props();
  let deleting = $state<PendingItem | null>(null);
  let error = $state('');

  function title(item: PendingItem): string {
    return item.description || m.simple_pending_untitled();
  }
  async function remove() {
    const item = deleting;
    deleting = null;
    if (!item) {
      return;
    }
    error = '';
    try {
      await deletePendingItem(item);
    } catch (e) {
      error = describeStorageError(e);
    }
  }
  const buttonClass = 'rounded border px-3 py-1.5 text-sm hover:bg-accent';
</script>

{#if ledger.pendingItems.length > 0}
  <section class="space-y-3" data-testid="pending-items">
    <header class="flex items-baseline justify-between">
      <h2 class="text-lg font-semibold">{m.simple_pending_title()}</h2>
      <span class="text-xs text-muted-foreground tabular-nums">
        {m.simple_pending_count({ count: ledger.pendingItems.length })}
      </span>
    </header>
    <p class="text-xs text-muted-foreground">{m.simple_pending_intro()}</p>
    {#if error}
      <p class="text-sm text-destructive" role="alert">{error}</p>
    {/if}
    <ul class="divide-y rounded-xl bg-card text-card-foreground shadow-sm">
      {#each ledger.pendingItems as item (item.id)}
        <li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div class="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
            <p class="text-sm font-medium">{title(item)}</p>
            <p class="text-xs text-muted-foreground tabular-nums">
              {item.date}
              {#if item.amount !== ''}
                ・{formatStoredAmount(item.amount)}
              {/if}
            </p>
            {#if item.type === 'assetRegistration'}
              <p class="text-xs text-warning">{m.simple_pending_asset_badge()}</p>
            {/if}
          </div>
          <div class="flex flex-wrap gap-2">
            {#if item.type === 'assetRegistration'}
              <button
                type="button"
                class={buttonClass}
                aria-label={m.simple_pending_register_label({ name: title(item) })}
                onclick={() => openAssetRegistration(item.id)}
              >
                {m.simple_register_asset()}
              </button>
            {:else}
              <button
                type="button"
                class={buttonClass}
                aria-label={m.simple_pending_decide_label({ name: title(item) })}
                onclick={() => ondecide(item)}
              >
                {m.simple_pending_decide()}
              </button>
            {/if}
            <button
              type="button"
              class={buttonClass}
              aria-label={m.simple_pending_delete_label({ name: title(item) })}
              onclick={() => (deleting = item)}
            >
              {m.simple_pending_delete()}
            </button>
          </div>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<AlertDialog.Root
  open={deleting !== null}
  onOpenChange={(open) => {
    if (!open) {
      deleting = null;
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{m.simple_pending_delete_title()}</AlertDialog.Title>
      <AlertDialog.Description>
        {deleting?.type === 'assetRegistration'
          ? m.simple_pending_asset_delete_desc()
          : m.simple_pending_delete_desc()}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action onclick={remove}>{m.simple_pending_delete()}</AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
