<script lang="ts">
  import { ledger } from '../stores/ledger.svelte';
  import { D, formatJPY } from '../lib/decimal';
  import { formatStoredAmount } from '../lib/amount-input';
  import JournalEntryForm from './JournalEntryForm.svelte';
  import SimpleEntryForm from '../components/simple-entry/SimpleEntryForm.svelte';
  import PendingItems from '../components/PendingItems.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { onDestroy, tick } from 'svelte';
  import { entryDraft, type EntryDraft, type Handover } from '../stores/entry-draft.svelte';
  import { setSetting } from '../lib/settings';
  import { describeStorageError } from '../lib/storage-error';
  import type { PendingItem } from '../db/types';
  import LegacyHostNotice from '../components/LegacyHostNotice.svelte';
  import BackupNotice from '../components/BackupNotice.svelte';
  import DataCheckNotice from '../components/DataCheckNotice.svelte';
  import ProcessingYearResetNotice from '../components/ProcessingYearResetNotice.svelte';
  import ScrollX from '../components/ScrollX.svelte';
  import { m } from '../paraglide/messages';

  const overview = $derived(ledger.monthlyOverview);
  const isPositive = $derived(!D(overview.netIncome).isNegative());

  type EntryMode = 'simple' | 'detailed';
  interface EntryForm {
    handover: () => { type: 'empty' } | { type: 'carry'; draft: EntryDraft } | { type: 'discard' };
  }
  // この取引だけを別の入力で続けるときの表示。利用者の切り替えだけが保存される
  let override = $state<EntryMode | null>(null);
  const mode = $derived(override ?? ledger.entryFormMode);
  let form = $state<EntryForm | null>(null);
  let formKey = $state(0);
  let formSection = $state<HTMLElement | null>(null);
  let modeError = $state('');
  // 入力が失われる切り替えは、確かめてから行う
  let confirming = $state<{ kind: 'switch' | 'load'; run: () => void } | null>(null);
  // 一度開いた入力欄は、後の読み込み失敗や年度の切り替えでも外さない
  const readyAtMount = ledger.entryStatus === 'ready';
  let opened = $state(readyAtMount);
  let pressedId: string | null = null;
  if (!readyAtMount) {
    void ledger.whenEntryReady().then(() => {
      opened = true;
      const id = pressedId;
      pressedId = null;
      // 待つ間に項目が変わることがあるので、今の行を引き直す
      const item = ledger.pendingItems.find((p) => p.id === id);
      if (item?.type === 'undecided') {
        decide(item);
      }
    });
  }
  // 離れた後に読み込みが終わっても、項目を受け渡さない
  onDestroy(() => {
    pressedId = null;
  });

  async function persist(next: EntryMode) {
    modeError = '';
    ledger.entryFormMode = next;
    override = null;
    try {
      await setSetting('entryFormMode', next);
    } catch (e) {
      modeError = describeStorageError(e);
    }
  }
  function show(handover: Handover | null, apply: () => void) {
    if (handover) {
      entryDraft.put(handover);
    }
    apply();
    formKey++;
  }
  // 切り替えた操作の部品は作り直しで消えるので、新しい入力欄の見出しへ焦点を移す
  async function focusForm() {
    await tick();
    formSection?.querySelector<HTMLElement>('h2')?.focus();
  }
  // 確認を挟むときは、閉じ終わるまで焦点がダイアログに引き戻されるので、終わってから移す
  let focusAfterClose = false;
  function onOpenChangeComplete(open: boolean) {
    if (!open && focusAfterClose) {
      focusAfterClose = false;
      void focusForm();
    }
  }
  function switchMode(next: EntryMode, keep: boolean) {
    if (next === mode) {
      return;
    }
    const current = form?.handover() ?? { type: 'empty' };
    const apply = () => {
      if (keep) {
        void persist(next);
      } else {
        override = next;
      }
    };
    if (current.type === 'discard') {
      confirming = {
        kind: 'switch',
        run: () => {
          focusAfterClose = true;
          show(null, apply);
        },
      };
      return;
    }
    show(current.type === 'carry' ? { draft: current.draft } : null, apply);
    void focusForm();
  }
  // 保留中の項目は簡易入力で開く。覚えた入力方法は変えない
  function decide(item: PendingItem) {
    // 開く前に受け渡すと後で古い項目が読み込まれるので、開くまでは ID だけ覚える
    if (!opened) {
      pressedId = item.id;
      formSection?.scrollIntoView({ block: 'start' });
      return;
    }
    const load = () => {
      show({ pendingItem: item }, () => (override = 'simple'));
      formSection?.scrollIntoView({ block: 'start' });
    };
    if ((form?.handover().type ?? 'empty') === 'empty') {
      load();
    } else {
      confirming = { kind: 'load', run: load };
    }
  }
  function onConfirm() {
    const run = confirming?.run;
    confirming = null;
    run?.();
  }
</script>

<div class="space-y-8">
  <LegacyHostNotice />
  <ProcessingYearResetNotice />
  <BackupNotice />
  <DataCheckNotice />

  <section class="bg-card text-card-foreground rounded-2xl p-8 space-y-6 shadow-sm">
    <header class="flex items-end justify-between">
      <div>
        <div class="text-xs text-muted-foreground">{m.home_overview_label()}</div>
        <div class="text-lg font-semibold tabular-nums">
          {m.home_overview_year_month({ year: overview.year, month: overview.month })}
        </div>
      </div>
      <div class="text-xs text-muted-foreground tabular-nums">
        {m.home_overview_entry_count({ count: overview.entryCount })}
      </div>
    </header>
    <div class="grid grid-cols-1 gap-4 md:grid-cols-3 md:gap-8">
      <div>
        <div class="text-xs text-muted-foreground mb-1">{m.home_overview_revenue()}</div>
        <div class="text-3xl font-bold tabular-nums">{formatJPY(overview.revenue)}</div>
      </div>
      <div>
        <div class="text-xs text-muted-foreground mb-1">{m.home_overview_expense()}</div>
        <div class="text-3xl font-bold tabular-nums">{formatJPY(overview.expense)}</div>
      </div>
      <div>
        <div class="text-xs text-muted-foreground mb-1">{m.home_overview_income()}</div>
        <div class={['text-3xl font-bold tabular-nums', { 'text-destructive': !isPositive }]}>
          {formatJPY(overview.netIncome)}
        </div>
      </div>
    </div>
    {#if overview.unreadableCount > 0}
      <p class="text-xs text-destructive" role="status">
        {m.home_overview_unreadable({ count: overview.unreadableCount })}
      </p>
    {/if}
  </section>

  {#snippet switcher()}
    <div
      class="inline-flex rounded-lg bg-muted p-1 text-sm"
      role="radiogroup"
      aria-label={m.simple_mode_label()}
    >
      {#each [{ value: 'simple', label: m.simple_mode_simple() }, { value: 'detailed', label: m.simple_mode_detailed() }] as const as option (option.value)}
        <label class="cursor-pointer">
          <input
            type="radio"
            name="entryFormMode"
            value={option.value}
            checked={mode === option.value}
            onclick={(e) => {
              // 確かめる前に選択の印が動かないようにする
              e.preventDefault();
              switchMode(option.value, true);
            }}
            class="peer sr-only"
          />
          <span
            class="block rounded-md px-3 py-1 text-muted-foreground peer-checked:bg-background peer-checked:font-semibold peer-checked:text-foreground peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
          >
            {option.label}
          </span>
        </label>
      {/each}
    </div>
  {/snippet}

  <div bind:this={formSection} class="scroll-mt-20 space-y-2">
    {#if modeError}
      <p class="text-sm text-destructive" role="alert">{modeError}</p>
    {/if}
    {#key formKey}
      {#if !opened}
        {#if ledger.entryStatus === 'failed'}
          <div
            class="space-y-3 rounded-2xl border border-destructive/40 bg-destructive/10 p-6"
            role="alert"
          >
            <p class="text-sm text-destructive">{m.home_entry_failed()}</p>
            <button
              type="button"
              class="rounded bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90"
              onclick={() => location.reload()}
            >
              {m.error_reload()}
            </button>
          </div>
        {:else}
          <p class="rounded-2xl bg-card p-6 text-sm text-muted-foreground shadow-sm" role="status">
            {m.home_entry_loading()}
          </p>
        {/if}
      {:else if mode === 'simple'}
        <SimpleEntryForm
          bind:this={form}
          {switcher}
          ondetailed={() => switchMode('detailed', false)}
        />
      {:else if mode === 'detailed'}
        <JournalEntryForm bind:this={form} {switcher} />
      {/if}
    {/key}
  </div>

  <PendingItems ondecide={decide} />

  <section class="space-y-3">
    <header class="flex items-baseline justify-between">
      <h2 class="text-lg font-semibold">{m.home_recent_title()}</h2>
      {#if ledger.recentLedgerRows.length > 0}
        <span class="text-xs text-muted-foreground">
          {m.home_recent_count({ count: ledger.recentLedgerRows.length })}
        </span>
      {/if}
    </header>

    {#if ledger.recentLedgerRows.length > 0}
      <ScrollX class="bg-card text-card-foreground rounded-xl shadow-sm">
        <table class="w-full min-w-[560px] text-sm">
          <thead>
            <tr class="text-xs text-muted-foreground">
              <th class="text-left font-normal px-4 py-3">{m.home_recent_th_date()}</th>
              <th class="text-left font-normal px-4 py-3">{m.home_recent_th_description()}</th>
              <th class="text-left font-normal px-4 py-3">{m.home_recent_th_debit()}</th>
              <th class="text-left font-normal px-4 py-3">{m.home_recent_th_credit()}</th>
              <th class="text-right font-normal px-4 py-3">{m.home_recent_th_amount()}</th>
            </tr>
          </thead>
          <tbody>
            {#each ledger.recentLedgerRows as row (row.entry.id)}
              {const reversed = $derived(row.entry.status === 'reversed')}
              {const isCorrection = $derived(!!row.entry.originalEntryId)}
              <tr
                class={[
                  'border-t border-border/50 hover:bg-accent/30 transition-colors',
                  { 'opacity-60': reversed },
                ]}
              >
                <td class="px-4 py-3 text-muted-foreground tabular-nums whitespace-nowrap">
                  {row.entry.date}
                </td>
                <td class="px-4 py-3">
                  <span class={{ 'line-through': reversed }}>{row.entry.description}</span>
                  {#if isCorrection}<span class="ml-2 text-xs text-muted-foreground">↩</span>{/if}
                </td>
                <td class="px-4 py-3">
                  {#if row.debits[0]}
                    <span>{row.debits[0].name}</span>
                    {#if row.debits.length > 1}
                      <span class="text-xs text-muted-foreground ml-1">
                        +{row.debits.length - 1}
                      </span>
                    {/if}
                  {:else}
                    <span class="text-muted-foreground">—</span>
                  {/if}
                </td>
                <td class="px-4 py-3">
                  {#if row.credits[0]}
                    <span>{row.credits[0].name}</span>
                    {#if row.credits.length > 1}
                      <span class="text-xs text-muted-foreground ml-1">
                        +{row.credits.length - 1}
                      </span>
                    {/if}
                  {:else}
                    <span class="text-muted-foreground">—</span>
                  {/if}
                </td>
                <td class="px-4 py-3 text-right tabular-nums font-medium whitespace-nowrap">
                  {formatStoredAmount(row.totalAmount)}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </ScrollX>
    {:else}
      <div class="bg-card text-card-foreground rounded-xl p-12 text-center shadow-sm">
        <p class="text-sm text-muted-foreground">
          {m.home_recent_empty()}
        </p>
      </div>
    {/if}
  </section>
</div>

<AlertDialog.Root
  open={confirming !== null}
  {onOpenChangeComplete}
  onOpenChange={(open) => {
    if (!open) {
      confirming = null;
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{m.unsaved_confirm_title()}</AlertDialog.Title>
      <AlertDialog.Description>
        {confirming?.kind === 'load' ? m.simple_load_desc() : m.simple_switch_desc()}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.unsaved_confirm_stay()}</AlertDialog.Cancel>
      <AlertDialog.Action onclick={onConfirm}>
        {confirming?.kind === 'load' ? m.simple_load_discard() : m.simple_switch_discard()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
