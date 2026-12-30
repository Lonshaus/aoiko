<script lang="ts">
  import { ledger } from '../stores/ledger.svelte';
  import { groupByCategory } from '../domain/account-groups';
  import type { FrequentItemInput, FrequentItemProblem } from '../domain/frequent-items';
  import { amountInputError } from '../lib/amount-input';
  import { m } from '../paraglide/messages';
  import { frequentItemProblemText } from './frequent-item-problem';
  import AccountSelect from './AccountSelect.svelte';
  import AccountFinderButton from './AccountFinderButton.svelte';
  import type { FinderTarget } from './account-finder';

  interface Props {
    input: FrequentItemInput;
    problem: FrequentItemProblem | null;
    // 科目の検索を開く。ダイアログは呼び出し側が 1 つ持つ
    onfind?: ((target: FinderTarget) => void) | undefined;
  }

  let { input = $bindable(), problem, onfind }: Props = $props();

  const accounts = $derived(
    ledger.selectableAccounts.filter(
      (a) => ledger.realEstateIncomeEnabled || a.incomeType !== 'realEstate',
    ),
  );
  const groups = $derived(groupByCategory(accounts));
  const fieldClass = 'mt-1 w-full h-11 px-3 bg-background border rounded text-foreground text-sm';
</script>

<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
  <label class="block min-w-0 sm:col-span-2">
    <span class="text-xs text-muted-foreground">{m.frequent_items_name()}</span>
    <input
      type="text"
      name="frequentItemName"
      autocomplete="off"
      bind:value={input.name}
      class={fieldClass}
    />
  </label>
  <div class="flex min-w-0 items-end gap-2">
    <label class="block min-w-0 flex-1">
      <span class="text-xs text-muted-foreground">{m.frequent_items_account()}</span>
      <AccountSelect
        bind:value={input.accountCode}
        {groups}
        placeholder={m.journal_form_account_select()}
        name="frequentItemAccount"
        ariaLabel={m.frequent_items_account()}
        class={fieldClass}
      />
    </label>
    {#if onfind}
      <AccountFinderButton
        field={m.frequent_items_account()}
        onopen={(opener) =>
          onfind({
            opener,
            field: m.frequent_items_account(),
            accounts: () => accounts,
            onpick: (code) => (input.accountCode = code),
          })}
      />
    {/if}
  </div>
  <div class="flex min-w-0 items-end gap-2">
    <label class="block min-w-0 flex-1">
      <span class="text-xs text-muted-foreground">{m.frequent_items_payment()}</span>
      <AccountSelect
        bind:value={input.paymentAccountCode}
        {groups}
        placeholder={m.frequent_items_payment_none()}
        name="frequentItemPayment"
        ariaLabel={m.frequent_items_payment()}
        class={fieldClass}
      />
    </label>
    {#if onfind}
      <AccountFinderButton
        field={m.frequent_items_payment()}
        onopen={(opener) =>
          onfind({
            opener,
            field: m.frequent_items_payment(),
            accounts: () => accounts,
            onpick: (code) => (input.paymentAccountCode = code),
          })}
      />
    {/if}
  </div>
  <label class="block min-w-0">
    <span class="text-xs text-muted-foreground">{m.order_th_tax_rate()}</span>
    <select name="frequentItemTaxRate" bind:value={input.taxRate} class={fieldClass}>
      <option value="">{m.frequent_items_tax_default()}</option>
      <option value={0}>{m.journal_tax_exempt()}</option>
      <option value={0.08}>{m.journal_tax_reduced()}</option>
      <option value={0.1}>{m.journal_tax_standard()}</option>
    </select>
  </label>
  <label class="block min-w-0">
    <span class="text-xs text-muted-foreground">{m.frequent_items_amount()}</span>
    <input
      type="number"
      name="frequentItemAmount"
      autocomplete="off"
      value={input.amount}
      oninput={(e) => (input.amount = e.currentTarget.value)}
      min="0"
      step="1"
      class="{fieldClass} text-right tabular-nums"
    />
  </label>
</div>
{#if problem !== null}
  <p class="text-sm text-destructive" role="alert">
    {frequentItemProblemText(problem, input.amount)}
  </p>
{:else if amountInputError(input.amount)}
  <p class="text-sm text-destructive">{amountInputError(input.amount)}</p>
{/if}
