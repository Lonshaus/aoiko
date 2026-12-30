<script lang="ts">
  import { onMount } from 'svelte';
  import { db } from '../db';
  import { validateLines } from '../domain/journal';
  import { taxRowsError, taxRowsToDebitLines } from '../domain/receipt-tax-rows';
  import { shouldConfirmExternalSend } from '../domain/send-confirm';
  import { AttachmentInvalidTypeError, buildAttachmentRecord } from '../domain/attachments';
  import { D, toIndexable } from '../lib/decimal';
  import { formatJPY } from '../lib/decimal';
  import { newId } from '../lib/id';
  import { formatBytesOverLimit, MAX_IMAGE_BYTES } from '../lib/file-limit';
  import { describeStorageError } from '../lib/storage-error';
  import {
    defaultRuleEngine,
    getSetting,
    setSetting,
    type ReceiptMethod,
    type ReceiptRuleEngine,
  } from '../lib/settings';
  import { nativeBridge } from '../lib/native-bridge';
  import { filedYearGuard } from '../lib/filed-year-guard.svelte';
  import { allowFiledYearWriteInThisTransaction } from '../db/filed-year-guard';
  import { ledger } from '../stores/ledger.svelte';
  import { withCurrentAccount } from '../domain/account-groups';
  import { analysis } from '../stores/analysis.svelte';
  import { receiptDraft, type PreparedReceipt } from '../stores/receipt-draft.svelte';
  import type { JournalLine } from '../db/types';
  import ConfirmDialog from '../components/ConfirmDialog.svelte';
  import DiscardCandidatesDialog from '../components/DiscardCandidatesDialog.svelte';
  import { escapeHtml } from '../lib/html-escape';
  import { m } from '../paraglide/messages';
  import AccountFinder from '../components/AccountFinder.svelte';
  import AccountFinderButton from '../components/AccountFinderButton.svelte';
  import type { FinderTarget } from '../components/account-finder';
  import FilePicker from '../components/FilePicker.svelte';

  const draft = receiptDraft;
  // 画像・抽出結果は確定するまで DB に無いが、store が持つので画面を離れても残る。
  // 解析の準備（縮小・符号化）はまだ実行権を取らない区間なので、ボタンの二度押しはここで防ぐ。
  let preparing = $state(false);
  const running = $derived(preparing || analysis.isRunning('receipt'));
  const cancelling = $derived(analysis.isCancelling('receipt'));
  const busyOther = $derived(analysis.isBusyWithOther('receipt'));
  const taxRowsErrorKey = $derived(
    draft.extracted ? taxRowsError(draft.taxRows, draft.extracted.totalAmount) : '',
  );
  // 保存中は再度押せないようにする（二度押しで同じ仕訳が2件作られる）
  let committing = $state(false);
  let confirmOpen = $state(false);
  let discardConfirmOpen = $state(false);
  // Cancel／画像選び直しの2経路を同じダイアログで賄うため、破棄後の動作を種別で持つ
  type PendingDiscard = { kind: 'cancel' } | { kind: 'file'; file: File; input: HTMLInputElement };
  let pendingDiscard = $state<PendingDiscard | null>(null);
  let pending = $state<PreparedReceipt | null>(null);
  // 証憑写真の添付前確認
  let attachmentConfirmOpen = $state(false);
  let attachmentPreview = $state<string | null>(null);
  let pendingAttachmentFile: File | null = null;
  let pendingInput: HTMLInputElement | null = null;

  const accountGroups = $derived(ledger.groupedAccounts());
  let finding = $state.raw<FinderTarget | null>(null);
  // この画面専用の選択（Settings の aiEngine とは別軸）。
  let receiptMethod = $state<ReceiptMethod>('ai');
  // 保存値の型は AiEngine だが、実データは他環境の復元・旧バージョンの残留等で
  // 未知の文字列になり得る（Settings.svelte の strandedAiEngine と同じ事情）。
  // 通知文言の分岐で使うだけなので生の string で控える。
  let aiEngineInUse = $state<string>('gemini');
  let receiptRuleEngine = $state<ReceiptRuleEngine>('tesseract');
  // null の間は native の利用可否を確認中。tesseract は常に入るため空配列にはならない。
  let availableRuleEngines = $state<ReceiptRuleEngine[] | null>(null);

  let disposed = false;
  onMount(() => {
    analysis.enter('receipt');
    return () => {
      disposed = true;
      analysis.leave('receipt');
    };
  });

  onMount(async () => {
    try {
      await loadEngineSettings();
    } catch (e) {
      // 画面を離れた後の失敗は表示先が無い。
      if (!disposed) {
        throw e;
      }
    }
  });

  function findAccount(opener: HTMLElement, field: string, onpick: (code: string) => void) {
    finding = { opener, field, accounts: () => ledger.selectableFor('business'), onpick };
  }

  async function loadEngineSettings() {
    aiEngineInUse = (await getSetting('aiEngine')) ?? 'gemini';
    receiptMethod = (await getSetting('receiptMethod')) ?? 'ai';

    const engines: ReceiptRuleEngine[] = ['tesseract'];
    // 関数が在ることと、この端末が実際に読めることは別（native-bridge.ts の doc comment）。
    if (__NATIVE__ && (await nativeBridge()?.isTextRecognitionAvailable?.())) {
      engines.push('native');
    }
    const stored = (await getSetting('receiptRuleEngine')) ?? defaultRuleEngine(__NATIVE__);
    const resolved = engines.includes(stored)
      ? stored
      : engines.length === 1
        ? (engines[0] as ReceiptRuleEngine)
        : defaultRuleEngine(__NATIVE__);
    receiptRuleEngine = resolved;
    if (resolved !== stored) {
      await setSetting('receiptRuleEngine', resolved);
    }
    // 解析ボタンの有効／無効はこの値で決まる。確定した engine を入れ終えてから公開する。
    availableRuleEngines = engines;
  }

  async function onMethodChange(next: ReceiptMethod) {
    receiptMethod = next;
    await setSetting('receiptMethod', next);
  }

  async function onRuleEngineChange(next: ReceiptRuleEngine) {
    receiptRuleEngine = next;
    await setSetting('receiptRuleEngine', next);
  }

  async function handleFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    if (!f) {
      return;
    }
    if (draft.locked) {
      input.value = '';
      return;
    }
    if (draft.extracted !== null) {
      pendingDiscard = { kind: 'file', file: f, input };
      discardConfirmOpen = true;
      return;
    }
    await proceedFile(f, input);
  }

  async function proceedFile(f: File, input: HTMLInputElement) {
    if (f.size > MAX_IMAGE_BYTES) {
      const sizes = formatBytesOverLimit(f.size, MAX_IMAGE_BYTES);
      draft.error = m.common_file_too_large({
        ...sizes,
      });
      input.value = '';
      return;
    }
    if ((await getSetting('skipAttachmentConfirm')) !== true) {
      pendingAttachmentFile = f;
      pendingInput = input;
      attachmentPreview = URL.createObjectURL(f);
      attachmentConfirmOpen = true;
      return;
    }
    draft.stageFile(f);
  }

  async function onAttachmentConfirm(dontAskAgain: boolean) {
    attachmentConfirmOpen = false;
    if (attachmentPreview) {
      URL.revokeObjectURL(attachmentPreview);
      attachmentPreview = null;
    }
    const f = pendingAttachmentFile;
    pendingAttachmentFile = null;
    pendingInput = null;
    if (!f) {
      return;
    }
    if (dontAskAgain) {
      await setSetting('skipAttachmentConfirm', true);
    }
    draft.stageFile(f);
  }

  function onAttachmentCancel() {
    attachmentConfirmOpen = false;
    if (attachmentPreview) {
      URL.revokeObjectURL(attachmentPreview);
      attachmentPreview = null;
    }
    pendingAttachmentFile = null;
    if (pendingInput) {
      pendingInput.value = '';
      pendingInput = null;
    }
  }

  async function analyze() {
    if (preparing) {
      return;
    }
    preparing = true;
    try {
      const prepared = await draft.prepare(receiptMethod, receiptRuleEngine);
      if (prepared === null) {
        return;
      }
      const skip = await getSetting('skipExternalSendConfirm');
      if (
        shouldConfirmExternalSend(
          { external: prepared.extractor.external, host: prepared.host },
          skip,
        )
      ) {
        pending = prepared;
        confirmOpen = true;
        return;
      }
      await draft.run(prepared);
    } finally {
      preparing = false;
    }
  }

  async function onConfirmSend(dontAskAgain: boolean) {
    confirmOpen = false;
    const p = pending;
    pending = null;
    if (!p) {
      return;
    }
    if (dontAskAgain) {
      await setSetting('skipExternalSendConfirm', true);
    }
    await draft.run(p);
  }

  function onCancelSend() {
    confirmOpen = false;
    pending = null;
  }

  async function commit() {
    const data = draft.extracted;
    if (!data) {
      return;
    }
    if (committing) {
      return;
    }
    const file = draft.file;
    draft.error = '';
    draft.success = '';
    // 日付が空・不正でも IndexedDB は受け付けてしまい、year が 0 の仕訳として
    // どの画面にも出てこなくなる（訂正の入口すら無い）。金額と同じく必須検証する。
    if (!data.date || !/^\d{4}-\d{2}-\d{2}$/.test(data.date)) {
      draft.error = m.receipt_date_required();
      return;
    }
    // ローカル OCR は totalAmount が空のまま戻ることがあるため、ここで必須検証
    if (!data.totalAmount || !/^\d+$/.test(data.totalAmount)) {
      draft.error = m.receipt_amount_required();
      return;
    }
    const rowsError = taxRowsError(draft.taxRows, data.totalAmount);
    if (rowsError !== '') {
      draft.error = m[rowsError]();
      return;
    }
    committing = true;
    try {
      const entryId = newId();
      const now = Date.now();
      const lines: JournalLine[] = [
        ...taxRowsToDebitLines(draft.taxRows, {
          entryId,
          accountCode: draft.counterpartAccount,
          invoiceCompliant: !!data.invoiceNumber,
        }),
        {
          id: newId(),
          entryId,
          side: 'credit',
          accountCode: draft.knownAccount,
          amount: data.totalAmount,
          amountIndexed: toIndexable(data.totalAmount),
          taxRate: 0,
          taxIncluded: true,
          invoiceCompliant: false,
        },
      ];
      validateLines(lines);

      const description = data.vendorName || m.receipt_default_description();
      // OCR に使った原本画像を証憑として保存。仕訳と同一 transaction で
      // 書き込み、孤児画像・空参照を防ぐ。ファイル検証は transaction 開始前に済ませる。
      const attachmentRecord = file ? await buildAttachmentRecord(entryId, file, now) : null;
      const consent = await filedYearGuard.confirm([Number(data.date.slice(0, 4))]);
      if (!consent) {
        return;
      }
      await db.transaction(
        'rw',
        [db.journalEntries, db.journalLines, db.attachments, db.reportSnapshots],
        async () => {
          allowFiledYearWriteInThisTransaction(consent);
          await db.journalEntries.add({
            id: entryId,
            date: data.date,
            year: Number(data.date.slice(0, 4)),
            description,
            status: 'confirmed',
            source: 'ocr',
            createdAt: now,
            confirmedAt: now,
          });
          await db.journalLines.bulkAdd(lines);
          if (attachmentRecord) {
            await db.attachments.add(attachmentRecord);
          }
        },
      );

      draft.completeCommit(
        m.receipt_success({ name: description, amount: formatJPY(data.totalAmount) }),
      );
    } catch (e) {
      draft.error =
        e instanceof AttachmentInvalidTypeError
          ? m.common_file_not_image()
          : describeStorageError(e);
    } finally {
      committing = false;
    }
  }

  function requestDiscard() {
    pendingDiscard = { kind: 'cancel' };
    discardConfirmOpen = true;
  }

  async function confirmDiscard() {
    discardConfirmOpen = false;
    // AlertDialog の確定操作は handleClose 経由で oncancel（cancelDiscard）も呼ぶため、古い pendingDiscard を見せないよう await の前に読んで消す。
    const pending = pendingDiscard;
    pendingDiscard = null;
    if (!pending) {
      return;
    }
    if (pending.kind === 'cancel') {
      draft.reset();
      return;
    }
    await proceedFile(pending.file, pending.input);
  }

  function cancelDiscard() {
    discardConfirmOpen = false;
    const pending = pendingDiscard;
    pendingDiscard = null;
    if (pending?.kind === 'file') {
      pending.input.value = '';
    }
  }
</script>

<div class="space-y-6">
  <header>
    <h2 class="text-2xl font-bold">{m.receipt_title()}</h2>
    <p class="text-xs text-muted-foreground">
      <!-- OS 内蔵の文字認識はネイティブ版にしか無いエンジンなので、説明も同じフラグで分ける。 -->
      {m.receipt_subtitle()}
    </p>
  </header>

  <section class="bg-card text-card-foreground rounded-xl p-6 space-y-4 shadow-sm">
    <label class="block">
      <span class="text-xs text-muted-foreground">{m.receipt_step_image()}</span>
      <span class="mt-1 block">
        <FilePicker accept="image/*" onchange={handleFile} disabled={draft.locked} />
      </span>
    </label>

    {#if draft.preview}
      <div class="border rounded-lg overflow-hidden bg-background flex items-center justify-center">
        <img src={draft.preview} alt={m.receipt_preview_alt()} class="max-h-80 object-contain" />
      </div>
    {/if}

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <span class="text-xs text-muted-foreground">{m.receipt_method_label()}</span>
      <div
        class="inline-flex border rounded-lg overflow-hidden"
        role="radiogroup"
        aria-label={m.receipt_method_label()}
      >
        <button
          type="button"
          role="radio"
          aria-checked={receiptMethod === 'ai'}
          onclick={() => onMethodChange('ai')}
          class="px-3 py-1.5 {receiptMethod === 'ai'
            ? 'bg-primary text-primary-foreground'
            : 'hover:bg-accent'}"
        >
          {m.receipt_method_ai()}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={receiptMethod === 'rule'}
          onclick={() => onMethodChange('rule')}
          class="px-3 py-1.5 border-l {receiptMethod === 'rule'
            ? 'bg-primary text-primary-foreground'
            : 'hover:bg-accent'}"
        >
          {m.receipt_method_rule()}
        </button>
      </div>
      {#if receiptMethod === 'rule' && availableRuleEngines !== null && availableRuleEngines.length > 1}
        <select
          value={receiptRuleEngine}
          name="receiptRuleEngine"
          onchange={(e) =>
            onRuleEngineChange((e.target as HTMLSelectElement).value as ReceiptRuleEngine)}
          aria-label={m.receipt_rule_engine_label()}
          class="px-2 py-1.5 bg-background border rounded text-foreground text-sm"
        >
          {#each availableRuleEngines as eng (eng)}
            <option value={eng}>
              {eng === 'tesseract'
                ? m.receipt_rule_engine_tesseract()
                : m.receipt_rule_engine_native()}
            </option>
          {/each}
        </select>
      {/if}
      <span class="text-xs text-muted-foreground basis-full">
        {#if receiptMethod === 'ai'}
          {#if aiEngineInUse === 'gemini' || aiEngineInUse === 'openai-compatible' || aiEngineInUse === 'apple-ai' || aiEngineInUse === 'chrome-ai'}
            {m.receipt_ai_engine_current({
              engine:
                aiEngineInUse === 'gemini'
                  ? m.receipt_ai_engine_name_gemini()
                  : aiEngineInUse === 'openai-compatible'
                    ? m.receipt_ai_engine_name_openai()
                    : aiEngineInUse === 'apple-ai'
                      ? m.receipt_ai_engine_name_apple_ai()
                      : m.receipt_ai_engine_name_chrome_ai(),
            })}
          {:else}
            {m.settings_engine_stranded({ value: aiEngineInUse })}
          {/if}
        {:else if availableRuleEngines === null}
          {m.receipt_engine_checking()}
        {:else}
          {#if receiptRuleEngine === 'tesseract'}
            {m.receipt_rule_engine_notice({ engine: m.receipt_rule_engine_name_tesseract() })}
          {:else}
            {m.receipt_rule_engine_notice_native({ engine: m.receipt_rule_engine_name_native() })}
          {/if}
        {/if}
      </span>
    </div>

    {#if draft.file && !draft.extracted}
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onclick={analyze}
          disabled={running ||
            busyOther ||
            (receiptMethod === 'rule' && availableRuleEngines === null)}
          class="px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
        >
          {running ? m.receipt_analyze_running() : m.receipt_analyze_button()}
        </button>
        {#if analysis.isRunning('receipt')}
          <button
            type="button"
            onclick={() => analysis.cancel()}
            disabled={cancelling}
            class="px-4 py-2 border rounded hover:bg-accent disabled:opacity-50"
          >
            {cancelling ? m.analysis_cancelling() : m.analysis_cancel()}
          </button>
        {:else if busyOther}
          <span class="text-xs text-muted-foreground">{m.analysis_busy_other()}</span>
        {/if}
      </div>
      {#if cancelling}
        <p class="text-xs text-muted-foreground">{m.analysis_cancelling_hint()}</p>
      {/if}
    {/if}

    {#if draft.error}
      <div
        class="border border-destructive bg-destructive/10 text-destructive rounded-lg px-3 py-2 text-sm"
      >
        {draft.error}
      </div>
    {/if}
    {#if draft.success}
      <div class="border border-primary bg-primary/10 text-foreground rounded-lg px-3 py-2 text-sm">
        {draft.success}
      </div>
    {/if}
  </section>

  {#if draft.extracted}
    {const ex = $derived(draft.extracted)}
    <section class="bg-card text-card-foreground rounded-xl p-6 space-y-4 shadow-sm">
      <h3 class="text-lg font-semibold">{m.receipt_step_extracted()}</h3>
      {#if draft.lastEngine === 'tesseract' || draft.lastEngine === 'native'}
        <div
          class="border border-amber-500/40 bg-amber-500/10 text-foreground rounded-lg px-3 py-2 text-xs"
        >
          {__NATIVE__ && draft.lastEngine === 'native'
            ? m.receipt_native_engine_notice()
            : m.receipt_local_engine_notice()}
        </div>
      {/if}

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <label class="block">
          <span class="text-xs text-muted-foreground">{m.receipt_label_date()}</span>
          <input
            type="date"
            name="receiptDate"
            autocomplete="off"
            bind:value={ex.date}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground tabular-nums supports-[-webkit-touch-callout:none]:appearance-none [&::-webkit-date-and-time-value]:text-left"
          />
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">{m.receipt_label_vendor()}</span>
          <input
            type="text"
            name="receiptVendorTitle"
            autocomplete="off"
            bind:value={ex.vendorName}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          />
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">{m.receipt_label_amount()}</span>
          <input
            type="number"
            name="receiptTotalAmount"
            autocomplete="off"
            value={ex.totalAmount}
            oninput={(e) => {
              const value = (e.target as HTMLInputElement).value;
              ex.totalAmount = value;
              if (draft.taxRows.length === 1 && draft.taxRows[0]) {
                draft.taxRows[0].amount = value;
              }
            }}
            min="0"
            step="1"
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-right text-foreground tabular-nums"
          />
        </label>
        <div class="block sm:col-span-2" role="group" aria-label={m.receipt_tax_rows_label()}>
          <span class="text-xs text-muted-foreground">{m.receipt_tax_rows_label()}</span>
          <div class="mt-1 space-y-2">
            {#each draft.taxRows as row, i (i)}
              <div class="flex items-center gap-2">
                <input
                  type="number"
                  name="receiptTaxRowAmount-{i}"
                  autocomplete="off"
                  aria-label={m.receipt_tax_row_amount()}
                  value={row.amount}
                  oninput={(e) => {
                    row.amount = (e.target as HTMLInputElement).value;
                  }}
                  min="0"
                  step="1"
                  class="min-w-0 flex-1 px-3 py-2 bg-background border rounded text-right text-foreground tabular-nums"
                />
                <select
                  value={row.rate}
                  name="receiptTaxRowRate-{i}"
                  aria-label={m.receipt_tax_row_rate()}
                  onchange={(e) => {
                    row.rate = Number((e.target as HTMLSelectElement).value);
                  }}
                  class="px-2 py-2 bg-background border rounded text-foreground text-sm"
                >
                  <option value={0.1}>{m.receipt_tax_rate_10()}</option>
                  <option value={0.08}>{m.receipt_tax_rate_8()}</option>
                  <option value={0}>{m.receipt_tax_rate_0()}</option>
                  {#if row.rate !== 0.1 && row.rate !== 0.08 && row.rate !== 0}
                    <option value={row.rate}>
                      {m.receipt_tax_rate_other({ percent: D(row.rate).times(100).toString() })}
                    </option>
                  {/if}
                </select>
                {#if draft.taxRows.length > 1}
                  <button
                    type="button"
                    onclick={() => draft.removeTaxRow(i)}
                    class="text-destructive hover:underline text-xs px-1"
                    aria-label={m.receipt_tax_row_remove()}
                  >
                    ✕
                  </button>
                {/if}
              </div>
            {/each}
          </div>
          <button
            type="button"
            onclick={() => draft.addTaxRow()}
            class="mt-2 px-3 py-1 border rounded hover:bg-accent text-xs"
          >
            + {m.receipt_tax_row_add()}
          </button>
          {#if taxRowsErrorKey !== ''}
            <p class="mt-2 text-xs text-destructive">{m[taxRowsErrorKey]()}</p>
          {/if}
          <p class="mt-2 text-xs text-muted-foreground">{m.receipt_tax_rows_hint()}</p>
        </div>
        {#if ex.invoiceNumber}
          <div class="block">
            <span class="text-xs text-muted-foreground">{m.receipt_label_invoice_number()}</span>
            <div class="mt-1 px-3 py-2 bg-background border rounded font-mono text-sm">
              {ex.invoiceNumber}
            </div>
          </div>
        {/if}
      </div>

      {#if ex.items.length > 0}
        <details class="border rounded-lg">
          <summary class="cursor-pointer px-3 py-2 text-sm text-muted-foreground">
            {m.receipt_items_summary({ count: ex.items.length })}
          </summary>
          <ul class="border-t divide-y divide-border/50">
            {#each ex.items as item, i (i)}
              <li class="flex justify-between px-3 py-2 text-sm">
                <span>{item.description}</span>
                <span class="tabular-nums">{formatJPY(item.amount)}</span>
              </li>
            {/each}
          </ul>
        </details>
      {/if}

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-border/50">
        <div class="flex items-end gap-2">
          <label class="block min-w-0 flex-1">
            <span class="text-xs text-muted-foreground">{m.receipt_label_counterpart()}</span>
            <select
              bind:value={draft.counterpartAccount}
              name="receiptCounterpartAccount"
              class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
            >
              {#each withCurrentAccount(accountGroups, draft.counterpartAccount, ledger.allAccounts) as group (group.category)}
                <optgroup label={group.label}>
                  {#each group.items as a (a.code)}
                    <option value={a.code}>{a.code} {a.name}</option>
                  {/each}
                </optgroup>
              {/each}
            </select>
          </label>
          <AccountFinderButton
            field={m.receipt_label_counterpart()}
            onopen={(opener) =>
              findAccount(
                opener,
                m.receipt_label_counterpart(),
                (code) => (draft.counterpartAccount = code),
              )}
            class="h-[42px]"
          />
        </div>
        <div class="flex items-end gap-2">
          <label class="block min-w-0 flex-1">
            <span class="text-xs text-muted-foreground">{m.receipt_label_known_account()}</span>
            <select
              bind:value={draft.knownAccount}
              name="receiptKnownAccount"
              class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
            >
              {#each withCurrentAccount(accountGroups, draft.knownAccount, ledger.allAccounts) as group (group.category)}
                <optgroup label={group.label}>
                  {#each group.items as a (a.code)}
                    <option value={a.code}>{a.code} {a.name}</option>
                  {/each}
                </optgroup>
              {/each}
            </select>
          </label>
          <AccountFinderButton
            field={m.receipt_label_known_account()}
            onopen={(opener) =>
              findAccount(
                opener,
                m.receipt_label_known_account(),
                (code) => (draft.knownAccount = code),
              )}
            class="h-[42px]"
          />
        </div>
      </div>

      <div class="flex justify-end gap-2">
        <button
          type="button"
          onclick={requestDiscard}
          class="px-4 py-2 border rounded hover:bg-accent"
        >
          {m.common_cancel()}
        </button>
        <button
          type="button"
          onclick={commit}
          disabled={committing || taxRowsErrorKey !== ''}
          class="px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
        >
          {m.receipt_submit()}
        </button>
      </div>
    </section>
  {/if}
</div>

<ConfirmDialog
  open={confirmOpen}
  title={m.cloud_send_confirm_title()}
  descriptionHtml={m.cloud_send_confirm_desc_html({ host: escapeHtml(pending?.host ?? '') })}
  proceedLabel={m.cloud_send_confirm_proceed()}
  dontAskLabel={m.cloud_send_confirm_dont_ask()}
  onconfirm={onConfirmSend}
  oncancel={onCancelSend}
/>
<DiscardCandidatesDialog
  open={discardConfirmOpen}
  onconfirm={confirmDiscard}
  oncancel={cancelDiscard}
/>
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

<AccountFinder target={finding} onclose={() => (finding = null)} />
