<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { db } from '../../db';
  import { buildAttachmentRecord, AttachmentInvalidTypeError } from '../../domain/attachments';
  import { findHistory, type EntryHistory } from '../../domain/entry-history';
  import { itemFromEntry, type ItemFromEntry } from '../../domain/frequent-items';
  import type { FrequentItem } from '../../db/types';
  import { receiveInvoicePayment, type OpenInvoice } from '../../domain/invoice-receipt';
  import { normalizeSearchText } from '../../domain/item-search';
  import { buildManualEntry, saveManualEntry } from '../../domain/manual-entry';
  import { savePendingItem, updatePendingItem, type PendingRef } from '../../domain/pending-items';
  import {
    applyItem,
    canSave,
    initialState,
    isPristine,
    keepOwnSubAccounts,
    pendingFromState,
    planEntry,
    stateFromPending,
    withSelection,
    wordById,
    type MissingField,
    type Movement,
    type Selection,
    type SimpleKind,
    type SimpleState,
  } from '../../domain/simple-entry';
  import { draftFromPlan, stateFromDraft } from '../../domain/hand-over';
  import { isValidIsoDate, todayISO } from '../../lib/date';
  import { AmountTooLargeError } from '../../lib/decimal';
  import { filedYearGuard } from '../../lib/filed-year-guard.svelte';
  import { describeStorageError } from '../../lib/storage-error';
  import { clearUnsavedGuard, setUnsavedGuard } from '../../router.svelte';
  import {
    entryDraft,
    releasePhotos,
    type EntryDraft,
    type StagedPhoto,
  } from '../../stores/entry-draft.svelte';
  import { ledger } from '../../stores/ledger.svelte';
  import { ensureAccountsForYears } from '../../db/year-accounts';
  import { m } from '../../paraglide/messages';
  import ChoiceGroup from '../ChoiceGroup.svelte';
  import SaveFrequentItemDialog from '../SaveFrequentItemDialog.svelte';
  import {
    matchedWord,
    suggestedDescription,
    type ExtraResult,
    type SearchPick,
  } from '../item-search';
  import AddItemDialog from './AddItemDialog.svelte';
  import BlockNotice from './BlockNotice.svelte';
  import ConfirmStep from './ConfirmStep.svelte';
  import DetailsStep from './DetailsStep.svelte';
  import { descriptionLocale, MOVEMENT_LABELS } from './labels';
  import { openAssetRegistration } from './open-asset';
  import PaymentStep from './PaymentStep.svelte';
  import WhatStep from './WhatStep.svelte';

  interface Props {
    // 入力方法の切り替え。見出しの横に出す
    switcher?: Snippet;
    // この取引だけを借方・貸方の入力で続ける
    ondetailed: () => void;
  }

  let { switcher, ondetailed }: Props = $props();

  const initial = takeHandover();
  let form = $state<SimpleState>(initial.form);
  let query = $state(initial.form.description);
  let photos = $state<StagedPhoto[]>(initial.photos);
  let pending = $state.raw(initial.pending);
  let unreadable = $state(initial.unreadable);
  let step = $state(1);
  let error = $state('');
  let saving = $state(false);
  let history = $state<EntryHistory | null>(null);
  let historySequence = 0;
  // 自動で入れた摘要。利用者が書き換えていなければ、選び直したときに入れ替える
  let autoDescription = '';
  let receipt = $state<OpenInvoice | null>(null);
  // 保存した直後の案内
  let saved = $state<{
    kind: 'entry' | 'later';
    item: ItemFromEntry | null;
    assetId?: string;
  } | null>(null);
  let itemDialog = $state<ItemFromEntry | null>(null);
  let addingItem = $state(false);
  // 項目を追加して入れた選択。選び直したら案内は出さない
  let addedSelection = $state.raw<Selection | null>(null);
  let root = $state<HTMLFormElement | null>(null);
  // 保留中の項目や引き継いだ内容の摘要は、打ち直さなくても履歴を調べる
  if (initial.form.description !== '') {
    void lookUpHistory(initial.form.description);
  }

  function takeHandover(): {
    form: SimpleState;
    photos: StagedPhoto[];
    pending: PendingRef | undefined;
    unreadable: boolean;
  } {
    const today = todayISO();
    const empty = {
      form: initialState(today),
      photos: [],
      pending: undefined,
      unreadable: false,
    };
    const handover = entryDraft.take();
    if (handover === null) {
      return empty;
    }
    const context = ledger.entryContext();
    if ('pendingItem' in handover) {
      const item = handover.pendingItem;
      const { state, unreadable } = stateFromPending(item, context);
      const { id, updatedAt } = item;
      return { ...empty, form: state, pending: { id, updatedAt }, unreadable };
    }
    const { draft } = handover;
    return {
      form: stateFromDraft(draft, context) ?? initialState(today),
      photos: draft.attachments,
      pending: draft.pending,
      unreadable: false,
    };
  }

  const plan = $derived(planEntry(form, ledger.entryContext()));
  const invoiceReceipt = $derived(form.kind === 'income' && form.incomeSource === 'invoice');
  const missing = $derived<(MissingField | 'date' | 'description')[]>([
    ...plan.missing,
    ...(isValidIsoDate(form.date) ? [] : (['date'] as const)),
    ...(form.description.trim() === '' ? (['description'] as const) : []),
  ]);
  const ready = $derived(canSave(plan, form.description) && isValidIsoDate(form.date));
  const accounts = $derived(ledger.accounts);
  const frequent = $derived(
    ledger.frequentItems.filter((item) => {
      const account = ledger.allAccounts.find((a) => a.code === item.accountCode);
      return (
        account !== undefined &&
        (account.incomeType !== 'realEstate' || ledger.realEstateIncomeEnabled)
      );
    }),
  );
  function fitsKind(code: string): boolean {
    const account = ledger.allAccounts.find((a) => a.code === code);
    if (!account) {
      return false;
    }
    const income = account.category === 'revenue' || account.category === 'equity';
    return (form.kind === 'income') === income;
  }
  const own = $derived(
    frequent
      .filter((item) => fitsKind(item.accountCode))
      .map((item): ExtraResult => ({
        key: item.id,
        source: 'frequent',
        label: item.name,
        code: item.accountCode,
      })),
  );
  const extras = $derived.by(() => {
    const normalized = normalizeSearchText(query);
    // 返金は語の表から科目を選ぶ。よく使う項目と履歴は支払と収入の取引向け
    const results: ExtraResult[] = [];
    if (normalized === '') {
      return results;
    }
    for (const item of frequent) {
      const name = normalizeSearchText(item.name);
      if (fitsKind(item.accountCode) && (name.includes(normalized) || normalized.includes(name))) {
        results.push({
          key: item.id,
          source: 'frequent',
          label: item.name,
          code: item.accountCode,
        });
      }
    }
    if (history && history.description === query.trim()) {
      results.push({
        key: 'history',
        source: 'history',
        label: history.description,
        code: history.accountCode,
      });
    }
    return results;
  });
  // 支払方法も口座の内訳も尋ねない取引は、3 番目の手順を飛ばす
  const hasStep3 = $derived(
    plan.show.payment ||
      [plan.debitSubFor, plan.creditSubFor].some((code) => ledger.subAccountsFor(code).length > 0),
  );
  const steps = $derived(hasStep3 ? [1, 2, 3, 4, 5] : [1, 2, 4, 5]);
  const STEP2: readonly MissingField[] = [
    'movement',
    'selection',
    'question',
    'incomeSource',
    'invoiceChoice',
    'bookedAsAsset',
  ];
  // 行き先の案内は、その原因になる答えがある手順に出す
  const blockStep = $derived.by(() => {
    if (plan.block === null) {
      return null;
    }
    if (plan.block.reason === 'sharedAsset') {
      return 4;
    }
    return plan.block.reason === 'privateOwnMoney' || plan.block.reason === 'ownAccountOwnMoney'
      ? 3
      : 2;
  });
  const nextDisabled = $derived(
    step === blockStep ||
      (step === 2 && plan.missing.some((f) => STEP2.includes(f))) ||
      (step === 3 && plan.missing.some((f) => f === 'payment' || f === 'subAccount')),
  );
  const canPostpone = $derived(
    plan.postpone &&
      !invoiceReceipt &&
      (query.trim() !== '' ||
        form.description.trim() !== '' ||
        form.amount !== '' ||
        photos.length > 0),
  );

  const paymentTitle = $derived.by(() => {
    if (form.kind === 'expense') {
      return m.simple_how_title_expense();
    }
    if (form.kind === 'income') {
      return m.simple_how_title_income();
    }
    if (form.movement === 'purchaseRefund') {
      return m.simple_how_title_refund();
    }
    if (form.movement === 'drawing') {
      return m.simple_how_title_drawing();
    }
    return form.movement === 'contribution'
      ? m.simple_how_title_contribution()
      : m.simple_how_title_movement();
  });
  const whatTitle = $derived(
    form.kind === 'expense'
      ? m.simple_what_title_expense()
      : form.kind === 'income'
        ? m.simple_what_title_income()
        : m.simple_what_title_movement(),
  );

  const isDirty = $derived(
    !isPristine(form, todayISO()) || query !== '' || photos.length > 0 || pending !== undefined,
  );
  const unsavedToken = {};
  $effect(() => {
    setUnsavedGuard(unsavedToken, isDirty);
    return () => clearUnsavedGuard(unsavedToken);
  });
  // 入力方法を切り替えるときに呼ぶ。請求書の入金は入金の記録と一緒にしか保存できないので持ち出さない
  export function handover():
    { type: 'empty' } | { type: 'carry'; draft: EntryDraft } | { type: 'discard' } {
    if (!isDirty) {
      return { type: 'empty' };
    }
    if (invoiceReceipt) {
      return { type: 'discard' };
    }
    const current: SimpleState = {
      ...$state.snapshot(form),
      description: form.description || query.trim(),
    };
    return {
      type: 'carry',
      draft: {
        ...draftFromPlan(current, plan, ledger.entryContext()),
        attachments: [...photos],
        pending,
      },
    };
  }

  function setDescription(value: string) {
    if (form.description === '' || form.description === autoDescription) {
      form.description = value;
      autoDescription = value;
    }
  }
  function clearAutoDescription() {
    if (form.description === autoDescription) {
      form.description = '';
    }
    autoDescription = '';
  }
  function chooseKind(kind: SimpleKind) {
    saved = null;
    clearAutoDescription();
    form = {
      ...withSelection(form, null),
      kind,
      movement: '',
      payment: '',
      debitSub: '',
      creditSub: '',
    };
    query = '';
    history = null;
  }
  function chooseMovement(movement: Movement) {
    clearAutoDescription();
    form = { ...withSelection(form, null), movement, payment: '', debitSub: '', creditSub: '' };
    query = '';
    if (movement !== 'purchaseRefund') {
      setDescription(MOVEMENT_LABELS[movement].label());
    }
  }
  function refundAware(name: string): string {
    return form.movement === 'purchaseRefund' ? m.simple_description_refund({ name }) : name;
  }
  function select(selection: Selection | null) {
    form = keepOwnSubAccounts(withSelection(form, selection), ledger.subAccounts);
  }
  function pick(result: SearchPick) {
    if (result.type === 'word') {
      const word = wordById(result.id);
      if (word) {
        const description = suggestedDescription(word, query, descriptionLocale());
        const name = matchedWord(word, query, descriptionLocale());
        select({ type: 'word', id: word.id, answers: [], name });
        setDescription(refundAware(description));
      }
      return;
    }
    if (result.type === 'account') {
      const name =
        result.code === '1610'
          ? m.simple_list_private()
          : (ledger.allAccounts.find((a) => a.code === result.code)?.name ?? result.code);
      select({ type: 'account', code: result.code });
      setDescription(refundAware(query.trim() || name));
      return;
    }
    if (result.key === 'history' && history) {
      select({
        type: 'account',
        code: history.accountCode,
        ...(history.taxRate !== undefined ? { rate: history.taxRate } : {}),
      });
      setDescription(refundAware(history.description));
      return;
    }
    const item = ledger.frequentItems.find((i) => i.id === result.key);
    if (!item) {
      return;
    }
    if (form.movement === 'purchaseRefund') {
      select({ type: 'account', code: item.accountCode });
      setDescription(refundAware(item.name));
    } else {
      useItem(item.id);
    }
  }
  // 選んだ内容と検索欄は入れ替わりで出るので、焦点も移す
  async function focusOn(selector: string) {
    await tick();
    root?.querySelector<HTMLElement>(selector)?.focus();
  }
  function pickResult(result: SearchPick) {
    pick(result);
    void focusOn('[data-selected]');
  }
  function reselect() {
    select(null);
    void focusOn('[name="simpleSearch"]');
  }
  // 保存した直後の行は一覧の購読にまだ無いことがあるので、返ってきた行を使う
  function addedItem(item: FrequentItem) {
    addingItem = false;
    saved = null;
    select({ type: 'account', code: item.accountCode });
    addedSelection = form.selection;
    query = item.name;
    setDescription(item.name);
    void focusOn('[data-selected]');
  }
  function closeAddItem() {
    addingItem = false;
    void focusOn('[data-add-item]');
  }
  function useItem(id: string) {
    const item = ledger.frequentItems.find((i) => i.id === id);
    if (!item) {
      return;
    }
    saved = null;
    form = keepOwnSubAccounts(applyItem(form, item, ledger.allAccounts), ledger.subAccounts);
    setDescription(item.name);
    query = item.name;
  }
  async function chooseFrequent(id: string) {
    useItem(id);
    await goTo(
      plan.missing.some((f) => STEP2.includes(f)) ? 2 : plan.missing.includes('payment') ? 3 : 4,
    );
  }
  async function lookUpHistory(value: string) {
    const sequence = ++historySequence;
    const found = await findHistory(value.trim(), {
      chart: ledger.allAccounts,
      ratios: ledger.homeOfficeRatios,
      accepts: (code) => fitsKind(code) && ledger.selectableAccounts.some((a) => a.code === code),
    });
    if (sequence === historySequence) {
      history = found;
    }
  }
  function chooseInvoice(open: OpenInvoice) {
    receipt = open;
    form.invoiceId = open.invoice.id;
    setDescription(open.arApEntry.description);
  }
  async function showInactive() {
    const targets = ledger.allAccounts.filter((a) => plan.inactive.includes(a.code));
    for (const account of targets) {
      await ensureAccountsForYears([account.year]);
      await db.accounts
        .where('[code+year]')
        .equals([account.code, account.year])
        .modify({ isActive: true });
    }
  }

  async function goTo(next: number) {
    step = next;
    await tick();
    root?.querySelector<HTMLElement>(`[data-step="${next}"] h3`)?.focus();
  }
  function move(offset: number) {
    const index = steps.indexOf(step);
    void goTo(steps[index + offset] ?? step);
  }

  function reset() {
    releasePhotos(photos);
    photos = [];
    pending = undefined;
    unreadable = false;
    form = initialState(todayISO(), form.kind);
    query = '';
    history = null;
    receipt = null;
    autoDescription = '';
    error = '';
    step = 1;
  }
  function errorText(e: unknown): string {
    if (e instanceof AttachmentInvalidTypeError) {
      return m.common_file_not_image();
    }
    return e instanceof AmountTooLargeError ? e.message : describeStorageError(e);
  }

  async function save(e: Event) {
    e.preventDefault();
    error = '';
    if (!ready || saving) {
      return;
    }
    saving = true;
    try {
      const { date, description } = form;
      const year = Number(date.slice(0, 4));
      const source = invoiceReceipt ? receipt : null;
      const consent = await filedYearGuard.confirm([year]);
      if (!consent) {
        return;
      }
      let entryId: string;
      if (source) {
        entryId = await receiveInvoicePayment({
          invoiceId: source.invoice.id,
          date,
          description,
          received: plan.amount,
          withheld: form.withheld,
          fee: form.fee,
          feeInvoice: plan.show.feeInvoice ? plan.invoiceChoice : '',
          into: {
            accountCode: form.payment as '1110' | '1130' | '1610',
            subAccountId: form.debitSub,
          },
          attachments: photos.map((p) => p.file),
          ...(pending !== undefined ? { pending } : {}),
          allowedFiledYears: consent,
        });
      } else {
        const now = Date.now();
        const built = buildManualEntry({
          date,
          description,
          department: '',
          debits: plan.debits,
          credits: plan.credits,
          now,
          ...(plan.invoiceTotal ? { invoiceTotal: plan.invoiceTotal } : {}),
        });
        const attachments = await Promise.all(
          photos.map((p) => buildAttachmentRecord(built.entry.id, p.file, now)),
        );
        await saveManualEntry({
          ...built,
          attachments,
          allowedFiledYears: consent,
          pending,
          assetRegistration: plan.assetRegistration ?? undefined,
        });
        entryId = built.entry.id;
      }
      reset();
      saved = { kind: 'entry', ...(await afterSave(entryId)) };
    } catch (err) {
      error = errorText(err);
    } finally {
      saving = false;
    }
  }
  async function afterSave(entryId: string) {
    const entry = await db.journalEntries.get(entryId);
    const lines = await db.journalLines.where('entryId').equals(entryId).toArray();
    const item = entry
      ? itemFromEntry(entry, lines, ledger.allAccounts, ledger.homeOfficeRatios)
      : null;
    const asset = (await db.pendingItems.toArray()).find(
      (row) => row.type === 'assetRegistration' && row.entryId === entryId,
    );
    return { item, ...(asset ? { assetId: asset.id } : {}) };
  }

  async function later() {
    error = '';
    if (saving) {
      return;
    }
    saving = true;
    try {
      const current = keepOwnSubAccounts(
        { ...$state.snapshot(form), description: form.description || query.trim() },
        ledger.subAccounts,
      );
      const input = pendingFromState(current, planEntry(current, ledger.entryContext()));
      const files = photos.map((p) => p.file);
      if (pending === undefined) {
        await savePendingItem(input, files);
      } else {
        await updatePendingItem(pending, input, files);
      }
      reset();
      saved = { kind: 'later', item: null };
    } catch (err) {
      error = errorText(err);
    } finally {
      saving = false;
    }
  }
  // 入力欄の Enter では記帳しない。確認の内容を見てから、追加のボタンで記帳する
  function holdEnter(node: HTMLFormElement) {
    const hold = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
        e.preventDefault();
      }
    };
    node.addEventListener('keydown', hold);
    return () => node.removeEventListener('keydown', hold);
  }
  function stepClass(n: number) {
    return ['space-y-3', { 'hidden sm:block': step !== n }];
  }
  const buttonClass = 'px-4 py-2 border rounded hover:bg-accent disabled:opacity-50';
  const primaryClass =
    'px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50';
</script>

{#snippet blockNotice(at: number)}
  {#if plan.block && blockStep === at}
    <BlockNotice
      block={plan.block}
      {ondetailed}
      onsearchagain={() => {
        query = '';
        reselect();
      }}
    />
  {/if}
{/snippet}

{#snippet heading(title: string)}
  <h3 tabindex="-1" class="text-base font-semibold focus:outline-none">{title}</h3>
{/snippet}

<form
  bind:this={root}
  onsubmit={save}
  {@attach holdEnter}
  novalidate
  data-testid="simple-entry-form"
  class="space-y-5 border rounded-lg p-4 sm:p-6 bg-card text-card-foreground"
>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h2 tabindex="-1" class="text-lg font-semibold focus:outline-none">{m.journal_form_title()}</h2>
    {@render switcher?.()}
  </div>

  {#if unreadable}
    <p class="rounded-lg border border-amber-500 px-3 py-2 text-sm text-warning" role="status">
      {m.simple_pending_unreadable()}
    </p>
  {/if}

  <div class="sm:hidden">
    <div class="flex gap-1" aria-hidden="true">
      {#each steps as n (n)}
        <span class={['h-1 flex-1 rounded', n <= step ? 'bg-primary' : 'bg-muted']}></span>
      {/each}
    </div>
    <p class="sr-only" role="status">
      {m.simple_step_progress({ current: steps.indexOf(step) + 1, total: steps.length })}
    </p>
  </div>

  {#if saved}
    <div class="space-y-2 rounded-lg border px-3 py-2 text-sm" role="status">
      <p>{saved.kind === 'entry' ? m.simple_saved() : m.simple_later_saved()}</p>
      {#if saved.item || saved.assetId}
        <div class="flex flex-wrap gap-2">
          {#if saved.item}
            <button type="button" class={buttonClass} onclick={() => (itemDialog = saved!.item)}>
              {m.frequent_items_save_title()}
            </button>
          {/if}
          {#if saved.assetId}
            <button
              type="button"
              class={buttonClass}
              onclick={() => openAssetRegistration(saved!.assetId!)}
            >
              {m.simple_register_asset()}
            </button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}

  <section data-step="1" class={stepClass(1)}>
    {@render heading(m.simple_kind_title())}
    <ChoiceGroup
      legend={m.simple_kind_title()}
      hideLegend
      name="simpleKind"
      class="grid-cols-1 sm:grid-cols-3"
      value={form.kind}
      options={[
        { value: 'expense', label: m.simple_kind_expense(), hint: m.simple_kind_expense_hint() },
        { value: 'income', label: m.simple_kind_income(), hint: m.simple_kind_income_hint() },
        { value: 'movement', label: m.simple_kind_movement(), hint: m.simple_kind_movement_hint() },
      ]}
      onchange={chooseKind}
    />
    {#if frequent.length > 0}
      <div role="group" aria-label={m.simple_frequent_title()} class="space-y-1">
        <p class="text-xs text-muted-foreground">{m.simple_frequent_title()}</p>
        <div class="flex max-h-64 flex-wrap gap-2 overflow-y-auto">
          {#each frequent as item (item.id)}
            <button
              type="button"
              onclick={() => chooseFrequent(item.id)}
              class="max-w-full rounded-full border px-3 py-1 text-sm [overflow-wrap:anywhere] hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              {item.name}
            </button>
          {/each}
        </div>
      </div>
    {/if}
  </section>

  <section data-step="2" class={stepClass(2)}>
    {@render heading(whatTitle)}
    {#if addedSelection !== null && form.selection === addedSelection}
      <p class="text-sm text-muted-foreground" role="status">{m.frequent_items_saved()}</p>
    {/if}
    <WhatStep
      bind:form
      bind:query
      {plan}
      {extras}
      {own}
      onadd={() => (addingItem = true)}
      {accounts}
      onpick={pickResult}
      onreselect={reselect}
      onquery={lookUpHistory}
      onmovement={chooseMovement}
      oninvoice={chooseInvoice}
      {ondetailed}
    />
    {@render blockNotice(2)}
  </section>

  {#if hasStep3}
    <section data-step="3" class={stepClass(3)}>
      {@render heading(paymentTitle)}
      <PaymentStep bind:form {plan} title={paymentTitle} />
      {@render blockNotice(3)}
    </section>
  {/if}

  <section data-step="4" class={stepClass(4)}>
    {@render heading(m.simple_when_title())}
    <DetailsStep bind:form bind:photos {plan} pendingId={pending?.id} />
    {@render blockNotice(4)}
  </section>

  <section data-step="5" class={stepClass(5)}>
    {@render heading(m.simple_confirm_title())}
    <ConfirmStep {form} {plan} {missing} />
  </section>

  {#if plan.inactive.length > 0}
    <div class="space-y-2 rounded-lg border border-amber-500 px-3 py-2 text-sm" role="status">
      {#each plan.inactive as code (code)}
        <p class="text-warning">
          {m.simple_inactive_notice({
            account: ledger.allAccounts.find((a) => a.code === code)?.name ?? code,
          })}
        </p>
      {/each}
      <button type="button" class={buttonClass} onclick={showInactive}>
        {m.simple_inactive_show()}
      </button>
    </div>
  {/if}

  {#if error}
    <div class="text-sm text-destructive" role="alert">{error}</div>
  {/if}

  <div class="flex flex-wrap items-center justify-end gap-2">
    <button type="button" class={['mr-auto', buttonClass]} disabled={saving} onclick={reset}>
      {m.journal_form_clear()}
    </button>
    {#if step > 1}
      <button type="button" class={['sm:hidden', buttonClass]} onclick={() => move(-1)}>
        {m.simple_back()}
      </button>
    {/if}
    {#if !invoiceReceipt}
      <button
        type="button"
        class={[buttonClass, { 'hidden sm:inline-block': step !== 5 }]}
        onclick={ondetailed}
      >
        {m.simple_mode_detailed()}
      </button>
    {/if}
    {#if plan.postpone && !invoiceReceipt}
      <button
        type="button"
        class={[buttonClass, { 'hidden sm:inline-block': step < 2 }]}
        disabled={saving || !canPostpone}
        onclick={later}
      >
        {m.simple_later()}
      </button>
    {/if}
    {#if step < 5}
      <button
        type="button"
        class={['sm:hidden', primaryClass]}
        disabled={nextDisabled}
        onclick={() => move(1)}
      >
        {m.simple_next()}
      </button>
    {/if}
    <button
      type="submit"
      class={[primaryClass, { 'hidden sm:inline-block': step !== 5 }]}
      disabled={saving || !ready}
    >
      {saving ? m.common_saving() : m.journal_form_submit()}
    </button>
  </div>
</form>

{#if addingItem}
  <AddItemDialog
    kind={form.kind === 'income' ? 'income' : 'expense'}
    name={query}
    {accounts}
    realEstate={ledger.realEstateIncomeEnabled}
    onclose={closeAddItem}
    onadded={addedItem}
  />
{/if}

{#if itemDialog}
  <SaveFrequentItemDialog
    source={itemDialog}
    onclose={() => (itemDialog = null)}
    onsaved={() => {
      itemDialog = null;
      if (saved) {
        saved = { ...saved, item: null };
      }
    }}
  />
{/if}
