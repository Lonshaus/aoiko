<script lang="ts">
  import { liveQuery } from 'dexie';
  import type { Account } from '../../db/types';
  import { openInvoices, type OpenInvoice } from '../../domain/invoice-receipt';
  import {
    INCOME_SOURCES,
    MOVEMENTS,
    wordById,
    type Movement,
    type SimpleAnswer,
    type SimplePlan,
    type SimpleState,
  } from '../../domain/simple-entry';
  import { aiReady } from '../../lib/ai-ready';
  import { formatJPY } from '../../lib/decimal';
  import { link } from '../../router.svelte';
  import { ledger } from '../../stores/ledger.svelte';
  import { m } from '../../paraglide/messages';
  import ChoiceGroup from '../ChoiceGroup.svelte';
  import ItemSearch from '../ItemSearch.svelte';
  import type { ExtraResult, SearchPick } from '../item-search';
  import AskAi from './AskAi.svelte';
  import OutcomeQuestions from './OutcomeQuestions.svelte';
  import {
    accountDescription,
    INCOME_SOURCE_LABELS,
    MOVEMENT_LABELS,
    noteLabel,
    wordLabel,
  } from './labels';

  interface Props {
    form: SimpleState;
    plan: SimplePlan;
    query: string;
    extras: readonly ExtraResult[];
    // 一覧の先頭に出す、利用者が登録した項目
    own: readonly ExtraResult[];
    onadd: () => void;
    accounts: readonly Account[];
    onpick: (pick: SearchPick) => void;
    onreselect: () => void;
    onquery: (query: string) => void;
    onmovement: (movement: Movement) => void;
    oninvoice: (invoice: OpenInvoice) => void;
    ondetailed: () => void;
  }

  let {
    form = $bindable(),
    plan,
    query = $bindable(),
    extras,
    own,
    onadd,
    accounts,
    onpick,
    onreselect,
    onquery,
    onmovement,
    oninvoice,
    ondetailed,
  }: Props = $props();

  const invoices = liveQuery(openInvoices);
  const searchKind = $derived(form.kind === 'income' ? 'income' : 'expense');
  // 候補が見つからなかったときに 1 度だけ確かめる。設定を変えれば、この画面は作り直される
  let ready: Promise<boolean> | undefined;
  function askable(): Promise<boolean> {
    return (ready ??= aiReady());
  }
  // 口座の間の移動は、口座の内訳が 2 つ以上あるときだけ出す
  const movements = $derived(
    MOVEMENTS.filter(
      (movement) => movement !== 'accountTransfer' || ledger.subAccountsFor('1130').length >= 2,
    ),
  );
  const searching = $derived(form.kind !== 'movement' || form.movement === 'purchaseRefund');
  const selected = $derived.by(() => {
    const selection = form.selection;
    if (selection === null) {
      return null;
    }
    if (selection.type === 'word') {
      const word = wordById(selection.id);
      return word ? wordLabel(word, selection.name) : null;
    }
    return accountDescription(selection.code)?.description ?? accountName(selection.code);
  });
  const note = $derived(plan.leaf?.type === 'account' ? plan.leaf.note : undefined);
  const deductionNote = $derived(note?.endsWith('Deduction') === true);

  function accountName(code: string): string {
    return ledger.allAccounts.find((a) => a.code === code)?.name ?? code;
  }
  function answer(answers: SimpleAnswer[]) {
    if (form.selection?.type === 'word') {
      form.selection = { ...form.selection, answers };
    }
  }
  function vendorName(vendorId: string): string {
    return ledger.vendors.find((v) => v.id === vendorId)?.name ?? '';
  }
</script>

{#snippet addButton()}
  <!-- 返金の検索は返された支払いを選ぶ場面なので、追加は出さない -->
  {#if form.kind !== 'movement'}
    <button
      type="button"
      data-add-item
      onclick={onadd}
      class="rounded border bg-background px-3 py-1.5 text-sm hover:bg-accent"
    >
      {m.simple_item_add()}
    </button>
  {/if}
{/snippet}

{#if form.kind === 'movement'}
  <ChoiceGroup
    legend={m.simple_what_title_movement()}
    hideLegend
    name="simpleMovement"
    value={form.movement}
    options={movements.map((movement) => ({
      value: movement,
      label: MOVEMENT_LABELS[movement].label(),
      hint: MOVEMENT_LABELS[movement].hint(),
    }))}
    onchange={onmovement}
  />
{/if}

{#if searching}
  {#if form.movement === 'purchaseRefund'}
    <p class="text-sm font-medium">{m.simple_what_title_refund()}</p>
  {/if}
  {#if selected === null}
    <ItemSearch
      name="simpleSearch"
      kind={searchKind}
      bind:query
      {onquery}
      {accounts}
      chart={ledger.allAccounts}
      realEstate={ledger.realEstateIncomeEnabled}
      {extras}
      {own}
      actions={addButton}
      privateOption
      {onpick}
    >
      {#snippet noResult(text)}
        {#await askable() then available}
          {#if available}
            {#key `${searchKind}:${text}`}
              <AskAi
                query={text}
                kind={searchKind}
                onpick={(code) => onpick({ type: 'account', code })}
              />
            {/key}
          {/if}
        {/await}
      {/snippet}
    </ItemSearch>
  {:else}
    <div
      data-selected
      tabindex="-1"
      class="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-accent/40 px-3 py-2 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <div class="min-w-0 [overflow-wrap:anywhere]">
        <p class="text-sm font-medium">{m.simple_selected({ name: selected })}</p>
        <!-- 入金の相手は売掛金になるので、売上の科目名は出さない -->
        {#if plan.account !== '' && plan.account !== '1310'}
          <p class="text-xs text-muted-foreground">
            {m.simple_account_label({ account: accountName(plan.account) })}
          </p>
        {/if}
      </div>
      <button
        type="button"
        onclick={onreselect}
        class="rounded border bg-background px-3 py-1.5 text-sm hover:bg-accent"
      >
        {m.simple_change()}
      </button>
    </div>
    <OutcomeQuestions asked={plan.asked} name="simpleQuestion" onanswer={answer} />
  {/if}
{/if}

{#if plan.show.bookedAsAsset}
  <ChoiceGroup
    legend={m.simple_booked_asset_q()}
    name="simpleBookedAsAsset"
    value={form.bookedAsAsset}
    options={[
      { value: 'yes', label: m.simple_answer_yes() },
      { value: 'no', label: m.simple_answer_no() },
    ]}
    onchange={(value) => (form.bookedAsAsset = value)}
  />
{/if}

{#if note}
  <div class="rounded-lg border border-amber-500 px-3 py-2 text-sm text-warning" role="status">
    <p>{noteLabel(note)}</p>
    {#if deductionNote}
      <a href="/income-deductions" {@attach link} class="underline">
        {m.simple_open_deductions()}
      </a>
    {:else if (note === 'exportSales' || note === 'reverseCharge') && form.incomeSource !== 'invoice'}
      <button type="button" onclick={ondetailed} class="underline">
        {m.simple_open_detailed()}
      </button>
    {/if}
  </div>
{/if}

{#if plan.show.incomeSource}
  <ChoiceGroup
    legend={m.simple_income_title()}
    name="simpleIncomeSource"
    value={form.incomeSource}
    options={INCOME_SOURCES.map((source) => ({
      value: source,
      label: INCOME_SOURCE_LABELS[source](),
    }))}
    onchange={(value) => {
      form.incomeSource = value;
      form.invoiceId = '';
    }}
  />
  {#if form.incomeSource === 'invoice'}
    {#if $invoices && $invoices.length === 0}
      <p class="text-sm text-muted-foreground" role="status">{m.simple_invoice_list_empty()}</p>
    {:else}
      <ChoiceGroup
        legend={m.simple_invoice_list_title()}
        name="simpleInvoice"
        class="grid-cols-1"
        value={form.invoiceId}
        options={($invoices ?? []).map((open) => ({
          value: open.invoice.id,
          label: m.simple_invoice_option({
            number: open.invoice.number,
            vendor: vendorName(open.invoice.vendorId),
            amount: formatJPY(open.remaining.toString()),
          }),
          ...(open.invoice.dueDate
            ? { hint: m.simple_invoice_due({ date: open.invoice.dueDate }) }
            : {}),
        }))}
        onchange={(id) => {
          const open = $invoices?.find((o) => o.invoice.id === id);
          if (open) {
            oninvoice(open);
          }
        }}
      />
    {/if}
  {/if}
{/if}
