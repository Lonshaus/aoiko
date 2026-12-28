<script lang="ts">
  import { clearUnsavedGuard, link, setUnsavedGuard } from '../router.svelte';
  import { stashSettingsTarget } from '../lib/settings-target';
  import {
    applyFrequentItem,
    defaultRatioFor,
    emptyLine,
    emptyUnofferedLines,
    itemFitsMode,
    type AppliedItem,
    type DraftLine,
  } from '../domain/frequent-items';
  import { withCurrentAccount } from '../domain/account-groups';
  import { db } from '../db';
  import { validateLines } from '../domain/journal';
  import { expandHomeOffice, type SplittableLine } from '../domain/home-office';
  import { AttachmentInvalidTypeError, buildAttachmentRecord } from '../domain/attachments';
  import { AmountTooLargeError, D, formatJPY, toAmountString, toIndexable } from '../lib/decimal';
  import { amountInputError, normalizeAmountInput, parseAmountInput } from '../lib/amount-input';
  import { todayISO } from '../lib/date';
  import { assignInputString } from '../lib/number-input';
  import { newId } from '../lib/id';
  import { formatBytesOverLimit, MAX_IMAGE_BYTES } from '../lib/file-limit';
  import { describeStorageError } from '../lib/storage-error';
  import { getSetting, setSetting } from '../lib/settings';
  import { filedYearGuard } from '../lib/filed-year-guard.svelte';
  import { allowFiledYearWriteInThisTransaction } from '../db/filed-year-guard';
  import { badDebtReserveEvaluations } from '../tax-schema/2026/bad-debt-reserve';
  import { ledger } from '../stores/ledger.svelte';
  import ConfirmDialog from '../components/ConfirmDialog.svelte';
  import { m } from '../paraglide/messages';
  import type { IncomeType, InputUsageCategory, JournalLine, TaxCategory } from '../db/types';
  import FilePicker from '../components/FilePicker.svelte';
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
  const USAGE_CATEGORY_OPTIONS: Array<{ value: '' | InputUsageCategory; label: () => string }> = [
    { value: '', label: () => m.journal_usage_category_taxable_only() },
    { value: 'common', label: () => m.journal_usage_category_common() },
    { value: 'nonTaxableOnly', label: () => m.journal_usage_category_non_taxable_only() },
  ];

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
    l.quantity === '';
  const linesPristine = (lines: DraftLine[]): boolean => {
    const first = lines[0];
    return lines.length === 1 && first !== undefined && lineIsEmpty(first);
  };

  let date = $state(today());
  let description = $state('');
  let department = $state('');
  // 証憑写真の添付。確認済みで送信待ちのファイル一覧。
  let attachments = $state<{ id: string; file: File; previewUrl: string }[]>([]);
  let attachmentError = $state('');
  let attachmentConfirmOpen = $state(false);
  let attachmentPreview = $state<string | null>(null);
  let pendingAttachmentFile: File | null = null;
  let pendingAttachmentInput: HTMLInputElement | null = null;
  let debits = $state<DraftLine[]>([emptyLine()]);
  let credits = $state<DraftLine[]>([emptyLine()]);
  // 借方の金額を自動で写した貸方の行。手で入力した行は上書きしない
  let autoCreditId: string | null = null;
  let error = $state('');
  let saving = $state(false);
  // 事業/不動産の切替（セッション内のみ記憶、仕訳には保存しない）。
  // realEstateIncomeEnabled が false の間はトグル自体を表示しない。
  let incomeType = $state<IncomeType>('business');

  const accountGroups = $derived(ledger.groupedAccounts(incomeType));
  const fittingItems = $derived(
    ledger.frequentItems.filter((i) => itemFitsMode(i, ledger.allAccounts, incomeType)),
  );
  let selectedItemId = $state('');
  let appliedItem: AppliedItem | null = null;
  // 続けて選んだときは最後の 1 件だけを反映する
  let applySequence = 0;

  function onIncomeTypeChange(next: IncomeType) {
    incomeType = next;
    debits = emptyUnofferedLines(debits, ledger.allAccounts, next);
    credits = emptyUnofferedLines(credits, ledger.allAccounts, next);
    if (!fittingItems.some((i) => i.id === selectedItemId)) {
      selectedItemId = '';
    }
  }

  async function onFrequentItemChange(id: string) {
    selectedItemId = id;
    const sequence = ++applySequence;
    // 欄を 1 回でまとめて書き換えるため、比率は先に読む
    const ratios = (await getSetting('homeOfficeAccountRatios')) ?? {};
    if (sequence !== applySequence) {
      return;
    }
    const item = ledger.frequentItems.find((i) => i.id === id) ?? null;
    const result = applyFrequentItem({ debits, credits, description }, item, appliedItem, {
      chart: ledger.allAccounts,
      ratios,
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
  // 入力途中でタブを閉じる・リロードした際にデータが無言で消えるのを防ぐ。
  // bind:value を多用しているため、入力ハンドラで flag を立てるより
  // reactive state 全体を初期状態と比較する $derived の方が非侵入的。
  const isDirty = $derived(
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
  async function onAccountChange(line: DraftLine, side: 'debit' | 'credit') {
    line.subAccountId = '';
    // 借方は科目別の家事按分既定比率を自動入力（行ごとに変更可）。登録が無い科目は未適用に戻す
    if (side === 'debit') {
      const ratios = (await getSetting('homeOfficeAccountRatios')) ?? {};
      line.homeOfficeRatio = defaultRatioFor(line.accountCode, side, ratios);
    }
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
    for (const a of attachments) {
      URL.revokeObjectURL(a.previewUrl);
    }
    attachments = [];
    attachmentError = '';
    debits = [emptyLine()];
    credits = [emptyLine()];
    autoCreditId = null;
    selectedItemId = '';
    appliedItem = null;
    applySequence++;
    error = '';
  }

  async function handleAttachmentFile(e: Event) {
    attachmentError = '';
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    if (!f) {
      return;
    }
    if (f.size > MAX_IMAGE_BYTES) {
      const sizes = formatBytesOverLimit(f.size, MAX_IMAGE_BYTES);
      attachmentError = m.common_file_too_large({
        ...sizes,
      });
      input.value = '';
      return;
    }
    if ((await getSetting('skipAttachmentConfirm')) !== true) {
      pendingAttachmentFile = f;
      pendingAttachmentInput = input;
      attachmentPreview = URL.createObjectURL(f);
      attachmentConfirmOpen = true;
      return;
    }
    stageAttachment(f);
    input.value = '';
  }

  function stageAttachment(f: File) {
    attachments = [...attachments, { id: newId(), file: f, previewUrl: URL.createObjectURL(f) }];
  }

  async function onAttachmentConfirm(dontAskAgain: boolean) {
    attachmentConfirmOpen = false;
    if (attachmentPreview) {
      URL.revokeObjectURL(attachmentPreview);
      attachmentPreview = null;
    }
    const f = pendingAttachmentFile;
    const input = pendingAttachmentInput;
    pendingAttachmentFile = null;
    pendingAttachmentInput = null;
    if (!f) {
      return;
    }
    if (dontAskAgain) {
      await setSetting('skipAttachmentConfirm', true);
    }
    stageAttachment(f);
    if (input) {
      input.value = '';
    }
  }

  function onAttachmentCancel() {
    attachmentConfirmOpen = false;
    if (attachmentPreview) {
      URL.revokeObjectURL(attachmentPreview);
      attachmentPreview = null;
    }
    pendingAttachmentFile = null;
    if (pendingAttachmentInput) {
      pendingAttachmentInput.value = '';
      pendingAttachmentInput = null;
    }
  }

  function removeAttachment(id: string) {
    const target = attachments.find((a) => a.id === id);
    if (target) {
      URL.revokeObjectURL(target.previewUrl);
    }
    attachments = attachments.filter((a) => a.id !== id);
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
      const entryId = newId();
      const now = Date.now();

      type LineLike = {
        accountCode: string;
        subAccountId: string;
        amount: string;
        taxRate: number;
        taxIncluded: boolean;
        homeOfficeRatio: string;
        taxCategory?: '' | JournalLine['taxCategory'];
        inputUsageCategory?: '' | JournalLine['inputUsageCategory'];
        itemId?: string;
        quantity?: string;
      };
      const buildLines = (drafts: LineLike[], side: 'debit' | 'credit'): JournalLine[] =>
        drafts.map((d) => ({
          id: newId(),
          entryId,
          side,
          accountCode: d.accountCode,
          ...(d.subAccountId ? { subAccountId: d.subAccountId } : {}),
          amount: d.amount,
          amountIndexed: toIndexable(d.amount),
          taxRate: d.taxRate,
          taxIncluded: d.taxIncluded,
          invoiceCompliant: false,
          ...(d.homeOfficeRatio ? { homeOfficeRatio: d.homeOfficeRatio } : {}),
          ...(d.taxCategory ? { taxCategory: d.taxCategory } : {}),
          ...(d.inputUsageCategory ? { inputUsageCategory: d.inputUsageCategory } : {}),
          ...(d.itemId && d.quantity ? { itemId: d.itemId, quantity: d.quantity } : {}),
        }));
      const canonical = (raw: string): string => toAmountString(parseAmountInput(raw) ?? D(0));
      const canonicalQuantity = (l: DraftLine): string =>
        l.itemId && normalizeAmountInput(l.quantity) !== '' ? canonical(l.quantity) : '';
      // 家事按分のある借方明細を「事業使用分」+「事業主貸」に分解
      const debitsForExpansion: SplittableLine[] = debits.map((d) => ({
        id: d.id,
        side: 'debit',
        accountCode: d.accountCode,
        subAccountId: d.subAccountId,
        amount: canonical(d.amount),
        taxRate: d.taxRate,
        taxIncluded: d.taxIncluded,
        homeOfficeRatio: d.homeOfficeRatio,
        taxCategory: d.taxCategory,
        inputUsageCategory: d.inputUsageCategory,
        itemId: d.itemId,
        quantity: canonicalQuantity(d),
      }));
      const expandedDebits = expandHomeOffice(debitsForExpansion);

      const canonicalCredits = credits.map((c) => ({
        ...c,
        amount: canonical(c.amount),
        quantity: canonicalQuantity(c),
      }));
      const lines = [
        ...buildLines(expandedDebits, 'debit'),
        ...buildLines(canonicalCredits, 'credit'),
      ];
      validateLines(lines);

      const attachmentRecords = await Promise.all(
        attachments.map((a) => buildAttachmentRecord(entryId, a.file, now)),
      );

      const consent = await filedYearGuard.confirm([Number(date.slice(0, 4))]);
      if (!consent) {
        return;
      }

      await db.transaction(
        'rw',
        [db.journalEntries, db.journalLines, db.attachments, db.reportSnapshots],
        async () => {
          // 申告済み年度の確認を通った書き込みであることを、書き込みの門へ伝える。
          allowFiledYearWriteInThisTransaction(consent);
          await db.journalEntries.add({
            id: entryId,
            date,
            year: Number(date.slice(0, 4)),
            description,
            ...(department ? { department } : {}),
            status: 'confirmed',
            source: 'manual',
            createdAt: now,
            confirmedAt: now,
          });
          await db.journalLines.bulkAdd(lines);
          if (attachmentRecords.length > 0) {
            await db.attachments.bulkAdd(attachmentRecords);
          }
        },
      );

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

<form onsubmit={handleSubmit} class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
  <h2 class="text-lg font-semibold">{m.journal_form_title()}</h2>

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
    <label class="block sm:col-span-3">
      <span class="text-xs text-muted-foreground">{m.journal_form_label_attachment()}</span>
      <span class="mt-1 block">
        <FilePicker accept="image/*" onchange={handleAttachmentFile} />
      </span>
      {#if attachmentError}
        <p class="mt-1 text-xs text-destructive">{attachmentError}</p>
      {/if}
      {#if attachments.length > 0}
        <ul class="mt-2 flex flex-wrap gap-2">
          {#each attachments as a (a.id)}
            <li class="relative">
              <img
                src={a.previewUrl}
                alt={a.file.name}
                class="h-16 w-16 object-cover rounded border"
              />
              <button
                type="button"
                onclick={() => removeAttachment(a.id)}
                class="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-destructive text-destructive-foreground text-xs leading-none"
                aria-label={m.journal_form_attachment_remove()}
              >
                ×
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </label>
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
        <div class="col-span-3 space-y-2 sm:col-span-1">
          <select
            name="debit-account-{i}"
            aria-label="{m.journal_side_debit()} {m.journal_form_account_select()}"
            bind:value={line.accountCode}
            onchange={() => onAccountChange(line, 'debit')}
            required
            class="h-10 w-full px-3 bg-background border rounded text-foreground"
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
              min="0"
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
        <div class="col-span-3 space-y-2 sm:col-span-1">
          <select
            name="credit-account-{i}"
            aria-label="{m.journal_side_credit()} {m.journal_form_account_select()}"
            bind:value={line.accountCode}
            onchange={() => onAccountChange(line, 'credit')}
            required
            class="h-10 w-full px-3 bg-background border rounded text-foreground"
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
              min="0"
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

{#snippet attachmentPreviewImage()}
  {#if attachmentPreview}
    <div class="border rounded-lg overflow-hidden bg-background flex items-center justify-center">
      <img src={attachmentPreview} alt={m.receipt_preview_alt()} class="max-h-64 object-contain" />
    </div>
  {/if}
{/snippet}
<ConfirmDialog
  open={attachmentConfirmOpen}
  title={m.attachment_confirm_title()}
  description={m.attachment_confirm_desc()}
  proceedLabel={m.attachment_confirm_proceed()}
  dontAskLabel={m.attachment_confirm_dont_ask()}
  preview={attachmentPreviewImage}
  onconfirm={onAttachmentConfirm}
  oncancel={onAttachmentCancel}
/>
