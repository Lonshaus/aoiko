<script lang="ts">
  import type { Snippet } from 'svelte';
  import { clearUnsavedGuard, link, setUnsavedGuard } from '../router.svelte';
  import { stashSettingsTarget } from '../lib/settings-target';
  import {
    applyFrequentItem,
    emptyLine,
    emptyUnofferedLines,
    itemFitsMode,
    type AppliedItem,
    type DraftLine,
  } from '../domain/frequent-items';
  import { withCurrentAccount } from '../domain/account-groups';
  import { db } from '../db';
  import { buildManualEntry, saveManualEntry } from '../domain/manual-entry';
  import {
    inclusiveTotal,
    INVOICE_FREE_REASONS,
    lineInvoice,
    type InvoiceAnswer,
    type InvoiceFreeReason,
    type InvoiceQuestionContext,
    type LineInvoice,
  } from '../domain/invoice-answer';
  import { AttachmentInvalidTypeError, buildAttachmentRecord } from '../domain/attachments';
  import { AmountTooLargeError, D, formatJPY } from '../lib/decimal';
  import { amountInputError, normalizeAmountInput, parseAmountInput } from '../lib/amount-input';
  import { todayISO } from '../lib/date';
  import { assignInputString } from '../lib/number-input';
  import { describeStorageError } from '../lib/storage-error';
  import { filedYearGuard } from '../lib/filed-year-guard.svelte';
  import { badDebtReserveEvaluations } from '../tax-schema/2026/bad-debt-reserve';
  import { ledger } from '../stores/ledger.svelte';
  import AttachmentStaging from '../components/AttachmentStaging.svelte';
  import {
    describeHanded,
    differsFromHanded,
    pickAccount,
    stateFromDraft,
    summarize,
  } from '../domain/hand-over';
  import { ratioStepBase } from '../domain/home-office';
  import type { SimpleState } from '../domain/simple-entry';
  import { invoiceChoiceLabel, lineText, summaryText } from '../components/simple-entry/labels';
  import {
    entryDraft,
    releasePhotos,
    type EntryDraft,
    type StagedPhoto,
  } from '../stores/entry-draft.svelte';
  import AccountFinder from '../components/AccountFinder.svelte';
  import AccountFinderButton from '../components/AccountFinderButton.svelte';
  import type { FinderTarget } from '../components/account-finder';
  import { m } from '../paraglide/messages';
  import type { IncomeType, InputUsageCategory, TaxCategory } from '../db/types';
  // 簡易在庫管理の対象科目（仕入・売上高）。不動産用の複製科目は対象外
  // （不動産所得に在庫の概念は無い）。
  const INVENTORY_TRACKED_ACCOUNTS = new Set(['5020', '4110']);

  const TAX_OPTIONS: Array<{ value: number; label: () => string }> = [
    { value: 0, label: () => m.journal_tax_exempt() },
    { value: 0.08, label: () => m.journal_tax_reduced() },
    { value: 0.1, label: () => m.journal_tax_standard() },
  ];
  // taxRate=0 のときだけ意味を持つ、科目の taxCategory 既定値の上書き（海外取引・非課税売上）
  const SPECIAL_TAX_CATEGORY_OPTIONS: Array<{ value: '' | TaxCategory; label: () => string }> = [
    { value: '', label: () => m.journal_tax_category_default() },
    { value: 'exportExempt', label: () => m.journal_tax_category_export_exempt() },
    { value: 'exempt', label: () => m.journal_tax_category_exempt() },
    { value: 'importTax10', label: () => m.journal_tax_category_import10() },
    { value: 'importTax8', label: () => m.journal_tax_category_import8() },
    { value: 'reverseCharge', label: () => m.journal_tax_category_reverse_charge() },
  ];
  // taxRate>0 のときだけ意味を持つ、貸倒れ・貸倒回収の税区分（元の売上・仕入の税率をそのまま使う）
  const BAD_DEBT_TAX_CATEGORY_OPTIONS: Array<{ value: '' | TaxCategory; label: () => string }> = [
    { value: '', label: () => m.journal_tax_category_default() },
    { value: 'badDebt', label: () => m.journal_tax_category_bad_debt() },
    { value: 'badDebtRecovery', label: () => m.journal_tax_category_bad_debt_recovery() },
  ];
  const INVOICE_REASON_LABELS: Record<InvoiceFreeReason, () => string> = {
    transport: () => m.journal_invoice_transport(),
    vending: () => m.journal_invoice_vending(),
    post: () => m.journal_invoice_post(),
  };
  const isReason = (choice: string): choice is InvoiceFreeReason => choice in INVOICE_FREE_REASONS;
  const USAGE_CATEGORY_OPTIONS: Array<{ value: '' | InputUsageCategory; label: () => string }> = [
    { value: '', label: () => m.journal_usage_category_taxable_only() },
    { value: 'common', label: () => m.journal_usage_category_common() },
    { value: 'nonTaxableOnly', label: () => m.journal_usage_category_non_taxable_only() },
  ];

  interface Props {
    // 入力方法の切り替え。見出しの横に出す
    switcher?: Snippet;
  }

  let { switcher }: Props = $props();

  const today = () => todayISO();
  // emptyLine() と同じ内容か（id は無視）。未保存判定に使う
  const lineIsEmpty = (l: DraftLine): boolean =>
    l.accountCode === '' &&
    l.subAccountId === '' &&
    l.amount === '' &&
    l.taxRate === 0 &&
    l.taxIncluded === true &&
    l.homeOfficeRatio === '' &&
    l.taxCategory === '' &&
    l.inputUsageCategory === '' &&
    l.itemId === '' &&
    l.quantity === '' &&
    l.invoice === '';
  const linesPristine = (lines: DraftLine[]): boolean => {
    const first = lines[0];
    return lines.length === 1 && first !== undefined && lineIsEmpty(first);
  };
  // 簡易入力から引き継いだ内容は、開いたときに 1 回だけ受け取る
  const initial = takeHandover();
  // 引き継いだ内容を持つ間は true。記帳かクリアで、開いた直後の画面に戻す
  let holdsHandover = initial !== null;
  // 引き継いだ内容の日付は、空でも今日で埋めない
  let date = $state(initial ? initial.date : today());
  let description = $state(initial?.description ?? '');
  let department = $state(initial?.department ?? '');
  // 証憑写真の添付。確認済みで送信待ちのファイル一覧。
  let attachments = $state<StagedPhoto[]>(initial?.attachments ?? []);
  let pending = $state.raw(initial?.pending);
  // 簡易入力から渡った内容。戻るときと、直した行を比べるときに使う
  let origin = $state.raw(initial?.origin);
  // 仕上がっていない内容は、記帳するか、クリアするか、戻るまで出したままにする
  let summary = $state.raw(
    initial?.origin ? summarize(initial.origin.state, ledger.entryContext()) : null,
  );
  let assetRegistration = $state(initial?.assetRegistration);
  let debits = $state<DraftLine[]>(initial?.debits ?? [emptyLine()]);
  let credits = $state<DraftLine[]>(initial?.credits ?? [emptyLine()]);
  // 借方の金額を自動で写した貸方の行。手で入力した行は上書きしない
  let autoCreditId: string | null = mirroredCredit(initial);
  let error = $state('');
  let saving = $state(false);
  // 事業/不動産の切替（セッション内のみ記憶、仕訳には保存しない）。
  // realEstateIncomeEnabled が false の間はトグル自体を表示しない。
  let incomeType = $state<IncomeType>(
    ledger.realEstateIncomeEnabled ? (initial?.incomeType ?? 'business') : 'business',
  );

  function takeHandover(): EntryDraft | null {
    const handover = entryDraft.take();
    return handover !== null && 'draft' in handover ? handover.draft : null;
  }
  function mirroredCredit(draft: EntryDraft | null): string | null {
    const [debit, ...moreDebits] = draft?.debits ?? [];
    const [credit, ...moreCredits] = draft?.credits ?? [];
    if (!debit || !credit || moreDebits.length > 0 || moreCredits.length > 0) {
      return null;
    }
    return credit.amount === debit.amount ? credit.id : null;
  }
  // 入力方法を切り替えるときに呼ぶ。simple は簡易入力で表せる場合の状態
  export function handover():
    { type: 'empty' } | { type: 'carry'; draft: EntryDraft } | { type: 'discard' } {
    // 日付だけを変えた入力も引き継ぐ
    if (!isDirty && date === today()) {
      return { type: 'empty' };
    }
    const draft: EntryDraft = {
      date,
      description,
      department,
      debits: $state.snapshot(debits),
      credits: $state.snapshot(credits),
      attachments: [...attachments],
      assetRegistration,
      pending,
      invoiceTotal: carried && lineKey(debits) === carried.key ? carried.total : undefined,
      origin,
    };
    const state: SimpleState | null = stateFromDraft(draft, ledger.entryContext());
    return state === null ? { type: 'discard' } : { type: 'carry', draft };
  }

  const accountGroups = $derived(ledger.groupedAccounts(incomeType));
  let finding = $state.raw<FinderTarget | null>(null);
  const fittingItems = $derived(
    ledger.frequentItems.filter((i) => itemFitsMode(i, ledger.allAccounts, incomeType)),
  );
  let selectedItemId = $state('');
  let appliedItem: AppliedItem | null = null;

  function onIncomeTypeChange(next: IncomeType) {
    incomeType = next;
    debits = emptyUnofferedLines(debits, ledger.allAccounts, next);
    credits = emptyUnofferedLines(credits, ledger.allAccounts, next);
    if (!fittingItems.some((i) => i.id === selectedItemId)) {
      selectedItemId = '';
    }
  }

  function onFrequentItemChange(id: string) {
    selectedItemId = id;
    const item = ledger.frequentItems.find((i) => i.id === id) ?? null;
    const result = applyFrequentItem({ debits, credits, description }, item, appliedItem, {
      chart: ledger.allAccounts,
      ratios: ledger.homeOfficeRatios,
    });
    debits = result.debits;
    credits = result.credits;
    description = result.description;
    appliedItem = result.applied;
    if (result.mirrorCreditId !== undefined) {
      autoCreditId = result.mirrorCreditId;
    }
  }

  function sumAmount(lines: DraftLine[]): string {
    return lines.reduce((s, l) => s.plus(parseAmountInput(l.amount) ?? 0), D(0)).toString();
  }
  function quantityError(l: DraftLine): string {
    if (!l.itemId || normalizeAmountInput(l.quantity) === '') {
      return '';
    }
    return parseAmountInput(l.quantity) === undefined ? m.common_amount_invalid() : '';
  }
  const hasInputError = $derived(
    [...debits, ...credits].some(
      (l) => amountInputError(l.amount) !== '' || quantityError(l) !== '',
    ),
  );

  const debitTotal = $derived(sumAmount(debits));
  const creditTotal = $derived(sumAmount(credits));
  const diff = $derived(D(debitTotal).minus(creditTotal).toString());
  const balanced = $derived(D(diff).isZero() && !D(debitTotal).isZero());
  const badDebtEvaluations = $derived(
    badDebtReserveEvaluations([...debits, ...credits].map((l) => l.accountCode)),
  );
  const lineKey = (lines: readonly DraftLine[]) => lines.map((l) => l.amount).join();
  // 簡易入力が手数料や購入額を基準に尋ねた答えは、借方の金額を変えない間は同じ基準で読む
  let carried = $state.raw(
    initial?.invoiceTotal
      ? { total: initial.invoiceTotal, key: lineKey(initial.debits) }
      : undefined,
  );
  const invoiceTotal = $derived(
    carried && lineKey(debits) === carried.key ? carried.total : inclusiveTotal(debits),
  );
  const invoiceContext = $derived<InvoiceQuestionContext>({
    ...ledger.invoiceSettings,
    chart: ledger.allAccounts,
    date,
    total: invoiceTotal,
  });
  // 画面の表示と保存で同じ判定を使う。尋ねない行の答えは書き込まない
  function savedInvoice(line: DraftLine, side: 'debit' | 'credit'): InvoiceAnswer {
    return lineInvoice(line, side, invoiceContext)?.answer ?? '';
  }
  const textContext = $derived(ledger.entryContext());
  const shownSummary = $derived(summary ? summaryText(summary, textContext) : null);
  // 仕上がった内容を引き継いだときの行。今の行と違う間は、元の内容を行の下に出す
  const handedLines = $derived(
    origin?.complete
      ? new Map([...origin.content.debits, ...origin.content.credits].map((l) => [l.id, l]))
      : null,
  );
  function originalOf(line: DraftLine, side: 'debit' | 'credit'): DraftLine | null {
    const handed = handedLines?.get(line.id);
    return handed && differsFromHanded(handed, line, side, invoiceContext) ? handed : null;
  }
  // 入力途中でタブを閉じる・リロードした際にデータが無言で消えるのを防ぐ。
  // bind:value を多用しているため、入力ハンドラで flag を立てるより
  // reactive state 全体を初期状態と比較する $derived の方が非侵入的。
  const isDirty = $derived(
    origin !== undefined ||
      pending !== undefined ||
      description !== '' ||
      department !== '' ||
      attachments.length > 0 ||
      !linesPristine(debits) ||
      !linesPristine(credits),
  );
  // タブを閉じる操作も App 内の画面遷移も router 側の 1 つの判定でカバーされる。
  const unsavedToken = {};
  $effect(() => {
    setUnsavedGuard(unsavedToken, isDirty);
    return () => clearUnsavedGuard(unsavedToken);
  });

  function addDebit() {
    debits = [...debits, emptyLine()];
  }
  function addCredit() {
    credits = [...credits, emptyLine()];
  }
  function removeLine(side: 'debit' | 'credit', id: string) {
    if (side === 'debit') {
      if (debits.length <= 1) {
        return;
      }
      debits = debits.filter((l) => l.id !== id);
    } else {
      if (credits.length <= 1) {
        return;
      }
      credits = credits.filter((l) => l.id !== id);
    }
  }
  function changeAccount(line: DraftLine, side: 'debit' | 'credit', accountCode: string) {
    Object.assign(line, pickAccount(line, side, accountCode, ledger.homeOfficeRatios));
  }
  function findAccount(opener: HTMLElement, line: DraftLine, side: 'debit' | 'credit') {
    finding = {
      opener,
      field: side === 'debit' ? m.journal_side_debit() : m.journal_side_credit(),
      accounts: () => ledger.selectableFor(incomeType),
      // 同じ科目を選び直したときは、select と同じく何も変えない
      onpick: (code) => {
        if (line.accountCode !== code) {
          changeAccount(line, side, code);
        }
      },
    };
  }
  // 借方・貸方が 1 行ずつで、貸方が空か自動で写した金額のままなら、借方の金額を貸方へ写す
  function onDebitAmountInput(line: DraftLine, value: string) {
    line.amount = value;
    const credit = credits[0];
    if (debits.length !== 1 || credits.length !== 1 || !credit) {
      return;
    }
    if (!credit.amount || credit.id === autoCreditId) {
      credit.amount = value;
      autoCreditId = credit.id;
    }
  }

  function reset() {
    description = '';
    department = '';
    releasePhotos(attachments);
    attachments = [];
    pending = undefined;
    origin = undefined;
    summary = null;
    assetRegistration = undefined;
    carried = undefined;
    // 打っただけの画面では、日付と所得区分を次の入力にそのまま使う
    if (holdsHandover) {
      holdsHandover = false;
      date = today();
      incomeType = 'business';
    }
    debits = [emptyLine()];
    credits = [emptyLine()];
    autoCreditId = null;
    selectedItemId = '';
    appliedItem = null;
    error = '';
  }

  async function handleSubmit(e: Event) {
    e.preventDefault();
    error = '';
    if (
      hasInputError ||
      [...debits, ...credits].some((l) => parseAmountInput(l.amount) === undefined)
    ) {
      error = m.common_amount_invalid();
      return;
    }
    saving = true;
    try {
      const now = Date.now();
      const { entry, lines } = buildManualEntry({
        date,
        description,
        department,
        debits: debits.map((d): DraftLine => ({ ...d, invoice: savedInvoice(d, 'debit') })),
        credits: credits.map((c): DraftLine => ({ ...c, invoice: savedInvoice(c, 'credit') })),
        now,
        invoiceTotal,
      });

      const attachmentRecords = await Promise.all(
        attachments.map((a) => buildAttachmentRecord(entry.id, a.file, now)),
      );

      const consent = await filedYearGuard.confirm([entry.year]);
      if (!consent) {
        return;
      }

      await saveManualEntry({
        entry,
        lines,
        attachments: attachmentRecords,
        allowedFiledYears: consent,
        pending,
        assetRegistration,
      });

      reset();
      date = today();
    } catch (e) {
      error =
        e instanceof AttachmentInvalidTypeError
          ? m.common_file_not_image()
          : e instanceof AmountTooLargeError
            ? e.message
            : describeStorageError(e);
    } finally {
      saving = false;
    }
  }
</script>

{#snippet invoiceAnswer(name: string, line: DraftLine, offered: LineInvoice)}
  <label class="flex items-center gap-1 min-w-0 max-w-full">
    <span class="whitespace-nowrap">{m.journal_form_invoice()}</span>
    <select
      {name}
      value={offered.answer || 'no'}
      onchange={(e) => (line.invoice = e.currentTarget.value as InvoiceAnswer)}
      class="min-w-0 max-w-full px-2 py-0.5 bg-background border rounded text-foreground"
    >
      <option value="no">{m.journal_invoice_no()}</option>
      <option value="yes">{m.journal_invoice_yes()}</option>
      {#if offered.choices.includes('smallAmount')}
        <option value="smallAmount">{invoiceChoiceLabel('smallAmount')}</option>
      {/if}
      <optgroup label={m.journal_invoice_not_required()}>
        {#each offered.choices.filter(isReason) as reason (reason)}
          <option value={reason}>{INVOICE_REASON_LABELS[reason]()}</option>
        {/each}
      </optgroup>
    </select>
  </label>
{/snippet}

{#snippet handedContent(line: DraftLine, side: 'debit' | 'credit')}
  {const handed = $derived(originalOf(line, side))}
  {#if handed}
    <div class="ml-1 space-y-1 text-xs [overflow-wrap:anywhere]" role="status">
      <p class="text-warning">
        {m.simple_original_line({
          line: lineText(describeHanded(origin!.content, handed, side, textContext), textContext),
        })}
      </p>
      <button
        type="button"
        onclick={() => Object.assign(line, handed)}
        class="rounded border bg-background px-3 py-1.5 hover:bg-accent"
      >
        {m.simple_original_restore()}
      </button>
    </div>
  {/if}
{/snippet}

<form onsubmit={handleSubmit} class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h2 tabindex="-1" class="text-lg font-semibold focus:outline-none">{m.journal_form_title()}</h2>
    {@render switcher?.()}
  </div>

  {#if shownSummary}
    <div
      class="space-y-1 rounded-lg border border-amber-500 px-3 py-2 text-sm [overflow-wrap:anywhere]"
      role="status"
      data-testid="simple-summary"
    >
      {#if shownSummary.heading}
        <p class="text-warning">{shownSummary.heading}</p>
      {/if}
      {#if shownSummary.open}
        <p class="text-warning">{shownSummary.open}</p>
      {/if}
      {#if shownSummary.lines.length > 0}
        <p class="text-xs text-muted-foreground">{m.simple_summary_lines()}</p>
        <ul class="space-y-0.5">
          {#each shownSummary.lines as line, i (i)}
            <li>{line}</li>
          {/each}
        </ul>
      {/if}
      {#each shownSummary.notes as note (note)}
        <p class="text-warning">{note}</p>
      {/each}
      {#if shownSummary.entered}
        <p>{shownSummary.entered}</p>
      {/if}
    </div>
  {/if}

  {#if ledger.realEstateIncomeEnabled}
    <div
      class="flex gap-2 text-sm"
      role="radiogroup"
      aria-label={m.journal_form_income_type_label()}
    >
      <button
        type="button"
        role="radio"
        aria-checked={incomeType === 'business'}
        onclick={() => onIncomeTypeChange('business')}
        class={[
          'px-3 py-1 rounded border',
          {
            'bg-primary': incomeType === 'business',
            'text-primary-foreground': incomeType === 'business',
          },
        ]}
      >
        {m.journal_form_income_type_business()}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={incomeType === 'realEstate'}
        onclick={() => onIncomeTypeChange('realEstate')}
        class={[
          'px-3 py-1 rounded border',
          {
            'bg-primary': incomeType === 'realEstate',
            'text-primary-foreground': incomeType === 'realEstate',
          },
        ]}
      >
        {m.journal_form_income_type_real_estate()}
      </button>
    </div>
  {/if}

  {#if fittingItems.length > 0}
    <label class="block">
      <span class="text-xs text-muted-foreground">{m.journal_form_frequent_item()}</span>
      <select
        name="frequentItem"
        value={selectedItemId}
        onchange={(e) => onFrequentItemChange(e.currentTarget.value)}
        class="mt-1 h-10 w-full px-3 bg-background border rounded text-foreground"
      >
        <option value="">{m.journal_form_frequent_item_none()}</option>
        {#each fittingItems as item (item.id)}
          <option value={item.id}>{item.name}</option>
        {/each}
      </select>
    </label>
  {/if}

  <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
    <label class="block sm:col-span-1">
      <span class="text-xs text-muted-foreground">{m.journal_form_label_date()}</span>
      <input
        type="date"
        name="entryDate"
        autocomplete="off"
        bind:value={date}
        required
        class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground tabular-nums supports-[-webkit-touch-callout:none]:appearance-none [&::-webkit-date-and-time-value]:text-left"
      />
    </label>
    <label class="block sm:col-span-2">
      <span class="text-xs text-muted-foreground">{m.journal_form_label_description()}</span>
      <input
        type="text"
        name="entryDescription"
        autocomplete="off"
        bind:value={description}
        required
        placeholder={m.journal_form_placeholder_description()}
        class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
      />
    </label>
    <label class="block sm:col-span-3">
      <span class="text-xs text-muted-foreground">{m.journal_form_label_department()}</span>
      <input
        type="text"
        name="entryDepartment"
        autocomplete="off"
        list="department-options"
        bind:value={department}
        placeholder={m.journal_form_placeholder_department()}
        class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
      />
      <datalist id="department-options">
        {#each ledger.departments as d (d)}
          <option value={d}></option>
        {/each}
      </datalist>
    </label>
    <div class="sm:col-span-3">
      <AttachmentStaging bind:photos={attachments} pendingId={pending?.id} />
    </div>
  </div>

  <p class="text-xs text-muted-foreground">
    {m.journal_form_missing_account_hint()}
    <a
      href="/settings"
      {@attach link}
      onclick={() => stashSettingsTarget('accounts')}
      class="underline"
    >
      {m.journal_form_missing_account_link()}
    </a>
  </p>

  <div class="border-t pt-4 space-y-2">
    <div class="flex items-center justify-between">
      <h3 class="text-sm font-medium text-muted-foreground">{m.journal_side_debit()}</h3>
      <span class="text-xs text-muted-foreground tabular-nums">
        {m.journal_form_total({ amount: formatJPY(debitTotal) })}
      </span>
    </div>
    {#each debits as line, i (line.id)}
      {const subs = $derived(line.accountCode ? ledger.subAccountsFor(line.accountCode) : [])}
      <div
        class="grid grid-cols-[1fr_auto_auto] sm:grid-cols-[1fr_auto_auto_auto] gap-2 items-start"
      >
        <div class="col-span-3 min-w-0 space-y-2 sm:col-span-1">
          <div class="flex gap-2">
            <select
              name="debit-account-{i}"
              aria-label="{m.journal_side_debit()} {m.journal_form_account_select()}"
              value={line.accountCode}
              onchange={(e) => changeAccount(line, 'debit', e.currentTarget.value)}
              required
              class="h-10 w-full min-w-0 flex-1 px-3 bg-background border rounded text-foreground"
            >
              <option value="" disabled>{m.journal_form_account_select()}</option>
              {#each withCurrentAccount(accountGroups, line.accountCode, ledger.allAccounts) as group (group.category)}
                <optgroup label={group.label}>
                  {#each group.items as a (a.code)}
                    <option value={a.code}>{a.code} {a.name}</option>
                  {/each}
                </optgroup>
              {/each}
            </select>
            <AccountFinderButton
              field={m.journal_side_debit()}
              onopen={(opener) => findAccount(opener, line, 'debit')}
              class="h-10"
            />
          </div>
          {#if subs.length > 0}
            <select
              name="debit-subaccount-{i}"
              aria-label={m.journal_form_subaccount_select()}
              bind:value={line.subAccountId}
              class="h-10 w-full px-3 bg-background border rounded text-foreground text-sm"
            >
              <option value="">{m.journal_form_subaccount_select()}</option>
              {#each subs as s (s.id)}
                <option value={s.id}>{s.name}</option>
              {/each}
            </select>
          {/if}
        </div>
        <input
          type="number"
          name="debit-amount-{i}"
          autocomplete="off"
          aria-label="{m.journal_side_debit()} {m.journal_form_amount_placeholder()}"
          value={line.amount}
          oninput={(e) => onDebitAmountInput(line, (e.target as HTMLInputElement).value)}
          required
          min="0"
          step="1"
          placeholder={m.journal_form_amount_placeholder()}
          class="h-10 w-full px-3 bg-background border rounded text-right text-foreground tabular-nums sm:w-32"
        />
        <select
          name="debit-tax-rate-{i}"
          aria-label="{m.journal_side_debit()} {m.order_th_tax_rate()}"
          bind:value={line.taxRate}
          class="h-10 px-3 bg-background border rounded text-foreground text-sm"
        >
          {#each TAX_OPTIONS as opt (opt.value)}
            <option value={opt.value}>{opt.label()}</option>
          {/each}
        </select>
        <button
          type="button"
          onclick={() => removeLine('debit', line.id)}
          disabled={debits.length <= 1}
          aria-label={m.journal_form_remove_line_label()}
          class="h-10 px-2 text-muted-foreground hover:text-destructive disabled:opacity-30"
        >
          ×
        </button>
      </div>
      {#if amountInputError(line.amount)}
        <p class="text-xs text-destructive text-right">{amountInputError(line.amount)}</p>
      {/if}
      {@render handedContent(line, 'debit')}
      {#if line.accountCode}
        <div
          class="flex flex-wrap gap-x-3 gap-y-1 ml-1 mb-2 text-xs items-center text-muted-foreground"
        >
          <label class="flex items-center gap-1 cursor-pointer whitespace-nowrap">
            <input type="checkbox" bind:checked={line.taxIncluded} />
            {m.journal_form_tax_included()}
          </label>
          <label class="flex items-center gap-1 whitespace-nowrap">
            {m.journal_form_home_office()}
            <input
              type="number"
              name="debit-home-office-ratio-{i}"
              autocomplete="off"
              value={line.homeOfficeRatio}
              oninput={(e) => {
                line.homeOfficeRatio = (e.target as HTMLInputElement).value;
              }}
              min={ratioStepBase(line.homeOfficeRatio)}
              max="1"
              step="0.01"
              placeholder="1.0"
              class="w-16 px-2 py-0.5 bg-background border rounded text-foreground tabular-nums"
            />
          </label>
          {#if line.taxRate === 0}
            <select
              name="debit-tax-category-{i}"
              aria-label={m.import_th_tax()}
              bind:value={line.taxCategory}
              class="px-2 py-0.5 bg-background border rounded text-foreground"
            >
              {#each SPECIAL_TAX_CATEGORY_OPTIONS as opt (opt.value)}
                <option value={opt.value}>{opt.label()}</option>
              {/each}
            </select>
          {:else}
            <select
              name="debit-tax-category-{i}"
              aria-label={m.import_th_tax()}
              bind:value={line.taxCategory}
              class="px-2 py-0.5 bg-background border rounded text-foreground"
            >
              {#each BAD_DEBT_TAX_CATEGORY_OPTIONS as opt (opt.value)}
                <option value={opt.value}>{opt.label()}</option>
              {/each}
            </select>
          {/if}
          {const offered = $derived(lineInvoice(line, 'debit', invoiceContext))}
          {#if offered}
            {@render invoiceAnswer(`debit-invoice-${i}`, line, offered)}
          {/if}
          <select
            name="debit-usage-category-{i}"
            aria-label={m.journal_form_usage_category_label()}
            bind:value={line.inputUsageCategory}
            class="px-2 py-0.5 bg-background border rounded text-foreground"
          >
            {#each USAGE_CATEGORY_OPTIONS as opt (opt.value)}
              <option value={opt.value}>{opt.label()}</option>
            {/each}
          </select>
          {#if ledger.inventoryAutoValuationEnabled && INVENTORY_TRACKED_ACCOUNTS.has(line.accountCode)}
            <select
              name="debit-item-{i}"
              aria-label={m.journal_form_inventory_item_select()}
              bind:value={line.itemId}
              class="max-w-full px-2 py-0.5 bg-background border rounded text-foreground"
            >
              <option value="">{m.journal_form_inventory_item_select()}</option>
              {#each ledger.inventoryItems as it (it.id)}
                <option value={it.id}>{it.name}</option>
              {/each}
            </select>
            {#if line.itemId}
              <input
                type="number"
                name="debit-quantity-{i}"
                autocomplete="off"
                value={line.quantity}
                oninput={assignInputString((v) => (line.quantity = v))}
                min="0"
                step="1"
                placeholder={m.journal_form_inventory_quantity_placeholder()}
                class="w-20 px-2 py-0.5 bg-background border rounded text-right text-foreground tabular-nums"
              />
              {#if quantityError(line)}
                <span class="text-destructive">{quantityError(line)}</span>
              {/if}
            {/if}
          {/if}
        </div>
      {/if}
    {/each}
    <button
      type="button"
      onclick={addDebit}
      class="text-xs text-muted-foreground hover:text-foreground py-2 -my-2"
    >
      {m.journal_form_add_debit()}
    </button>
  </div>

  <div class="border-t pt-4 space-y-2">
    <div class="flex items-center justify-between">
      <h3 class="text-sm font-medium text-muted-foreground">{m.journal_side_credit()}</h3>
      <span class="text-xs text-muted-foreground tabular-nums">
        {m.journal_form_total({ amount: formatJPY(creditTotal) })}
      </span>
    </div>
    {#each credits as line, i (line.id)}
      {const subs = $derived(line.accountCode ? ledger.subAccountsFor(line.accountCode) : [])}
      <div
        class="grid grid-cols-[1fr_auto_auto] sm:grid-cols-[1fr_auto_auto_auto] gap-2 items-start"
      >
        <div class="col-span-3 min-w-0 space-y-2 sm:col-span-1">
          <div class="flex gap-2">
            <select
              name="credit-account-{i}"
              aria-label="{m.journal_side_credit()} {m.journal_form_account_select()}"
              value={line.accountCode}
              onchange={(e) => changeAccount(line, 'credit', e.currentTarget.value)}
              required
              class="h-10 w-full min-w-0 flex-1 px-3 bg-background border rounded text-foreground"
            >
              <option value="" disabled>{m.journal_form_account_select()}</option>
              {#each withCurrentAccount(accountGroups, line.accountCode, ledger.allAccounts) as group (group.category)}
                <optgroup label={group.label}>
                  {#each group.items as a (a.code)}
                    <option value={a.code}>{a.code} {a.name}</option>
                  {/each}
                </optgroup>
              {/each}
            </select>
            <AccountFinderButton
              field={m.journal_side_credit()}
              onopen={(opener) => findAccount(opener, line, 'credit')}
              class="h-10"
            />
          </div>
          {#if subs.length > 0}
            <select
              name="credit-subaccount-{i}"
              aria-label={m.journal_form_subaccount_select()}
              bind:value={line.subAccountId}
              class="h-10 w-full px-3 bg-background border rounded text-foreground text-sm"
            >
              <option value="">{m.journal_form_subaccount_select()}</option>
              {#each subs as s (s.id)}
                <option value={s.id}>{s.name}</option>
              {/each}
            </select>
          {/if}
        </div>
        <input
          type="number"
          name="credit-amount-{i}"
          autocomplete="off"
          aria-label="{m.journal_side_credit()} {m.journal_form_amount_placeholder()}"
          value={line.amount}
          oninput={(e) => {
            line.amount = (e.target as HTMLInputElement).value;
            autoCreditId = null;
          }}
          required
          min="0"
          step="1"
          placeholder={m.journal_form_amount_placeholder()}
          class="h-10 w-full px-3 bg-background border rounded text-right text-foreground tabular-nums sm:w-32"
        />
        <select
          name="credit-tax-rate-{i}"
          aria-label="{m.journal_side_credit()} {m.order_th_tax_rate()}"
          bind:value={line.taxRate}
          class="h-10 px-3 bg-background border rounded text-foreground text-sm"
        >
          {#each TAX_OPTIONS as opt (opt.value)}
            <option value={opt.value}>{opt.label()}</option>
          {/each}
        </select>
        <button
          type="button"
          onclick={() => removeLine('credit', line.id)}
          disabled={credits.length <= 1}
          aria-label={m.journal_form_remove_line_label()}
          class="h-10 px-2 text-muted-foreground hover:text-destructive disabled:opacity-30"
        >
          ×
        </button>
      </div>
      {#if amountInputError(line.amount)}
        <p class="text-xs text-destructive text-right">{amountInputError(line.amount)}</p>
      {/if}
      {@render handedContent(line, 'credit')}
      {#if line.accountCode}
        <div
          class="flex flex-wrap gap-x-3 gap-y-1 ml-1 mb-2 text-xs items-center text-muted-foreground"
        >
          <label class="flex items-center gap-1 cursor-pointer whitespace-nowrap">
            <input type="checkbox" bind:checked={line.taxIncluded} />
            {m.journal_form_tax_included()}
          </label>
          <label class="flex items-center gap-1 whitespace-nowrap">
            {m.journal_form_home_office()}
            <input
              type="number"
              name="credit-home-office-ratio-{i}"
              autocomplete="off"
              value={line.homeOfficeRatio}
              oninput={(e) => {
                line.homeOfficeRatio = (e.target as HTMLInputElement).value;
              }}
              min={ratioStepBase(line.homeOfficeRatio)}
              max="1"
              step="0.01"
              placeholder="1.0"
              class="w-16 px-2 py-0.5 bg-background border rounded text-foreground tabular-nums"
            />
          </label>
          {#if line.taxRate === 0}
            <select
              name="credit-tax-category-{i}"
              aria-label={m.import_th_tax()}
              bind:value={line.taxCategory}
              class="px-2 py-0.5 bg-background border rounded text-foreground"
            >
              {#each SPECIAL_TAX_CATEGORY_OPTIONS as opt (opt.value)}
                <option value={opt.value}>{opt.label()}</option>
              {/each}
            </select>
          {:else}
            <select
              name="credit-tax-category-{i}"
              aria-label={m.import_th_tax()}
              bind:value={line.taxCategory}
              class="px-2 py-0.5 bg-background border rounded text-foreground"
            >
              {#each BAD_DEBT_TAX_CATEGORY_OPTIONS as opt (opt.value)}
                <option value={opt.value}>{opt.label()}</option>
              {/each}
            </select>
          {/if}
          {const offered = $derived(lineInvoice(line, 'credit', invoiceContext))}
          {#if offered}
            {@render invoiceAnswer(`credit-invoice-${i}`, line, offered)}
          {/if}
          <select
            name="credit-usage-category-{i}"
            aria-label={m.journal_form_usage_category_label()}
            bind:value={line.inputUsageCategory}
            class="px-2 py-0.5 bg-background border rounded text-foreground"
          >
            {#each USAGE_CATEGORY_OPTIONS as opt (opt.value)}
              <option value={opt.value}>{opt.label()}</option>
            {/each}
          </select>
          {#if ledger.inventoryAutoValuationEnabled && INVENTORY_TRACKED_ACCOUNTS.has(line.accountCode)}
            <select
              name="credit-item-{i}"
              aria-label={m.journal_form_inventory_item_select()}
              bind:value={line.itemId}
              class="max-w-full px-2 py-0.5 bg-background border rounded text-foreground"
            >
              <option value="">{m.journal_form_inventory_item_select()}</option>
              {#each ledger.inventoryItems as it (it.id)}
                <option value={it.id}>{it.name}</option>
              {/each}
            </select>
            {#if line.itemId}
              <input
                type="number"
                name="credit-quantity-{i}"
                autocomplete="off"
                value={line.quantity}
                oninput={assignInputString((v) => (line.quantity = v))}
                min="0"
                step="1"
                placeholder={m.journal_form_inventory_quantity_placeholder()}
                class="w-20 px-2 py-0.5 bg-background border rounded text-right text-foreground tabular-nums"
              />
              {#if quantityError(line)}
                <span class="text-destructive">{quantityError(line)}</span>
              {/if}
            {/if}
          {/if}
        </div>
      {/if}
    {/each}
    <button
      type="button"
      onclick={addCredit}
      class="text-xs text-muted-foreground hover:text-foreground py-2 -my-2"
    >
      {m.journal_form_add_credit()}
    </button>
  </div>

  <div class="border-t pt-4 flex items-center justify-between text-sm">
    <div class="space-x-4 tabular-nums">
      <span class="text-muted-foreground">{m.journal_form_diff()}</span>
      <span class={['font-medium', { 'text-destructive': !balanced }]}>{formatJPY(diff)}</span>
      {#if balanced}
        <span class="text-xs text-muted-foreground">{m.journal_form_balanced()}</span>
      {/if}
    </div>
  </div>
  <!-- 科目を選んだ瞬間に差し込まれる注意なので、読み上げにも届くよう role="status" を付ける。 -->
  {#if badDebtEvaluations.has('lumpSum')}
    <div role="status" class="border border-amber-500 rounded-lg px-4 py-2 text-sm text-warning">
      {m.journal_form_bad_debt_lump_sum_notice()}
    </div>
  {/if}
  {#if badDebtEvaluations.has('individual')}
    <div role="status" class="border border-amber-500 rounded-lg px-4 py-2 text-sm text-warning">
      {m.journal_form_bad_debt_individual_notice()}
    </div>
  {/if}

  {#if error}
    <div class="text-sm text-destructive">{error}</div>
  {/if}

  <div class="flex gap-2 justify-end">
    <button
      type="button"
      onclick={reset}
      disabled={saving}
      class="px-4 py-2 border rounded hover:bg-accent disabled:opacity-50"
    >
      {m.journal_form_clear()}
    </button>
    <button
      type="submit"
      disabled={saving || !balanced || hasInputError}
      class="px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
    >
      {saving ? m.common_saving() : m.journal_form_submit()}
    </button>
  </div>
</form>

<AccountFinder target={finding} onclose={() => (finding = null)} />
