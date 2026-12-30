<script lang="ts">
  import { liveQuery } from 'dexie';
  import { db } from '../db';
  import { assignInputNumber } from '../lib/number-input';
  import { D, type Decimal } from '../lib/decimal';
  import { formatStoredAmount, readStoredAmount } from '../lib/amount-input';
  import { reverseEntry } from '../domain/reverse';
  import { filedYearGuard } from '../lib/filed-year-guard.svelte';
  import { AttachmentInvalidTypeError, buildAttachmentRecord } from '../domain/attachments';
  import { formatBytesOverLimit, MAX_IMAGE_BYTES } from '../lib/file-limit';
  import { describeStorageError } from '../lib/storage-error';
  import { getSetting, setSetting } from '../lib/settings';
  import { buildLedgerRows, ledger, type LedgerRow } from '../stores/ledger.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import ConfirmDialog from '../components/ConfirmDialog.svelte';
  import { safeAttachmentMimeType } from '../domain/restore-schema';
  import { link } from '../router.svelte';
  import { stashSettingsTarget } from '../lib/settings-target';
  import { m } from '../paraglide/messages';
  import type { Attachment, JournalEntry, JournalLine, Vendor } from '../db/types';
  import FilePicker from '../components/FilePicker.svelte';
  import ScrollX from '../components/ScrollX.svelte';
  import SaveFrequentItemDialog from '../components/SaveFrequentItemDialog.svelte';
  import { itemFromEntry, type ItemFromEntry } from '../domain/frequent-items';

  const PAGE_SIZE = 50;
  const now = new Date();
  // 処理年度に追従（利用者がセレクタで別年度を選ぶと上書き、設定画面で年度が
  // 変わると再計算されて追従に戻る writable derived）。
  let year = $derived(ledger.currentYear);
  let month = $state<number | null>(now.getMonth() + 1);
  let descInput = $state('');
  let descQuery = $state('');
  // 金額範囲フィルタ：「優良な電子帳簿」要件（金額検索）対応。空文字は無制限。
  let amountMinInput = $state('');
  let amountMaxInput = $state('');
  let amountMinQuery = $state('');
  let amountMaxQuery = $state('');
  // 取引先フィルタ：「優良な電子帳簿」要件の主要記録項目検索対応。空文字＝全件。
  let vendorIdQuery = $state('');
  let vendors = $state<Vendor[]>([]);
  let pageOffset = $state(0);

  let rows = $state<LedgerRow[]>([]);
  let totalCount = $state(0);
  let loadedKey = $state<string | null>(null);
  // 一度も読み取りを終えていない liveQuery が失敗すると以後の変更でも再実行されないため、条件キーを変えて購読し直す
  let retryCount = $state(0);

  let expandedId = $state<string | null>(null);
  let confirmingReverseId = $state<string | null>(null);
  let reverseError = $state('');
  let filterError = $state('');
  let vendorError = $state('');
  // 証憑写真。展開中の仕訳の添付一覧と、事後添付の確認フロー。
  let expandedAttachments = $state<Attachment[]>([]);
  let attachmentUrls = $state<Map<string, string>>(new Map());
  let attachmentError = $state('');
  let attachmentConfirmOpen = $state(false);
  let attachmentPreview = $state<string | null>(null);
  let pendingAttachmentFile: File | null = null;
  let pendingAttachmentInput: HTMLInputElement | null = null;
  // 展開中の仕訳を「よく使う項目」にできるかを判定する材料
  let expandedDetail = $state.raw<{
    entry: JournalEntry | undefined;
    lines: JournalLine[];
    ratios: Record<string, string>;
  } | null>(null);
  let savingItem = $state.raw<ItemFromEntry | null>(null);
  let savedItemEntryId = $state<string | null>(null);
  const itemSource = $derived(
    expandedDetail?.entry && expandedDetail.entry.id === expandedId
      ? itemFromEntry(
          expandedDetail.entry,
          expandedDetail.lines,
          ledger.allAccounts,
          expandedDetail.ratios,
        )
      : null,
  );

  $effect(() => {
    const id = expandedId;
    if (!id) {
      return;
    }
    const sub = liveQuery(async () => ({
      entry: await db.journalEntries.get(id),
      lines: await db.journalLines.where('entryId').equals(id).toArray(),
      ratios: (await getSetting('homeOfficeAccountRatios')) ?? {},
    })).subscribe({
      next: (v) => {
        expandedDetail = v;
      },
      // 読めないときは登録のボタンを出さないだけにする
      error: () => {
        expandedDetail = null;
      },
    });
    return () => sub.unsubscribe();
  });

  $effect(() => {
    const id = expandedId;
    if (!id) {
      expandedAttachments = [];
      return;
    }
    const sub = liveQuery(() => db.attachments.where('entryId').equals(id).toArray()).subscribe({
      next: (v) => {
        expandedAttachments = v;
      },
      error: (e: unknown) => {
        attachmentError = describeStorageError(e);
      },
    });
    return () => sub.unsubscribe();
  });

  $effect(() => {
    const atts = expandedAttachments;
    // 許可していない型の Blob URL は文書として開かれ得るので、型無しに付け替えてから渡す。
    const urls = new Map(
      atts.map((a) => {
        const type = safeAttachmentMimeType(a.blob.type);
        const blob = type === a.blob.type ? a.blob : a.blob.slice(0, a.blob.size, type);
        return [a.id, URL.createObjectURL(blob)];
      }),
    );
    attachmentUrls = urls;
    return () => {
      for (const u of urls.values()) {
        URL.revokeObjectURL(u);
      }
    };
  });

  function pad2(n: number): string {
    return String(n).padStart(2, '0');
  }

  function nextMonthStart(y: number, m: number): string {
    return m === 12 ? `${y + 1}-01-01` : `${y}-${pad2(m + 1)}-01`;
  }

  async function fetchFiltered(
    year: number,
    month: number | null,
    desc: string,
    amountMin: string,
    amountMax: string,
    vendorId: string,
    offset: number,
  ): Promise<{ rows: LedgerRow[]; total: number }> {
    let entries = month
      ? await db.journalEntries
          .where('[year+date]')
          .between(
            [year, `${year}-${pad2(month)}-01`],
            [year, nextMonthStart(year, month)],
            true,
            false,
          )
          .toArray()
      : await db.journalEntries.where('year').equals(year).toArray();

    if (desc) {
      const q = desc.toLowerCase();
      entries = entries.filter((e) => e.description.toLowerCase().includes(q));
    }
    const parseAmount = (s: string): Decimal | null => {
      if (s === '') {
        return null;
      }
      try {
        return D(s);
      } catch {
        return null;
      }
    };
    const min = parseAmount(amountMin);
    const max = parseAmount(amountMax);
    if (min !== null || max !== null) {
      // 金額範囲：いずれかの明細行が範囲内に入る仕訳だけ残す
      const entryIds = entries.map((e) => e.id);
      const matchingLines = await db.journalLines
        .where('entryId')
        .anyOf(entryIds)
        .filter((l) => {
          const v = readStoredAmount(l.amount);
          if (v === undefined) {
            return false;
          }
          if (min !== null && v.lessThan(min)) {
            return false;
          }
          if (max !== null && v.greaterThan(max)) {
            return false;
          }
          return true;
        })
        .toArray();
      const hits = new Set(matchingLines.map((l) => l.entryId));
      entries = entries.filter((e) => hits.has(e.id));
    }
    if (vendorId) {
      // 取引先：いずれかの明細行に vendorId 一致する仕訳だけ残す
      const entryIds = entries.map((e) => e.id);
      const matchingLines = await db.journalLines
        .where('entryId')
        .anyOf(entryIds)
        .filter((l) => l.vendorId === vendorId)
        .toArray();
      const hits = new Set(matchingLines.map((l) => l.entryId));
      entries = entries.filter((e) => hits.has(e.id));
    }
    entries.sort((a, b) => b.date.localeCompare(a.date));
    const total = entries.length;
    const page = entries.slice(offset, offset + PAGE_SIZE);
    const result = await buildLedgerRows(page, year);
    return { rows: result, total };
  }

  $effect(() => {
    // 再読み込みで取引先一覧も購読し直す
    void retryCount;
    const sub = liveQuery(() => db.vendors.orderBy('name').toArray()).subscribe({
      next: (v) => {
        vendors = v;
        vendorError = '';
      },
      error: (e: unknown) => {
        vendorError = describeStorageError(e);
      },
    });
    return () => sub.unsubscribe();
  });
  // 条件が変わらない操作では effect が再実行されないため、読み込み中は表示中の結果と現在の条件キーの不一致で判定する。
  const queryKey = $derived(
    JSON.stringify([
      year,
      month,
      descQuery,
      amountMinQuery,
      amountMaxQuery,
      vendorIdQuery,
      pageOffset,
      retryCount,
    ]),
  );
  const loading = $derived(loadedKey !== queryKey);

  $effect(() => {
    const key = queryKey;
    const yr = year;
    const mo = month;
    const q = descQuery;
    const aMin = amountMinQuery;
    const aMax = amountMaxQuery;
    const vid = vendorIdQuery;
    const off = pageOffset;
    const sub = liveQuery(() => fetchFiltered(yr, mo, q, aMin, aMax, vid, off)).subscribe({
      next: (result) => {
        filterError = '';
        rows = result.rows;
        totalCount = result.total;
        loadedKey = key;
      },
      error: (e: unknown) => {
        filterError = describeStorageError(e);
        // 前の条件の行と件数を新しい条件の結果として見せない
        rows = [];
        totalCount = 0;
        loadedKey = key;
      },
    });
    return () => sub.unsubscribe();
  });

  function applyDescQuery() {
    descQuery = descInput.trim();
    pageOffset = 0;
  }

  function applyAmountQuery() {
    amountMinQuery = amountMinInput.trim();
    amountMaxQuery = amountMaxInput.trim();
    pageOffset = 0;
  }

  function onVendorChange() {
    pageOffset = 0;
  }

  function onYearChange() {
    pageOffset = 0;
  }

  function onMonthChange() {
    pageOffset = 0;
  }

  function gotoPrev() {
    pageOffset = Math.max(0, pageOffset - PAGE_SIZE);
  }

  function gotoNext() {
    pageOffset = pageOffset + PAGE_SIZE;
  }

  function resetFilters() {
    year = ledger.currentYear;
    month = now.getMonth() + 1;
    descInput = '';
    descQuery = '';
    amountMinInput = '';
    amountMaxInput = '';
    amountMinQuery = '';
    amountMaxQuery = '';
    vendorIdQuery = '';
    pageOffset = 0;
  }

  function toggleExpand(id: string) {
    expandedId = expandedId === id ? null : id;
    savedItemEntryId = null;
  }
  // 訂正しても台帳の資産は残るので、確認の前に知らせる
  const reversingHasAsset = $derived(
    ledger.fixedAssets.some((a) => a.purchaseEntryId === confirmingReverseId),
  );

  async function confirmReverse() {
    if (!confirmingReverseId) {
      return;
    }
    const target = confirmingReverseId;
    confirmingReverseId = null;
    reverseError = '';
    const targetYear = rows.find((r) => r.entry.id === target)?.entry.year;
    // 行が見つからないときは確認を出さず、reverseEntry 自身のロック判定に委ねる。
    const consent = await filedYearGuard.confirm(targetYear === undefined ? [] : [targetYear]);
    if (!consent) {
      return;
    }
    try {
      await reverseEntry(target, { allowedFiledYears: consent });
      expandedId = null;
    } catch (e) {
      reverseError = describeStorageError(e);
    }
  }

  async function handleAttachmentFile(e: Event) {
    attachmentError = '';
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    if (!f) {
      return;
    }
    if (f.size > MAX_IMAGE_BYTES) {
      attachmentError = m.common_file_too_large(formatBytesOverLimit(f.size, MAX_IMAGE_BYTES));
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
    await saveAttachment(f);
    input.value = '';
  }

  async function saveAttachment(f: File): Promise<void> {
    const id = expandedId;
    if (!id) {
      return;
    }
    try {
      const record = await buildAttachmentRecord(id, f, Date.now());
      await db.attachments.add(record);
    } catch (e) {
      attachmentError =
        e instanceof AttachmentInvalidTypeError
          ? m.common_file_not_image()
          : describeStorageError(e);
    }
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
    await saveAttachment(f);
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

  function fmtTax(rate: number): string {
    if (rate === 0) {
      return m.journal_tax_exempt();
    }
    return `${Math.round(rate * 100)}%`;
  }

  const totalPages = $derived(Math.max(1, Math.ceil(totalCount / PAGE_SIZE)));
  const currentPage = $derived(Math.floor(pageOffset / PAGE_SIZE) + 1);
  const canPrev = $derived(pageOffset > 0);
  const canNext = $derived(pageOffset + PAGE_SIZE < totalCount);
</script>

<div class="space-y-6">
  <header class="flex items-end justify-between">
    <div>
      <h2 class="text-2xl font-bold">{m.journal_list_title()}</h2>
      <p class="text-xs text-muted-foreground">{m.journal_list_subtitle()}</p>
    </div>
  </header>

  <section class="bg-card text-card-foreground rounded-xl p-5 space-y-4 shadow-sm">
    <div class="flex flex-wrap gap-3 items-end">
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.journal_list_filter_year()}</span>
        <input
          type="number"
          name="filterNen"
          autocomplete="off"
          value={year}
          oninput={assignInputNumber((v) => (year = v))}
          onchange={onYearChange}
          min="2020"
          max="2099"
          step="1"
          class="mt-1 w-24 px-3 h-11 bg-background border rounded text-foreground tabular-nums"
        />
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.journal_list_filter_month()}</span>
        <select
          name="filterMonth"
          bind:value={month}
          onchange={onMonthChange}
          class="mt-1 px-3 h-11 bg-background border rounded text-foreground"
        >
          <option value={null}>{m.journal_list_filter_month_all()}</option>
          {#each [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as mo (mo)}
            <option value={mo}>{m.journal_list_filter_month_label({ m: mo })}</option>
          {/each}
        </select>
      </label>
      <label class="block flex-1 min-w-48">
        <span class="text-xs text-muted-foreground">{m.journal_list_filter_description()}</span>
        <input
          type="text"
          name="filterDescription"
          autocomplete="off"
          bind:value={descInput}
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              applyDescQuery();
            }
          }}
          onblur={applyDescQuery}
          placeholder={m.journal_list_filter_description_placeholder()}
          class="mt-1 w-full px-3 h-11 bg-background border rounded text-foreground"
        />
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.journal_list_filter_amount_min()}</span>
        <input
          type="number"
          name="filterAmountMin"
          autocomplete="off"
          value={amountMinInput}
          oninput={(e) => {
            amountMinInput = (e.target as HTMLInputElement).value;
          }}
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              applyAmountQuery();
            }
          }}
          onblur={applyAmountQuery}
          min="0"
          step="1"
          placeholder="0"
          class="mt-1 w-28 px-3 py-2 bg-background border rounded text-foreground tabular-nums text-right"
        />
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.journal_list_filter_amount_max()}</span>
        <input
          type="number"
          name="filterAmountMax"
          autocomplete="off"
          value={amountMaxInput}
          oninput={(e) => {
            amountMaxInput = (e.target as HTMLInputElement).value;
          }}
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              applyAmountQuery();
            }
          }}
          onblur={applyAmountQuery}
          min="0"
          step="1"
          placeholder="—"
          class="mt-1 w-28 px-3 py-2 bg-background border rounded text-foreground tabular-nums text-right"
        />
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.journal_list_filter_vendor()}</span>
        <select
          name="filterVendor"
          bind:value={vendorIdQuery}
          onchange={onVendorChange}
          class="mt-1 px-3 h-11 bg-background border rounded text-foreground max-w-56"
        >
          <option value="">{m.journal_list_filter_vendor_all()}</option>
          {#each vendors as v (v.id)}
            <option value={v.id}>{v.name}</option>
          {/each}
        </select>
      </label>
      <button
        type="button"
        onclick={resetFilters}
        class="px-4 h-11 border rounded hover:bg-accent text-sm"
      >
        {m.journal_list_filter_reset()}
      </button>
    </div>

    <div class="flex items-center justify-between text-xs text-muted-foreground">
      <span class="tabular-nums">
        {#if loading}
          {m.journal_list_loading()}
        {:else if !filterError}
          {m.journal_list_pagination({
            total: totalCount,
            current: currentPage,
            pages: totalPages,
          })}
        {/if}
      </span>
      <div class="flex gap-2">
        <button
          type="button"
          disabled={!canPrev}
          onclick={gotoPrev}
          class="px-3 py-1 border rounded hover:bg-accent disabled:opacity-30"
        >
          {m.journal_list_pagination_prev()}
        </button>
        <button
          type="button"
          disabled={!canNext}
          onclick={gotoNext}
          class="px-3 py-1 border rounded hover:bg-accent disabled:opacity-30"
        >
          {m.journal_list_pagination_next()}
        </button>
      </div>
    </div>
  </section>

  {#if reverseError}
    <div
      class="border border-destructive bg-destructive/10 text-destructive rounded-lg px-4 py-2 text-sm"
    >
      {reverseError}
    </div>
  {/if}

  {#if filterError || vendorError}
    <div
      class="flex items-center justify-between gap-4 border border-destructive bg-destructive/10 text-destructive rounded-lg px-4 py-2 text-sm"
    >
      <div class="flex flex-col gap-1">
        {#if filterError}
          <span>{filterError}</span>
        {/if}
        {#if vendorError}
          <span>{m.journal_list_vendor_load_error({ message: vendorError })}</span>
        {/if}
      </div>
      <button
        type="button"
        class="shrink-0 rounded px-2 py-1 hover:underline"
        onclick={() => retryCount++}
      >
        {m.error_reload()}
      </button>
    </div>
  {/if}

  {#if rows.length > 0}
    <ScrollX class="bg-card text-card-foreground rounded-xl shadow-sm">
      <table class="w-full min-w-[720px] text-sm">
        <thead>
          <tr class="text-xs text-muted-foreground">
            <th class="text-left font-normal px-4 py-3 w-8"></th>
            <th class="text-left font-normal px-4 py-3">{m.journal_th_date()}</th>
            <th class="text-left font-normal px-4 py-3">{m.journal_th_description()}</th>
            <th class="text-left font-normal px-4 py-3 whitespace-nowrap">
              {m.journal_th_debit()}
            </th>
            <th class="text-left font-normal px-4 py-3 whitespace-nowrap">
              {m.journal_th_credit()}
            </th>
            <th class="text-right font-normal px-4 py-3">{m.journal_th_amount()}</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as row (row.entry.id)}
            {const expanded = $derived(expandedId === row.entry.id)}
            {const reversed = $derived(row.entry.status === 'reversed')}
            {const isCorrection = $derived(!!row.entry.originalEntryId)}
            <tr
              class={[
                'border-t border-border/50 hover:bg-accent/30 transition-colors cursor-pointer',
                { 'opacity-60': reversed },
              ]}
              onclick={() => toggleExpand(row.entry.id)}
            >
              <td class="px-4 py-3 text-muted-foreground tabular-nums">
                {expanded ? '▾' : '▸'}
              </td>
              <td class="px-4 py-3 text-muted-foreground tabular-nums whitespace-nowrap">
                {row.entry.date}
              </td>
              <td class="px-4 py-3">
                <span class={{ 'line-through': reversed }}>{row.entry.description}</span>
                {#if isCorrection}
                  <span class="ml-2 text-xs text-muted-foreground">↩</span>
                {/if}
              </td>
              <td class="px-4 py-3">
                {#if row.debits[0]}
                  {row.debits[0].name}{#if row.debits.length > 1}<span
                      class="text-xs text-muted-foreground ml-1"
                    >
                      +{row.debits.length - 1}
                    </span>{/if}
                {:else}
                  <span class="text-muted-foreground">—</span>
                {/if}
              </td>
              <td class="px-4 py-3">
                {#if row.credits[0]}
                  {row.credits[0].name}{#if row.credits.length > 1}<span
                      class="text-xs text-muted-foreground ml-1"
                    >
                      +{row.credits.length - 1}
                    </span>{/if}
                {:else}
                  <span class="text-muted-foreground">—</span>
                {/if}
              </td>
              <td class="px-4 py-3 text-right tabular-nums font-medium whitespace-nowrap">
                {formatStoredAmount(row.totalAmount)}
              </td>
            </tr>
            {#if expanded}
              <tr class="border-t border-border/50 bg-background/40">
                <td colspan="6" class="px-4 py-4">
                  <div class="space-y-3">
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <div class="text-xs text-muted-foreground mb-1">
                          {m.journal_side_debit()}
                        </div>
                        <ul class="space-y-1">
                          {#each row.debits as l, i (`d-${i}`)}
                            <li class="flex justify-between gap-3 text-sm">
                              <span>
                                <span class="font-mono text-xs text-muted-foreground">
                                  {l.code}
                                </span>
                                {l.name}{#if l.subAccountName}
                                  / {l.subAccountName}{/if}
                                <span class="text-xs text-muted-foreground ml-1">
                                  {fmtTax(l.taxRate)}
                                </span>
                              </span>
                              <span class="tabular-nums whitespace-nowrap">
                                {formatStoredAmount(l.amount)}
                              </span>
                            </li>
                            {#if l.memo}
                              <li class="text-xs text-muted-foreground pl-2">↳ {l.memo}</li>
                            {/if}
                          {/each}
                        </ul>
                      </div>
                      <div>
                        <div class="text-xs text-muted-foreground mb-1">
                          {m.journal_side_credit()}
                        </div>
                        <ul class="space-y-1">
                          {#each row.credits as l, i (`c-${i}`)}
                            <li class="flex justify-between gap-3 text-sm">
                              <span>
                                <span class="font-mono text-xs text-muted-foreground">
                                  {l.code}
                                </span>
                                {l.name}{#if l.subAccountName}
                                  / {l.subAccountName}{/if}
                                <span class="text-xs text-muted-foreground ml-1">
                                  {fmtTax(l.taxRate)}
                                </span>
                              </span>
                              <span class="tabular-nums whitespace-nowrap">
                                {formatStoredAmount(l.amount)}
                              </span>
                            </li>
                            {#if l.memo}
                              <li class="text-xs text-muted-foreground pl-2">↳ {l.memo}</li>
                            {/if}
                          {/each}
                        </ul>
                      </div>
                    </div>

                    <div class="pt-2 border-t border-border/50">
                      <div class="text-xs text-muted-foreground mb-1">
                        {m.journal_list_attachments_title()}
                      </div>
                      {#if expandedAttachments.length > 0}
                        <ul class="flex flex-wrap gap-2 mb-2">
                          {#each expandedAttachments as a (a.id)}
                            <li>
                              <a
                                href={attachmentUrls.get(a.id)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onclick={(e: MouseEvent) => e.stopPropagation()}
                              >
                                <img
                                  src={attachmentUrls.get(a.id)}
                                  alt={a.fileName}
                                  class="h-16 w-16 object-cover rounded border"
                                />
                              </a>
                            </li>
                          {/each}
                        </ul>
                      {:else}
                        <p class="text-xs text-muted-foreground mb-2">
                          {m.journal_list_attachments_empty()}
                        </p>
                      {/if}
                      <FilePicker
                        accept="image/*"
                        onchange={handleAttachmentFile}
                        onclick={(e: MouseEvent) => e.stopPropagation()}
                      />
                      {#if attachmentError}
                        <p class="mt-1 text-xs text-destructive">{attachmentError}</p>
                      {/if}
                    </div>

                    {#if itemSource !== null}
                      <div class="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onclick={(e) => {
                            e.stopPropagation();
                            savedItemEntryId = null;
                            savingItem = itemSource;
                          }}
                          class="px-3 py-1 text-sm border rounded hover:bg-accent"
                        >
                          {m.journal_list_save_item()}
                        </button>
                        {#if savedItemEntryId === row.entry.id}
                          <span class="text-xs text-muted-foreground" role="status">
                            {m.frequent_items_saved()}
                          </span>
                        {/if}
                      </div>
                    {/if}

                    <div class="flex items-center justify-between pt-2 border-t border-border/50">
                      <div class="text-xs text-muted-foreground font-mono">{row.entry.id}</div>
                      {#if reversed}
                        <span class="text-xs text-muted-foreground">
                          {m.journal_list_reversed_label()}
                        </span>
                      {:else if !isCorrection}
                        <button
                          type="button"
                          onclick={(e) => {
                            e.stopPropagation();
                            confirmingReverseId = row.entry.id;
                          }}
                          class="px-3 py-1 text-sm border border-destructive/50 text-destructive rounded hover:bg-destructive/10"
                        >
                          {m.journal_list_reverse_button()}
                        </button>
                      {/if}
                    </div>
                  </div>
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </ScrollX>
  {:else if !loading && !filterError}
    <div class="bg-card text-card-foreground rounded-xl p-12 text-center shadow-sm">
      <p class="text-sm text-muted-foreground">
        {m.journal_list_empty()}
      </p>
    </div>
  {/if}
</div>

{#if savingItem !== null}
  <SaveFrequentItemDialog
    source={savingItem}
    onclose={() => (savingItem = null)}
    onsaved={() => {
      savingItem = null;
      savedItemEntryId = expandedId;
    }}
  />
{/if}

<AlertDialog.Root
  open={confirmingReverseId !== null}
  onOpenChange={(o) => {
    if (!o) {
      confirmingReverseId = null;
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{m.journal_list_reverse_confirm_title()}</AlertDialog.Title>
      <AlertDialog.Description>
        {m.journal_list_reverse_confirm_desc()}
      </AlertDialog.Description>
    </AlertDialog.Header>
    {#if reversingHasAsset}
      <p class="text-sm" data-testid="reverse-asset-notice">
        {m.journal_list_reverse_asset_notice()}
        <a
          href="/settings"
          class="underline"
          {@attach link}
          onclick={() => stashSettingsTarget('assets')}
        >
          {m.journal_list_reverse_asset_link()}
        </a>
      </p>
    {/if}
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action
        onclick={confirmReverse}
        class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
      >
        {m.journal_list_reverse_button()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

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
