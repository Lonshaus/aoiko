<script lang="ts">
  import { untrack } from 'svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import type { Account, FrequentItem, IncomeType } from '../../db/types';
  import {
    addFrequentItem,
    emptyItemInput,
    type FrequentItemProblem,
  } from '../../domain/frequent-items';
  import { describeStorageError } from '../../lib/storage-error';
  import { m } from '../../paraglide/messages';
  import ChoiceGroup from '../ChoiceGroup.svelte';
  import { frequentItemProblemText } from '../frequent-item-problem';
  import { listedAccounts } from '../item-search';
  import { accountDescription } from './labels';

  interface Props {
    kind: 'expense' | 'income';
    // 検索欄に打ってあった語
    name: string;
    accounts: readonly Account[];
    realEstate: boolean;
    onclose: () => void;
    onadded: (item: FrequentItem) => void;
  }

  let { kind, name, accounts, realEstate, onclose, onadded }: Props = $props();
  // 開いた時点の語から始める。親は開くたびにこのダイアログを作り直す
  let itemName = $state(untrack(() => name.trim()));
  let accountCode = $state('');
  let problem = $state<FrequentItemProblem | null>(null);
  let error = $state('');
  let saving = $state(false);
  let nameField = $state<HTMLInputElement | null>(null);

  const PRIVATE_CODE = '1610';
  const groups = $derived(listedAccounts(accounts, kind, realEstate));
  const question = $derived(
    kind === 'expense' ? m.simple_item_add_which_expense() : m.simple_item_add_which_income(),
  );
  const problemText = $derived.by(() => {
    if (problem === null) {
      return '';
    }
    return problem === 'accountRequired'
      ? m.simple_item_add_error_which()
      : frequentItemProblemText(problem);
  });

  function typeLabel(type: IncomeType): string {
    return type === 'business'
      ? m.journal_form_income_type_business()
      : m.journal_form_income_type_real_estate();
  }
  function choice(account: Account) {
    const description = accountDescription(account.code);
    return {
      value: account.code,
      label: description?.description ?? account.name,
      hint: [description?.examples, m.simple_account_label({ account: account.name })]
        .filter(Boolean)
        .join(' / '),
    };
  }

  async function submit(e: Event) {
    e.preventDefault();
    if (saving) {
      return;
    }
    saving = true;
    problem = null;
    error = '';
    try {
      const result = await addFrequentItem({ ...emptyItemInput(), name: itemName, accountCode });
      if ('problem' in result) {
        problem = result.problem;
      } else {
        onadded(result.item);
      }
    } catch (err) {
      error = describeStorageError(err);
    } finally {
      saving = false;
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
  <!-- 閉じた後のフォーカス先は呼び出し側が決める -->
  <AlertDialog.Content
    class="flex max-h-[85vh] flex-col gap-3"
    onOpenAutoFocus={(e) => {
      e.preventDefault();
      nameField?.focus();
    }}
    onCloseAutoFocus={(e) => e.preventDefault()}
  >
    <form onsubmit={submit} novalidate class="flex min-h-0 min-w-0 flex-col gap-3">
      <div class="-m-1 min-h-0 space-y-4 overflow-y-auto p-1">
        <AlertDialog.Header>
          <AlertDialog.Title>{m.simple_item_add()}</AlertDialog.Title>
          <AlertDialog.Description>{m.simple_item_add_description()}</AlertDialog.Description>
        </AlertDialog.Header>
        <label class="block min-w-0">
          <span class="text-xs text-muted-foreground">{m.frequent_items_name()}</span>
          <input
            type="text"
            name="addItemName"
            autocomplete="off"
            bind:this={nameField}
            bind:value={itemName}
            class="mt-1 h-11 w-full rounded border bg-background px-3 text-sm text-foreground"
          />
        </label>
        <fieldset class="min-w-0 space-y-2">
          <legend class="mb-1 text-sm font-medium">{question}</legend>
          {#each groups as group (group.type)}
            <ChoiceGroup
              legend={typeLabel(group.type)}
              hideLegend={!realEstate}
              name="addItemAccount"
              value={accountCode}
              options={group.items.map(choice)}
              onchange={(code) => (accountCode = code)}
            />
          {/each}
          {#if kind === 'expense'}
            <ChoiceGroup
              legend={m.simple_list_private()}
              hideLegend
              name="addItemAccount"
              value={accountCode}
              options={[
                {
                  value: PRIVATE_CODE,
                  label: m.simple_list_private(),
                  hint: m.simple_list_private_hint(),
                },
              ]}
              onchange={(code) => (accountCode = code)}
            />
          {/if}
        </fieldset>
      </div>
      {#if problemText}
        <p class="text-sm text-destructive" role="alert">{problemText}</p>
      {/if}
      {#if error}
        <p class="text-sm text-destructive" role="alert">{error}</p>
      {/if}
      <AlertDialog.Footer class="flex-row flex-wrap justify-end">
        <AlertDialog.Cancel type="button">{m.common_cancel()}</AlertDialog.Cancel>
        <button
          type="submit"
          disabled={saving}
          class="h-10 rounded bg-primary px-4 text-primary-foreground hover:opacity-90 disabled:opacity-50"
        >
          {m.frequent_items_register()}
        </button>
      </AlertDialog.Footer>
    </form>
  </AlertDialog.Content>
</AlertDialog.Root>
