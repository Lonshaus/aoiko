<script lang="ts">
  import { untrack } from 'svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import {
    saveFrequentItem,
    type FrequentItemProblem,
    type ItemFromEntry,
  } from '../domain/frequent-items';
  import { formatStoredAmount } from '../lib/amount-input';
  import { describeStorageError } from '../lib/storage-error';
  import { m } from '../paraglide/messages';
  import FrequentItemFields from './FrequentItemFields.svelte';
  import AccountFinder from './AccountFinder.svelte';
  import type { FinderTarget } from './account-finder';

  interface Props {
    source: ItemFromEntry;
    onclose: () => void;
    onsaved: () => void;
  }

  let { source, onclose, onsaved }: Props = $props();
  // 開いた時点の内容から始める。親は開くたびにこのダイアログを作り直す。
  let input = $state(untrack(() => ({ ...source.input })));
  let problem = $state<FrequentItemProblem | null>(null);
  let error = $state('');
  let finding = $state.raw<FinderTarget | null>(null);

  async function submit(e: Event) {
    e.preventDefault();
    error = '';
    try {
      problem = await saveFrequentItem($state.snapshot(input));
      if (problem === null) {
        onsaved();
      }
    } catch (err) {
      error = describeStorageError(err);
    }
  }
</script>

<AlertDialog.Root
  open={true}
  onOpenChange={(o) => {
    if (!o) {
      onclose();
    }
  }}
>
  <AlertDialog.Content class="max-h-[85vh] overflow-y-auto">
    <AlertDialog.Header>
      <AlertDialog.Title>{m.frequent_items_save_title()}</AlertDialog.Title>
      <AlertDialog.Description>{m.frequent_items_save_description()}</AlertDialog.Description>
    </AlertDialog.Header>
    <form onsubmit={submit} novalidate class="min-w-0 space-y-3">
      <FrequentItemFields bind:input {problem} onfind={(target) => (finding = target)} />
      {#if source.offeredAmount !== ''}
        <label class="flex items-center gap-2 text-sm cursor-pointer">
          <input
            type="checkbox"
            name="frequentItemUseAmount"
            checked={input.amount === source.offeredAmount}
            onchange={(e) => (input.amount = e.currentTarget.checked ? source.offeredAmount : '')}
          />
          {m.frequent_items_use_amount({ amount: formatStoredAmount(source.offeredAmount) })}
        </label>
      {/if}
      {#if source.hasUnsavedExtras}
        <p class="text-xs text-muted-foreground">{m.frequent_items_extras_note()}</p>
      {/if}
      {#if error}
        <p class="text-sm text-destructive">{error}</p>
      {/if}
      <AlertDialog.Footer>
        <AlertDialog.Cancel type="button">{m.common_cancel()}</AlertDialog.Cancel>
        <button
          type="submit"
          class="px-4 h-10 bg-primary text-primary-foreground rounded hover:opacity-90"
        >
          {m.frequent_items_register()}
        </button>
      </AlertDialog.Footer>
    </form>
    <AccountFinder target={finding} onclose={() => (finding = null)} />
  </AlertDialog.Content>
</AlertDialog.Root>
