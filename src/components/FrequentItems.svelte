<script lang="ts">
  import { db } from '../db';
  import type { FrequentItem } from '../db/types';
  import { ledger } from '../stores/ledger.svelte';
  import {
    emptyItemInput,
    inputFromItem,
    saveFrequentItem,
    type FrequentItemProblem,
  } from '../domain/frequent-items';
  import { formatStoredAmount } from '../lib/amount-input';
  import { describeStorageError } from '../lib/storage-error';
  import { replaceDisplayUnsafeChars } from '../lib/unsafe-chars';
  import { m } from '../paraglide/messages';
  import FrequentItemFields from './FrequentItemFields.svelte';
  import type { FinderTarget } from './account-finder';

  interface Props {
    ondelete: (name: string, run: () => Promise<void>) => void;
    onfind?: (target: FinderTarget) => void;
  }

  let { ondelete, onfind }: Props = $props();

  let input = $state(emptyItemInput());
  let editingId = $state<string | undefined>(undefined);
  let problem = $state<FrequentItemProblem | null>(null);
  let error = $state('');

  function reset() {
    input = emptyItemInput();
    editingId = undefined;
    problem = null;
    error = '';
  }

  function edit(item: FrequentItem) {
    input = inputFromItem(item);
    editingId = item.id;
    problem = null;
    error = '';
  }

  async function submit(e: Event) {
    e.preventDefault();
    error = '';
    try {
      problem = await saveFrequentItem($state.snapshot(input), editingId);
      if (problem === null) {
        reset();
      }
    } catch (err) {
      error = describeStorageError(err);
    }
  }

  function remove(item: FrequentItem) {
    ondelete(replaceDisplayUnsafeChars(item.name), async () => {
      await db.frequentItems.delete(item.id);
      if (editingId === item.id) {
        reset();
      }
    });
  }

  function accountLabel(code: string): string {
    const account = ledger.allAccounts.find((a) => a.code === code);
    return account ? `${account.code} ${account.name}` : code;
  }

  function summary(item: FrequentItem): string {
    const parts = [accountLabel(item.accountCode)];
    if (item.paymentAccountCode !== undefined) {
      parts.push(accountLabel(item.paymentAccountCode));
    }
    if (item.taxRate !== undefined) {
      parts.push(
        item.taxRate === 0 ? m.journal_tax_exempt() : `${Math.round(item.taxRate * 100)}%`,
      );
    }
    if (item.amount !== undefined) {
      parts.push(formatStoredAmount(item.amount));
    }
    return parts.join(' / ');
  }
</script>

<section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
  <h3 class="text-lg font-semibold">{m.frequent_items_title()}</h3>
  <p class="text-xs text-muted-foreground">{m.frequent_items_intro()}</p>
  <form onsubmit={submit} novalidate class="space-y-3" data-testid="frequent-item-form">
    <FrequentItemFields bind:input {problem} {onfind} />
    {#if error}
      <p class="text-sm text-destructive">{error}</p>
    {/if}
    <div class="flex flex-wrap justify-end gap-2">
      {#if editingId !== undefined}
        <button type="button" onclick={reset} class="px-4 h-11 border rounded hover:bg-accent">
          {m.common_cancel()}
        </button>
      {/if}
      <button
        type="submit"
        class="px-4 h-11 bg-primary text-primary-foreground rounded hover:opacity-90"
      >
        {editingId === undefined ? m.settings_action_add() : m.frequent_items_update()}
      </button>
    </div>
  </form>
  {#if ledger.frequentItems.length > 0}
    <ul class="space-y-1">
      {#each ledger.frequentItems as item (item.id)}
        <li
          class="flex flex-wrap gap-3 items-center border rounded px-3 py-2 bg-background text-sm"
        >
          <span class="font-medium break-all">{replaceDisplayUnsafeChars(item.name)}</span>
          <span class="flex-1 min-w-32 text-xs text-muted-foreground break-words">
            {summary(item)}
          </span>
          <button
            type="button"
            onclick={() => edit(item)}
            class="text-xs text-muted-foreground hover:text-foreground py-2"
          >
            {m.settings_action_edit()}
          </button>
          <button
            type="button"
            onclick={() => remove(item)}
            class="text-xs text-muted-foreground hover:text-destructive py-2"
          >
            {m.settings_action_delete()}
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-sm text-muted-foreground">{m.frequent_items_empty()}</p>
  {/if}
</section>
