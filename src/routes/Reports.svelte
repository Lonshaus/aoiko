<script lang="ts">
  import { untrack } from 'svelte';
  import { liveQuery } from 'dexie';
  import { SvelteSet } from 'svelte/reactivity';
  import { clearUnsavedGuard, setUnsavedGuard } from '../router.svelte';
  import { D, formatJPY, type Decimal } from '../lib/decimal';
  import { toISODateLocal, todayISO } from '../lib/date';
  import {
    assignInputNumber,
    assignInputNumberOrEmpty,
    assignInputString,
  } from '../lib/number-input';
  import { readStoredFiler } from '../lib/filer-fields';
  import {
    isProcessingYear,
    PROCESSING_YEAR_MAX,
    PROCESSING_YEAR_MIN,
  } from '../lib/initial-processing-year';
  import {
    amountInputError,
    isAmountInputInvalid,
    isJournalAmountTooLarge,
    normalizeAmountInput,
    parseAmountInput,
    parseIntegerInput,
    storedToInputText,
  } from '../lib/amount-input';
  import {
    buildAll,
    buildBreakdown,
    buildMultiYearBS,
    buildMultiYearPL,
    buildPL,
    loadYearData,
    type BreakdownAxis,
    type BreakdownReport,
    type BSReport,
    type MonthlyPLReport,
    type MonthlyReport,
    type MultiYearBSReport,
    type MultiYearPLReport,
    type PLReport,
    type YearData,
  } from '../domain/reports';
  import { ledger } from '../stores/ledger.svelte';
  import { saveTextFile } from '../lib/save-file';
  import {
    getConsumptionTaxSnapshot,
    isYearLocked,
    markYearFiled,
    runFilingTransaction,
    unlockYear,
  } from '../domain/snapshots';
  import { arApDisplayDescription } from '../domain/ar-ap-description';
  import { interimFilingObligation, type InterimVoluntaryInputs } from '../domain/interim-filing';
  import {
    computeInventoryValuation,
    loadYearDataWithInventory,
    type InventoryValuation,
  } from '../domain/inventory';
  import { computeBudgetVsActual, setBudget, type BudgetVsActualReport } from '../domain/budget';
  import {
    addArApEntry,
    forecastCashFlow,
    isPaymentAmountInvalid,
    recordPayment,
    remainingBalance,
    type CashFlowForecast,
  } from '../domain/cash-flow';
  import { amendmentChecklist, getAmendmentDiff, type AmendmentDiff } from '../domain/amended';
  import {
    describeFoundAmounts,
    findOversizedAmounts,
    type FoundAmounts,
  } from '../domain/oversized-amounts';
  import {
    findInvalidStoredAmounts,
    findOversizedConsumptionTaxSettings,
    InvalidStoredValuesError,
    OversizedStoredValuesError,
  } from '../domain/stored-value-checks';
  import { detectStaleCarryover, type StaleCarryover } from '../domain/carryover';
  import { loadEffectiveBusinessDates } from '../domain/depreciation';
  import { describeConversionBasisOverCost } from '../domain/fixed-asset-check';
  import {
    buildXtx2026,
    personalDeductionsToCtx,
    RealEstateIncomeInputMissingError,
    xtxAdditionalExpenseOverflow,
    xtxDetailOverflow,
    type FilingType,
    type XtxDetailOverflowItem,
  } from '../tax-schema/2026/xtx';
  import { BsExtraAccountOverflowError } from '../tax-schema/2026/xtx-mapping-koa210';
  import {
    koa020InputBlocker,
    type Koa020InputBlocker,
  } from '../tax-schema/2026/xtx-mapping-koa020';
  import { resolveFixedAssetTransfer } from '../tax-schema/2026/general-income';
  import {
    XtxFilingNoticeTextMissingError,
    XtxFilingNoticeTextTooLongError,
    type XtxFilingNotices,
  } from '../tax-schema/2026/xtx-filing-notices';
  import {
    hasInvalidXtxAmounts,
    hasInvalidXtxPropertyText,
  } from '../tax-schema/2026/xtx-amount-check';
  import {
    getSetting,
    setSetting,
    loadInterimPriorPeriodMonths,
    loadInterimVoluntaryInputs,
    loadSmallAmountSpecialInputs,
    loadWariBaseAdjustments,
    loadWariEligibilityInputs,
    loadWariStoredAmounts,
    type StoredSpecifiedSmallAssetTransfer,
    type StoredWariBaseAdjustments,
  } from '../lib/settings';
  import { describeStorageError, isDecimalError } from '../lib/storage-error';
  import {
    compareAll,
    computeTaxableSalesRatio,
    isFullDeductionEligible,
    isTwoWariEligibleYear,
    processYear,
    type ConsumptionTaxResult,
    type WariBaseAdjustments,
  } from '../domain/consumption-tax';
  import {
    buildGeneralXtx,
    buildSimplifiedXtx,
    buildTwoWariXtx,
    isConsumptionXtxSupported,
  } from '../tax-schema/2026/xtx-consumption-tax';
  import { deemedInputRate, type SimplifiedTaxCategory } from '../tax-schema/2026/simplified-tax';
  import type {
    ArApEntry,
    ArApType,
    ConsumptionTaxSnapshotData,
    FixedAsset,
    PersonalDeductionInput,
    StoredFilingNotices,
    TaxRegistration,
    Vendor,
  } from '../db/types';
  import { db } from '../db/db';
  import { loadAccountsForYear } from '../db/year-accounts';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { m } from '../paraglide/messages';
  import type { AmendmentChecklistKey } from '../domain/amended';
  import ScrollX from '../components/ScrollX.svelte';

  function checklistLabel(key: AmendmentChecklistKey, year: number): string {
    switch (key) {
      case 'unlock':
        return m.reports_amendment_checklist_unlock_label({ year });
      case 'reverse':
        return m.reports_amendment_checklist_reverse_label();
      case 'review':
        return m.reports_amendment_checklist_review_label();
      case 'submit':
        return m.reports_amendment_checklist_submit_label();
      case 'relock':
        return m.reports_amendment_checklist_relock_label();
    }
  }
  function checklistDetail(key: AmendmentChecklistKey): string {
    switch (key) {
      case 'unlock':
        return m.reports_amendment_checklist_unlock_detail();
      case 'reverse':
        return m.reports_amendment_checklist_reverse_detail();
      case 'review':
        return m.reports_amendment_checklist_review_detail();
      case 'submit':
        return m.reports_amendment_checklist_submit_detail();
      case 'relock':
        return m.reports_amendment_checklist_relock_detail();
    }
  }

  const now = new Date();
  // 処理年度に追従（writable derived：セレクタ選択で上書き、設定画面の変更で追従に戻る）。
  let year = $derived(ledger.currentYear);
  const YEAR_RANGE = { min: PROCESSING_YEAR_MIN, max: PROCESSING_YEAR_MAX };
  // 入力欄の値が読めない間も year は直前の有効な年のまま残り、保存だけを止める
  let yearInvalid = $state(false);

  let monthly = $state<MonthlyReport | null>(null);
  let pl = $state<PLReport | null>(null);
  let bs = $state<BSReport | null>(null);
  // 不動産所得等の科目が存在する年度のみ、PL(事業)とBS(全帳簿合算)の集計範囲の違いを注記する
  let hasRealEstate = $state(false);
  let inventoryValuation = $state<InventoryValuation | null>(null);
  let monthlyPL = $state<MonthlyPLReport | null>(null);
  let breakdown = $state<BreakdownReport | null>(null);
  let breakdownAxis = $state<BreakdownAxis>('vendor');
  // 主 liveQuery が読んだ年度データ。大きい配列を深くプロキシ化しないよう raw で持つ
  let loadedYearData = $state.raw<{ year: number; data: YearData } | null>(null);
  let amendment = $state<AmendmentDiff | null>(null);
  let staleCarryover = $state<StaleCarryover | null>(null);
  let consumptionTax = $state<ConsumptionTaxResult[] | null>(null);
  let taxableSalesRatioPercent = $state('100.00');
  let taxableSalesRatioFullDeduction = $state(true);
  let unsupportedRateLines = $state(0);
  let taxRegistration = $state<TaxRegistration>('tax-free');
  let filingType = $state<FilingType>('blue');
  let simplifiedCategory = $state<SimplifiedTaxCategory>(4);
  let locked = $state(false);
  let confirmingLock = $state(false);
  let confirmingUnlock = $state(false);
  let lockError = $state('');
  let lockNotice = $state('');
  let lockMethod = $state<ConsumptionTaxResult['method'] | ''>('');
  let reportsError = $state('');
  let breakdownError = $state('');
  // 保存済みの読めない金額が原因で集計が失敗したときの案内。found は金額の位置、invalid は欄の点検結果
  let storedUnreadable = $state<{ found: FoundAmounts; invalid: string[] } | null>(null);
  let storedUnreadableSeq = 0;
  // 申告年度に .xtx・会計士向け CSV へ出せない明細があるあいだは常に示す
  let oversizedAmounts = $state<{ year: number; found: FoundAmounts } | null>(null);
  // 追加科目欄に入りきらず .xtx へ転記できなかった経費科目（issue#379）。
  // ブロッキングではない（ファイルは書き出される）ため lockError とは別枠で warning 表示する。
  let xtxOverflowWarning = $state('');
  let xtxDetailOverflowWarning = $state('');
  let consumptionTaxXtxError = $state('');
  // 中間申告：前年確定消費税額（国税分）。ロック済みの前年スナップショットがあれば自動入力、
  // 無ければ利用者が手入力する（値を作らない——監査履歴を不変に保つため）
  let priorYearAmountInput = $state('');
  // 確定申告への充当用：本年中に実際に中間納付した税額（利用者が手入力）
  let interimPaidNationalInput = $state('');
  let interimPaidLocalInput = $state('');
  let selectedInstallmentIndex = $state(0);
  let interimVoluntary = $state<InterimVoluntaryInputs>({});
  // 中間申告：直前課税期間の月数（年分をキーに設定へ保存）。空欄は12（既定）
  let interimPriorPeriodMonthsInput = $state('');
  // 2割／3割特例の基礎調整（年分をキーに設定へ保存）。空欄は未入力（除外事由なし）
  let wariSalesReturnTax78Input = $state('');
  let wariSalesReturnTax624Input = $state('');
  // rowKey は行の同一性。保存済みの配列での位置は WariSession が持つため、保存の途中で行が消えても対応が崩れない
  type WariTransferRow = StoredSpecifiedSmallAssetTransfer & {
    rowKey: number;
  };
  // 読み込んだ年度ごとに持つ。保存の途中で年度が切り替わっても、その年度の位置が別の年度の列に混ざらないようにするため
  type WariSession = {
    year: number;
    hiddenIndexes: Set<number>;
    storedIndexes: Map<number, number>;
  };
  let wariSession: WariSession | null = null;
  let wariNextRowKey = 0;
  let wariSpecifiedSmallAssetTransfers = $state<WariTransferRow[]>([]);
  let wariAdjustments = $state<WariBaseAdjustments>({});
  // 最初の読込が済むまで欄を無効にする。年度を切り替えても戻さない（切り替え中の画面は元の年度のものとして保存する）
  let wariReady = $state(false);
  let monthsReady = $state(false);
  // 文字列でない保存値は欄の文字だけでは読める値に見えるため、書き換えられるまで覚えておく
  let wariNonStringStored = $state<Record<string, string>>({});
  // 複数年度トレンド分析。ボタン押下時のみ計算する（自動計算にしないのは、
  // 年数が多いと buildPL/buildBS を年数分呼ぶため、通常の年度別レポートより負荷が高いため）。
  const MAX_TREND_YEARS = 10;
  let trendStartYear = $state(now.getFullYear() - 2);
  let trendEndYear = $state(now.getFullYear());
  let multiYearPL = $state<MultiYearPLReport | null>(null);
  let multiYearBS = $state<MultiYearBSReport | null>(null);
  let trendLoading = $state(false);
  let trendError = $state('');

  async function loadTrend() {
    trendError = '';
    if (trendEndYear < trendStartYear) {
      trendError = m.reports_trend_error_range();
      return;
    }
    if (trendEndYear - trendStartYear + 1 > MAX_TREND_YEARS) {
      trendError = m.reports_trend_error_too_many({ max: MAX_TREND_YEARS });
      return;
    }
    const years: number[] = [];
    for (let y = trendStartYear; y <= trendEndYear; y++) {
      years.push(y);
    }
    trendLoading = true;
    try {
      multiYearPL = await buildMultiYearPL(years);
      multiYearBS = await buildMultiYearBS(years);
    } catch (e) {
      multiYearPL = null;
      multiYearBS = null;
      trendError = describeStorageError(e);
    } finally {
      trendLoading = false;
    }
  }
  // 予算管理。実績・予算差異は年度切替の $effect（下記）で読み込み、
  // 編集欄（budgetDrafts）はその結果が変わるたびに同期する。
  let budgetVsActual = $state<BudgetVsActualReport | null>(null);
  // type="number" は読めない入力を value '' として渡すため（Firefox のカンマ等）、空欄と区別して誤りを示せるようにする
  let budgetDrafts = $state<
    Array<{
      month: number;
      revenueBudget: string;
      expenseBudget: string;
      revenueBadInput: boolean;
      expenseBadInput: boolean;
    }>
  >([]);
  let budgetSaving = $state(false);
  let budgetSaved = $state(false);
  let lastBudgetDraftYear: number | null = null;

  function syncBudgetDrafts(report: BudgetVsActualReport) {
    budgetDrafts = report.months.map((m) => ({
      month: m.month,
      revenueBudget: m.revenueBudget,
      expenseBudget: m.expenseBudget,
      revenueBadInput: false,
      expenseBadInput: false,
    }));
  }

  function isNumberInputInvalid(value: string, badInput: boolean): boolean {
    return badInput || isAmountInputInvalid(value);
  }

  function numberInputError(value: string, badInput: boolean): string {
    return badInput
      ? m.common_amount_invalid()
      : amountInputError(value) || m.common_amount_invalid();
  }

  async function saveBudgets() {
    // 予算欄は報告書の取得が終わるまで前の年度の値のままのため、書き込み先は年度欄ではなく欄の年度にする
    const targetYear = lastBudgetDraftYear;
    const drafts = $state.snapshot(budgetDrafts);
    // 一部の月だけ保存すると、どの月が保存されたか画面から分からなくなるため全体を止める
    if (
      targetYear === null ||
      yearInvalid ||
      drafts.some(
        (d) =>
          isNumberInputInvalid(d.revenueBudget, d.revenueBadInput) ||
          isNumberInputInvalid(d.expenseBudget, d.expenseBadInput),
      )
    ) {
      budgetSaved = false;
      return;
    }
    budgetSaving = true;
    try {
      for (const d of drafts) {
        await setBudget({
          year: targetYear,
          month: d.month,
          revenueBudget: normalizeAmountInput(d.revenueBudget) || '0',
          expenseBudget: normalizeAmountInput(d.expenseBudget) || '0',
        });
      }
      budgetSaved = true;
      setTimeout(() => {
        budgetSaved = false;
      }, 2000);
    } finally {
      budgetSaving = false;
    }
  }
  // 資金繰り予測。売掛金・買掛金の補助簿は年度非依存（全件）で持つため、専用の liveQuery で購読する。
  let arApEntries = $state<ArApEntry[]>([]);
  let arApVendorsById = $state<ReadonlyMap<string, Vendor>>(new Map());
  let newArApType = $state<ArApType>('receivable');
  let newArApDescription = $state('');
  let newArApDueDate = $state(todayISO());
  let newArApAmount = $state('');
  let arApError = $state('');
  let paymentDrafts = $state<Record<string, string>>({});
  let paymentBadInput = $state<Record<string, boolean>>({});
  let cashFlowAsOfDate = $state(todayISO());
  let cashFlowHorizon = $state<number | undefined>(6);
  const HORIZON_RANGE = { min: 1, max: 24 };
  const cashFlowHorizonMonths = $derived(
    parseIntegerInput(cashFlowHorizon === undefined ? '' : String(cashFlowHorizon), HORIZON_RANGE),
  );
  const cashFlowInputInvalid = $derived(
    cashFlowHorizonMonths === undefined || cashFlowAsOfDate === '',
  );
  let cashFlowForecastResult = $state<CashFlowForecast | null>(null);
  let cashFlowError = $state('');

  $effect(() => {
    const sub = liveQuery(async () => ({
      entries: await db.arApEntries.orderBy('dueDate').toArray(),
      vendors: await db.vendors.toArray(),
    })).subscribe({
      next: (v) => {
        arApEntries = v.entries;
        arApVendorsById = new Map(v.vendors.map((x) => [x.id, x]));
      },
      error: (e: unknown) => {
        arApError = describeStorageError(e);
      },
    });
    return () => sub.unsubscribe();
  });

  async function submitArApEntry(e: Event) {
    e.preventDefault();
    arApError = '';
    if (!newArApDescription || !newArApAmount) {
      return;
    }
    const amount = parseAmountInput(newArApAmount);
    if (amount === undefined || isAmountInputInvalid(newArApAmount)) {
      return;
    }
    try {
      await addArApEntry({
        type: newArApType,
        description: newArApDescription,
        dueDate: newArApDueDate,
        originalAmount: amount.toFixed(),
      });
      newArApDescription = '';
      newArApAmount = '';
    } catch (e) {
      arApError = describeStorageError(e);
    }
  }

  function isPaymentInvalid(id: string): boolean {
    if (paymentBadInput[id] === true) {
      return true;
    }
    const draft = paymentDrafts[id] ?? '';
    const entry = arApEntries.find((e) => e.id === id);
    return (
      normalizeAmountInput(draft) !== '' &&
      entry !== undefined &&
      (isPaymentAmountInvalid(draft, entry) || isJournalAmountTooLarge(draft))
    );
  }
  // formatJPY は整数に丸めるため、小数の残高は Decimal の文字列のまま表示する
  function formatRemaining(remaining: Decimal): string {
    if (remaining.isInteger()) {
      return formatJPY(remaining.toString());
    }
    const [intPart = '0', fracPart = ''] = remaining.abs().toFixed().split('.');
    return `${remaining.isNegative() ? '-' : ''}${formatJPY(intPart)}.${fracPart}`;
  }

  async function submitPayment(id: string) {
    arApError = '';
    const amount = paymentDrafts[id];
    if (isPaymentInvalid(id) || !amount) {
      return;
    }
    try {
      await recordPayment(id, amount);
      paymentDrafts = { ...paymentDrafts, [id]: '' };
    } catch (e) {
      arApError = describeStorageError(e);
    }
  }

  async function loadCashFlowForecast() {
    if (cashFlowHorizonMonths === undefined || cashFlowAsOfDate === '') {
      return;
    }
    cashFlowError = '';
    try {
      cashFlowForecastResult = await forecastCashFlow(cashFlowAsOfDate, cashFlowHorizonMonths);
    } catch (e) {
      cashFlowForecastResult = null;
      cashFlowError = describeStorageError(e);
    }
  }

  function safeDecimal(s: string) {
    return parseAmountInput(s) ?? D(0);
  }
  const interimPaidInvalid = $derived(
    isAmountInputInvalid(interimPaidNationalInput) || isAmountInputInvalid(interimPaidLocalInput),
  );
  const interimPaidError = $derived(
    amountInputError(interimPaidNationalInput) ||
      amountInputError(interimPaidLocalInput) ||
      m.common_amount_invalid(),
  );

  function parseMonths(s: string): number | undefined {
    const t = s.normalize('NFKC').trim();
    const n = Number(t);
    return /^\d+$/.test(t) && n >= 1 && n <= 12 ? n : undefined;
  }

  function safeMonths(s: string): number {
    return parseMonths(s) ?? 12;
  }

  function isMonthsInputInvalid(s: string): boolean {
    return s.normalize('NFKC').trim() !== '' && parseMonths(s) === undefined;
  }
  // 前年税額・月数が読めない間は、0 や 12 に置き換えて試算せず結果を出さない
  const interimObligation = $derived(
    isAmountInputInvalid(priorYearAmountInput) ||
      isMonthsInputInvalid(interimPriorPeriodMonthsInput)
      ? null
      : interimFilingObligation(
          year,
          safeDecimal(priorYearAmountInput),
          safeMonths(interimPriorPeriodMonthsInput),
          interimVoluntary,
        ),
  );
  // change（フォーカスを外す）まで保存されない欄。フォーカス時点と値が違う間にページを閉じると入力が黙って消えるため未保存として登録する。
  const pending = new SvelteSet<string>();
  const focusValues = new Map<string, string>();
  // 印が属する年分。年度が変わると欄は別の年分の値に置き換わるため、前の年分の印で離脱を止めない
  let pendingYear: number | undefined;
  const unsavedToken = {};
  $effect(() => {
    setUnsavedGuard(unsavedToken, pending.size > 0 && pendingYear === year);
    return () => clearUnsavedGuard(unsavedToken);
  });
  function syncPendingYear() {
    if (pendingYear !== year) {
      pending.clear();
      pendingYear = year;
    }
  }
  function trackFocus(key: string, el: HTMLInputElement) {
    syncPendingYear();
    focusValues.set(key, el.value);
  }
  function trackInput(key: string, el: HTMLInputElement) {
    syncPendingYear();
    if (focusValues.get(key) === el.value) {
      pending.delete(key);
    } else {
      pending.add(key);
    }
  }
  function trackCheckedInput(key: string, el: HTMLInputElement, isInvalid: (s: string) => boolean) {
    syncPendingYear();
    // 読めない値はフォーカス時の文字列もまだ保存されていないため、その文字列に戻っても未保存のまま
    if (isInvalid(el.value)) {
      pending.add(key);
    } else {
      trackInput(key, el);
    }
  }
  function trackAmountInput(key: string, el: HTMLInputElement) {
    trackCheckedInput(key, el, isAmountInputInvalid);
  }
  function commitPending(key: string, el: HTMLInputElement, save: () => Promise<void>) {
    syncPendingYear();
    pending.delete(key);
    focusValues.set(key, el.value);
    return save();
  }
  function commitAmount(key: string, el: HTMLInputElement) {
    const done = commitPending(key, el, saveWariBaseAdjustments);
    // 読めない金額は0や未入力として扱われるため、保存済みにせず離脱時の確認を残す
    if (isAmountInputInvalid(el.value)) {
      pending.add(key);
    }
    return done;
  }
  function shiftRowKey(key: string, index: number): string | null {
    const hit = /^(date|netTax)-(\d+)$/.exec(key);
    if (hit === null) {
      return key;
    }
    const n = Number(hit[2]);
    if (n < index) {
      return key;
    }
    return n === index ? null : `${hit[1]}-${n - 1}`;
  }
  function commitMonths(el: HTMLInputElement) {
    syncPendingYear();
    // 読めない月数は12として保存されてしまうため、保存せず離脱時の確認を残す
    if (isMonthsInputInvalid(el.value)) {
      pending.add('months');
      return;
    }
    const done = commitPending('months', el, saveInterimPriorPeriodMonths);
    const months = parseMonths(el.value);
    if (months !== undefined) {
      interimPriorPeriodMonthsInput = String(months);
      // 欄は書き戻した半角の値になるため、入力した全角の文字列ではなくこの値を比較の基準にする
      focusValues.set('months', interimPriorPeriodMonthsInput);
    }
    return done;
  }
  let interimMonthsYear: number | null = null;
  function saveInterimPriorPeriodMonths(): Promise<void> {
    // 読込が済むまでは欄がどの年度の値か分からないため書き込まない
    const monthsYear = interimMonthsYear;
    if (monthsYear === null) {
      return Promise.resolve();
    }
    const months = safeMonths(interimPriorPeriodMonthsInput);
    return enqueueYearSave(async () => {
      const map = (await getSetting('interimPriorPeriodMonths')) ?? {};
      await setSetting('interimPriorPeriodMonths', { ...map, [monthsYear]: months });
    });
  }
  // 前年額の編集により installments の件数が変わり selectedInstallmentIndex が範囲外に
  // なりうるため、範囲外なら先頭にフォールバックする（未定義のまま渡すと period が
  // undefined になり確定申告モードに化けてしまう——中間申告ボタンとしては致命的な誤動作）
  const selectedInstallment = $derived(
    interimObligation?.installments[selectedInstallmentIndex] ?? interimObligation?.installments[0],
  );

  function isWariKey(key: string): boolean {
    return (
      key === 'wariSalesReturnTax78' ||
      key === 'wariSalesReturnTax624' ||
      /^(date|netTax)-\d+$/.test(key)
    );
  }
  // Firefox は年の欄のスピナーを押しても入力中の欄のフォーカスが外れず、change が来ないまま年度だけが切り替わる。
  // 読込が欄の値を置き換える前に、未保存の入力を元の年度の保存として積む（積むだけで、状態は書き換えない）
  function flushUnsavedInputs(yr: number) {
    if (pendingYear === undefined || pendingYear === yr) {
      return;
    }
    const session = wariSession;
    if (session !== null && session.year === pendingYear && [...pending].some(isWariKey)) {
      void enqueueWariSave(session);
    }
    if (
      interimMonthsYear === pendingYear &&
      pending.has('months') &&
      !isMonthsInputInvalid(interimPriorPeriodMonthsInput)
    ) {
      void saveInterimPriorPeriodMonths();
    }
  }

  $effect(() => {
    const yr = year;
    untrack(() => flushUnsavedInputs(yr));
    selectedInstallmentIndex = 0;
    getConsumptionTaxSnapshot(yr - 1).then((snap) => {
      // 年度を素早く切り替えると古い年度の Promise が後着しうる。callback 時点の
      // 最新 year と読込元 yr が食い違うなら破棄する（後着ガード）
      if (yr !== year) {
        return;
      }
      const prior = snap?.netTaxNational;
      // 還付の年分は確定消費税額が無く、中間申告の基準額は0になる
      priorYearAmountInput = typeof prior === 'string' ? prior.replace(/^-\d+$/, '0') : '';
    });
    void loadInterimMonths(yr);
    void loadWari(yr);
  });
  let wariSaveQueue: Promise<void> = Promise.resolve();
  async function loadInterimMonths(yr: number) {
    for (;;) {
      // 読み込みの途中で保存が入ると読んだ値が古くなるため、保存の終わりを待ち、入った場合は読み直す
      const queued = wariSaveQueue;
      await queued;
      const months = await loadInterimPriorPeriodMonths(yr);
      if (yr !== year) {
        return;
      }
      if (queued !== wariSaveQueue) {
        continue;
      }
      // 月数も同様に、欄に出ている年度へ保存してから読み直す
      if (
        interimMonthsYear !== null &&
        pending.has('months') &&
        !isMonthsInputInvalid(interimPriorPeriodMonthsInput)
      ) {
        void saveInterimPriorPeriodMonths();
        pending.delete('months');
        continue;
      }
      interimMonthsYear = yr;
      interimPriorPeriodMonthsInput = String(months);
      monthsReady = true;
      // 読込の値で欄を置き換えるため、印は捨て、フォーカス中の欄は読込値と比べる
      pending.delete('months');
      if (focusValues.has('months')) {
        focusValues.set('months', interimPriorPeriodMonthsInput);
      }
      return;
    }
  }
  async function loadWari(yr: number) {
    for (;;) {
      // 読み込みの途中で保存が入ると読んだ値が古くなるため、保存の終わりを待ち、入った場合は読み直す
      const queued = wariSaveQueue;
      await queued;
      const [adj, raw] = await Promise.all([
        loadWariBaseAdjustments(yr),
        loadWariStoredAmounts(yr),
      ]);
      if (yr !== year) {
        return;
      }
      if (queued !== wariSaveQueue) {
        continue;
      }
      // 読込が欄の値を置き換える前に、change が来ていない入力を、いま欄に出ている年度の保存として積む。
      // 積んだ分の印は外し、読み直しのあいだに入力が増えたときだけ再び積む
      const flushed = [...pending].filter(isWariKey);
      if (wariSession !== null && flushed.length > 0) {
        void enqueueWariSave(wariSession);
        for (const k of flushed) {
          pending.delete(k);
        }
        continue;
      }
      const nonString: Record<string, string> = {};
      wariSalesReturnTax78Input = wariStoredText(
        'wariSalesReturnTax78',
        raw.salesReturnTax78,
        nonString,
      );
      wariSalesReturnTax624Input = wariStoredText(
        'wariSalesReturnTax624',
        raw.salesReturnTax624,
        nonString,
      );
      wariSpecifiedSmallAssetTransfers = (adj.specifiedSmallAssetTransfers ?? []).map((t, i) => ({
        date: t.date,
        rate: t.rate,
        netTax: wariStoredText(`netTax-${i}`, raw.netTaxes[i], nonString, '0'),
        rowKey: wariNextRowKey++,
      }));
      wariSession = {
        year: yr,
        hiddenIndexes: new Set(raw.hiddenIndexes),
        storedIndexes: new Map(
          wariSpecifiedSmallAssetTransfers.flatMap((t, i) => {
            const at = raw.rowIndexes[i];
            return at === undefined ? [] : [[t.rowKey, at] as const];
          }),
        ),
      };
      wariNonStringStored = nonString;
      const loaded = new Map([
        ['wariSalesReturnTax78', wariSalesReturnTax78Input],
        ['wariSalesReturnTax624', wariSalesReturnTax624Input],
        ...wariSpecifiedSmallAssetTransfers.flatMap((t, i) => [
          [`date-${i}`, t.date],
          [`netTax-${i}`, t.netTax],
        ]),
      ] as [string, string][]);
      for (const k of [...pending, ...focusValues.keys()]) {
        if (k === 'months') {
          continue;
        }
        pending.delete(k);
        const v = loaded.get(k);
        if (focusValues.has(k) && v !== undefined) {
          focusValues.set(k, v);
        } else {
          focusValues.delete(k);
        }
      }
      wariAdjustments = adj;
      wariReady = true;
      return;
    }
  }
  function wariStoredText(
    key: string,
    raw: unknown,
    nonString: Record<string, string>,
    blank = '',
  ): string {
    const amount = parseAmountInput(raw);
    if (amount !== undefined) {
      return amount.toString();
    }
    if (raw === undefined || raw === null || raw === '') {
      return blank;
    }
    const text = storedToInputText(raw);
    if (typeof raw !== 'string') {
      nonString[key] = text;
    }
    return text;
  }
  function wariInputOf(key: string): string | undefined {
    if (key === 'wariSalesReturnTax78') {
      return wariSalesReturnTax78Input;
    }
    if (key === 'wariSalesReturnTax624') {
      return wariSalesReturnTax624Input;
    }
    return wariSpecifiedSmallAssetTransfers[Number(key.replace('netTax-', ''))]?.netTax;
  }
  function isWariFieldBlocked(key: string, input: string): boolean {
    return isAmountInputInvalid(input) || wariNonStringStored[key] === input;
  }
  function wariFieldError(input: string): string {
    return amountInputError(input) || m.common_stored_amount_unreadable();
  }
  // 行の位置は保存のあとで更新するため、前の保存が終わってから次の保存を始める
  function enqueueYearSave(task: () => Promise<void>): Promise<void> {
    wariSaveQueue = wariSaveQueue.then(task).catch((e: unknown) => {
      // 失敗の通知は未処理の rejection で出すため、後続の保存を止めずに投げ直す
      void Promise.reject(e);
    });
    return wariSaveQueue;
  }
  function saveWariBaseAdjustments(): Promise<void> {
    // 年度と入力値は触れた時点で確定する。キューで待つあいだに年度が切り替わっても、別の年度へ書き込まないため
    const session = wariSession;
    if (session === null) {
      return Promise.resolve();
    }
    wariSalesReturnTax78Input = normalizeAmountInput(wariSalesReturnTax78Input);
    wariSalesReturnTax624Input = normalizeAmountInput(wariSalesReturnTax624Input);
    for (const t of wariSpecifiedSmallAssetTransfers) {
      t.netTax = normalizeAmountInput(t.netTax);
    }
    return enqueueWariSave(session);
  }
  // 欄の半角化は保存の内容にだけ反映し、欄には書き戻さない（effect から呼ぶため）
  function enqueueWariSave(session: WariSession): Promise<void> {
    const input78 = normalizeAmountInput(wariSalesReturnTax78Input);
    const input624 = normalizeAmountInput(wariSalesReturnTax624Input);
    const blocked78 = isWariFieldBlocked('wariSalesReturnTax78', input78);
    const blocked624 = isWariFieldBlocked('wariSalesReturnTax624', input624);
    // IndexedDB は $state の Proxy を複製できないため snapshot で素の値にして保存する
    const transfers = $state.snapshot(wariSpecifiedSmallAssetTransfers).map((t) => ({
      ...t,
      netTax: normalizeAmountInput(t.netTax),
    }));
    const blocked = transfers.map((t, i) => isWariFieldBlocked(`netTax-${i}`, t.netTax));
    return enqueueYearSave(() =>
      writeWariBaseAdjustments(
        session,
        input78,
        input624,
        blocked78,
        blocked624,
        transfers,
        blocked,
      ),
    );
  }
  async function writeWariBaseAdjustments(
    session: WariSession,
    input78: string,
    input624: string,
    blocked78: boolean,
    blocked624: boolean,
    transfers: WariTransferRow[],
    blocked: boolean[],
  ) {
    const map = (await getSetting('wariBaseAdjustments')) ?? {};
    const saved = map[session.year];
    // 読めない値を書くと保存済みの値が消え、読込時も未設定か0になるため、読めない欄は保存済みの値を残す
    const sales78 = blocked78 ? saved?.salesReturnTax78 : input78 !== '' ? input78 : undefined;
    const sales624 = blocked624 ? saved?.salesReturnTax624 : input624 !== '' ? input624 : undefined;
    // 画面に出ない保存済みの行があるため、画面の行は読み込んだときの位置で保存済みの行と対応づける
    const savedValue: unknown = saved?.specifiedSmallAssetTransfers;
    const savedList = (
      Array.isArray(savedValue) ? savedValue : []
    ) as StoredSpecifiedSmallAssetTransfer[];
    const toStored = ({ date, rate, netTax }: WariTransferRow) => ({ date, rate, netTax });
    const shownAt = new Map(
      transfers.flatMap((t, i) => {
        const at = session.storedIndexes.get(t.rowKey);
        return at === undefined ? [] : [[at, i] as const];
      }),
    );
    const rowList: StoredSpecifiedSmallAssetTransfer[] = [];
    const positions = new Map<number, number>();
    savedList.forEach((row, j) => {
      if (session.hiddenIndexes.has(j)) {
        rowList.push(row);
        return;
      }
      const i = shownAt.get(j);
      if (i !== undefined) {
        positions.set(transfers[i]!.rowKey, rowList.length);
        const shown = transfers[i]!;
        // 税額が読めない行も、日付と税率は画面の値で保存する。税額は保存済みの値を残す
        if (!blocked[i]) {
          rowList.push(toStored(shown));
        } else if (typeof row === 'object' && row !== null && !Array.isArray(row)) {
          rowList.push({ ...row, date: shown.date, rate: shown.rate });
        } else {
          rowList.push(row);
        }
      }
    });
    transfers.forEach((t, i) => {
      if (!positions.has(t.rowKey) && !blocked[i]) {
        positions.set(t.rowKey, rowList.length);
        rowList.push(toStored(t));
      }
    });
    const rows = rowList.length > 0 ? rowList : undefined;
    const stored: StoredWariBaseAdjustments = {
      ...(sales78 !== undefined ? { salesReturnTax78: sales78 } : {}),
      ...(sales624 !== undefined ? { salesReturnTax624: sales624 } : {}),
      ...(rows !== undefined ? { specifiedSmallAssetTransfers: rows } : {}),
    };
    const unchanged =
      saved === undefined
        ? Object.keys(stored).length === 0
        : JSON.stringify(saved) === JSON.stringify(stored);
    if (!unchanged) {
      await setSetting('wariBaseAdjustments', { ...map, [session.year]: stored });
    }
    for (const [rowKey, position] of positions) {
      session.storedIndexes.set(rowKey, position);
    }
    const shownPositions = new Set(positions.values());
    session.hiddenIndexes = new Set(rowList.flatMap((_, j) => (shownPositions.has(j) ? [] : [j])));
    if (session !== wariSession) {
      return;
    }
    // 書き換えて保存した欄は、元の値と同じ文字をあとで入れても通常の入力として扱う
    wariNonStringStored = Object.fromEntries(
      Object.entries(wariNonStringStored).filter(([key, text]) => wariInputOf(key) === text),
    );
    const adj = await loadWariBaseAdjustments(session.year);
    if (session === wariSession) {
      wariAdjustments = adj;
    }
  }
  function addWariSpecifiedSmallAssetTransfer() {
    wariSpecifiedSmallAssetTransfers = [
      ...wariSpecifiedSmallAssetTransfers,
      { date: '', rate: 0.1, netTax: '', rowKey: wariNextRowKey++ },
    ];
  }
  function removeWariSpecifiedSmallAssetTransfer(index: number) {
    wariSpecifiedSmallAssetTransfers = wariSpecifiedSmallAssetTransfers.filter(
      (_, i) => i !== index,
    );
    syncPendingYear();
    const keptPending = [...pending].map((k) => shiftRowKey(k, index));
    const keptFocus = [...focusValues].map(([k, v]) => [shiftRowKey(k, index), v] as const);
    wariNonStringStored = Object.fromEntries(
      Object.entries(wariNonStringStored).flatMap(([k, v]) => {
        const shifted = shiftRowKey(k, index);
        return shifted === null ? [] : [[shifted, v]];
      }),
    );
    pending.clear();
    focusValues.clear();
    for (const k of keptPending) {
      if (k !== null) {
        pending.add(k);
      }
    }
    for (const [k, v] of keptFocus) {
      if (k !== null) {
        focusValues.set(k, v);
      }
    }
    void saveWariBaseAdjustments();
  }

  async function loadCompareContext(yr: number) {
    const cat = (await getSetting('simplifiedTaxCategory')) ?? 4;
    const attributionMethod =
      (await getSetting('consumptionTaxAttributionMethod')) ?? 'proportional';
    const simplifiedElectionFiledDate = (await getSetting('simplifiedElectionFiledDate')) ?? '';
    const priorYearMethod = (await getConsumptionTaxSnapshot(yr - 1))?.method;
    const compareOptions = {
      eligibility: await loadWariEligibilityInputs(),
      smallAmountSpecial: await loadSmallAmountSpecialInputs(),
      wariAdjustments: await loadWariBaseAdjustments(yr),
      ...(simplifiedElectionFiledDate !== '' ? { simplifiedElectionFiledDate } : {}),
      ...(priorYearMethod !== undefined ? { priorYearMethod } : {}),
    };
    return { cat, attributionMethod, compareOptions };
  }

  $effect(() => {
    const yr = year;
    const sub = liveQuery(async () => {
      const reg = (await getSetting('taxRegistration')) ?? 'tax-free';
      const filing = (await getSetting('filingType')) ?? 'blue';
      const { cat, attributionMethod, compareOptions } = await loadCompareContext(yr);
      const asOf = `${yr}-12-31`;
      const inventoryEnabled = (await getSetting('inventoryAutoValuationEnabled')) !== false;
      const withInventory = inventoryEnabled ? await loadYearDataWithInventory(yr, asOf) : null;
      const yearData = withInventory ? withInventory.yearData : await loadYearData(yr);
      const reports = await buildAll(yr, 'vendor', yearData, { skipBreakdown: true });
      const processed = await processYear(yr, undefined, { yearData });
      const inventory = withInventory
        ? await computeInventoryValuation(asOf, withInventory.inventory)
        : null;
      const budget = await computeBudgetVsActual(yr, yearData);
      const yearAccounts = await loadAccountsForYear(yr);
      const hasRealEstate = yearAccounts.some((a) => a.incomeType === 'realEstate');
      const salesRatio = computeTaxableSalesRatio(
        processed.taxableBase10,
        processed.taxableBase8,
        processed.exportExemptSalesBase,
        processed.nonTaxableSalesBase,
        processed.taxableBase1,
      );
      return {
        ...reports,
        yearData: { year: yr, data: yearData },
        amendment: await getAmendmentDiff(yr, yearData),
        staleCarryover: await detectStaleCarryover(yr, yearData),
        consumptionTax: await compareAll(yr, cat, attributionMethod, {
          ...compareOptions,
          yearData,
        }),
        interimVoluntary: await loadInterimVoluntaryInputs(),
        taxRegistration: reg,
        simplifiedCategory: cat,
        filingType: filing,
        locked: await isYearLocked(yr),
        taxableSalesRatioPercent: salesRatio.ratioPercent,
        taxableSalesRatioFullDeduction: isFullDeductionEligible(salesRatio),
        unsupportedRateLines: processed.unsupportedRateLines,
        inventory,
        budget,
        hasRealEstate,
      };
    }).subscribe({
      next: (v) => {
        reportsError = '';
        storedUnreadableSeq += 1;
        storedUnreadable = null;
        monthly = v.monthly;
        pl = v.pl;
        bs = v.bs;
        hasRealEstate = v.hasRealEstate;
        inventoryValuation = v.inventory;
        monthlyPL = v.monthlyPL;
        loadedYearData = v.yearData;
        amendment = v.amendment;
        staleCarryover = v.staleCarryover;
        consumptionTax = v.consumptionTax;
        interimVoluntary = v.interimVoluntary;
        taxRegistration = v.taxRegistration;
        simplifiedCategory = v.simplifiedCategory;
        taxableSalesRatioPercent = v.taxableSalesRatioPercent;
        taxableSalesRatioFullDeduction = v.taxableSalesRatioFullDeduction;
        unsupportedRateLines = v.unsupportedRateLines;
        filingType = v.filingType;
        locked = v.locked;
        budgetVsActual = v.budget;
        // 予算編集欄（budgetDrafts）は年度切替時のみ同期する。ここは liveQuery の
        // 全再発火（無関係な仕訳変更等でも起きる）を拾うため、編集中の入力を
        // 上書きしないよう年度が変わった時だけ同期する。
        if (lastBudgetDraftYear !== yr) {
          lastBudgetDraftYear = yr;
          syncBudgetDrafts(v.budget);
        }
      },
      // 申告に使う画面のため、失敗時は前年度の数字を残さず全部クリアする
      // （見出しの年度だけ進んで数字が古いまま、という誤表示を避ける）。
      error: (e: unknown) => {
        breakdownError = '';
        if (isDecimalError(e)) {
          reportsError = '';
          void locateUnreadable(yr);
        } else {
          reportsError = describeStorageError(e);
          storedUnreadableSeq += 1;
          storedUnreadable = null;
        }
        monthly = null;
        pl = null;
        bs = null;
        inventoryValuation = null;
        monthlyPL = null;
        loadedYearData = null;
        breakdown = null;
        amendment = null;
        staleCarryover = null;
        consumptionTax = null;
        budgetVsActual = null;
      },
    });
    return () => sub.unsubscribe();
  });
  // 位置の調査が失敗しても、位置なしの案内は残す
  async function locateUnreadable(yr: number) {
    storedUnreadableSeq += 1;
    const seq = storedUnreadableSeq;
    storedUnreadable = { found: { items: [], total: 0 }, invalid: [] };
    try {
      const found = await findOversizedAmounts();
      const invalid = [
        ...(await findInvalidStoredAmounts(yr, 'income')),
        ...(await findInvalidStoredAmounts(yr, 'consumption')),
      ];
      if (seq === storedUnreadableSeq) {
        storedUnreadable = { found, invalid };
      }
    } catch {
      return;
    }
  }
  // 読めない金額の案内は、まさにその金額で集計が失敗したときにこそ要るため、集計とは別に購読する。
  // 集計が読み込んだ年度データがあるあいだはそれを使い、仕訳を二度読まない
  $effect(() => {
    const yr = year;
    const loaded = loadedYearData;
    const data = loaded !== null && loaded.year === yr ? loaded.data : undefined;
    if (data === undefined && reportsError === '') {
      return;
    }
    const sub = liveQuery(() =>
      findOversizedAmounts(data === undefined ? { year: yr } : { year: yr, data }),
    ).subscribe({
      next: (v) => {
        oversizedAmounts = { year: yr, found: v };
      },
      error: () => {
        oversizedAmounts = null;
      },
    });
    return () => sub.unsubscribe();
  });

  $effect(() => {
    const yr = year;
    const ax = breakdownAxis;
    const loaded = loadedYearData;
    if (!loaded || loaded.year !== yr) {
      return;
    }
    // 取引先・補助科目は別テーブルなので、年度データを渡しても liveQuery で購読して変更に追従する
    const sub = liveQuery(() => buildBreakdown(yr, ax, loaded.data)).subscribe({
      next: (v) => {
        breakdownError = '';
        breakdown = v;
      },
      error: (e: unknown) => {
        breakdownError = describeStorageError(e);
        breakdown = null;
      },
    });
    return () => sub.unsubscribe();
  });

  function consumptionTaxMethodLabel(
    r: ConsumptionTaxResult,
    simplifiedCat: SimplifiedTaxCategory,
  ): string {
    switch (r.method) {
      case 'general':
        return m.reports_consumption_tax_method_general();
      case 'simplified':
        return m.reports_consumption_tax_method_simplified({ n: simplifiedCat });
      case 'two-wari':
        return m.reports_consumption_tax_method_two_wari();
      case 'three-wari':
        return m.reports_consumption_tax_method_three_wari();
    }
  }
  // 4 方式中で最少納付額の method を返す。同額時は先に来た方を優先。
  function bestMethod(results: ConsumptionTaxResult[]): ConsumptionTaxResult['method'] | null {
    if (results.length === 0) {
      return null;
    }
    let best = results[0];
    if (!best) {
      return null;
    }
    let bestNet = D(best.netTax.total);
    for (let i = 1; i < results.length; i++) {
      const r = results[i];
      if (!r) {
        continue;
      }
      const net = D(r.netTax.total);
      if (net.lessThan(bestNet)) {
        best = r;
        bestNet = net;
      }
    }
    return best.method;
  }

  const lockMethodOptions = $derived(taxRegistration === 'tax-free' ? [] : (consumptionTax ?? []));
  function askLock() {
    lockMethod = consumptionTax ? (bestMethod(consumptionTax) ?? '') : '';
    confirmingLock = true;
  }
  // 計算できない場合は消費税の確定額だけ保存せず、所得税側のロックは続ける
  async function buildConsumptionTaxPayload(
    yr: number,
    chosen: ConsumptionTaxResult['method'] | '',
  ): Promise<{ type: 'consumption-tax'; data: ConsumptionTaxSnapshotData } | 'failed' | null> {
    if (((await getSetting('taxRegistration')) ?? 'tax-free') === 'tax-free') {
      return null;
    }
    try {
      const { cat, attributionMethod, compareOptions } = await loadCompareContext(yr);
      const results = await compareAll(yr, cat, attributionMethod, {
        ...compareOptions,
        sequential: true,
      });
      const method = chosen || bestMethod(results);
      const picked = results.find((r) => r.method === method);
      if (!picked) {
        return 'failed';
      }
      return {
        type: 'consumption-tax',
        data: { method: picked.method, netTaxNational: picked.filingRounded.national },
      };
    } catch {
      return 'failed';
    }
  }

  async function lockYear() {
    confirmingLock = false;
    lockError = '';
    lockNotice = '';
    if (yearInvalid) {
      return;
    }
    // 年度切替直後は画面 $state（pl/monthly/bs）が旧年度値を保持しうるため、実行時に
    // 対象年度をその場再計算してロックする（消費税側の processYear 方式と統一）
    const lockYearTarget = year;
    try {
      const found = await findOversizedAmounts({ year: lockYearTarget });
      if (found.total > 0) {
        lockError = describeFoundAmounts(found);
        return;
      }
      const outcome = await runFilingTransaction(async () => {
        const { monthly, pl, bs } = await buildAll(lockYearTarget, 'department');
        // 裸で return すると確認ダイアログだけ閉じて、バッジもエラーも出ないまま
        // 利用者はロックされたと思い込む。
        if (!monthly || !pl) {
          return 'no-data' as const;
        }
        const consumptionTaxPayload = await buildConsumptionTaxPayload(lockYearTarget, lockMethod);
        await markYearFiled(
          lockYearTarget,
          {
            monthlySales: {
              type: 'monthly-sales',
              data: {
                months: monthly.months.map((m) => ({
                  month: m.month,
                  sales: m.sales,
                })),
              },
            },
            pl: {
              type: 'pl',
              data: {
                rows: [...pl.revenue, ...pl.expense].map((r) => ({
                  accountCode: r.accountCode,
                  amount: r.amount,
                })),
                totalRevenue: pl.totalRevenue,
                totalExpense: pl.totalExpense,
                netIncome: pl.netIncome,
              },
            },
            ...(bs
              ? {
                  bs: {
                    type: 'bs' as const,
                    data: {
                      assets: bs.assets.map((r) => ({
                        accountCode: r.accountCode,
                        amount: r.balance,
                      })),
                      liabilities: bs.liabilities.map((r) => ({
                        accountCode: r.accountCode,
                        amount: r.balance,
                      })),
                      equity: bs.equity.map((r) => ({
                        accountCode: r.accountCode,
                        amount: r.balance,
                      })),
                    },
                  },
                }
              : {}),
            ...(consumptionTaxPayload !== null && consumptionTaxPayload !== 'failed'
              ? { consumptionTax: consumptionTaxPayload }
              : {}),
          },
          `${lockYearTarget}-12-31`,
        );
        return consumptionTaxPayload === 'failed' ? ('ct-failed' as const) : ('ok' as const);
      });
      if (outcome === 'no-data') {
        lockError = m.reports_no_data_for_year({ year: lockYearTarget });
      } else if (outcome === 'ct-failed') {
        lockNotice = m.reports_lock_ct_not_saved();
      }
    } catch (e) {
      lockError = describeStorageError(e);
    }
  }

  async function unlock() {
    confirmingUnlock = false;
    lockError = '';
    lockNotice = '';
    if (yearInvalid) {
      return;
    }
    try {
      await unlockYear(year);
    } catch (e) {
      lockError = describeStorageError(e);
    }
  }
  // 申告者情報を設定から読む。IT部の必須項目（税務署・利用者識別番号・氏名・納税地）が
  // 欠けると .xtx は e-Tax に組み込めないため、欠落キーも返す。バックアップの復元などで
  // 型の違う値も入りうるので、読めない値は invalid として出力しない
  async function loadFiler() {
    try {
      return readStoredFiler({
        userRiyoshaId: await getSetting('userRiyoshaId'),
        userFilerName: await getSetting('userFilerName'),
        userFilerZip: await getSetting('userFilerZip'),
        userFilerAddress: await getSetting('userFilerAddress'),
        userFilerTaxPlaceKind: await getSetting('userFilerTaxPlaceKind'),
        userFilerDomicileAddress: await getSetting('userFilerDomicileAddress'),
        userFilerBusinessPlaceAddress: await getSetting('userFilerBusinessPlaceAddress'),
        userZeimushoCode: await getSetting('userZeimushoCode'),
        userZeimushoName: await getSetting('userZeimushoName'),
        userBusinessName: await getSetting('userBusinessName'),
        userInvoiceNumber: await getSetting('userInvoiceNumber'),
      });
    } catch {
      const empty = { riyoshaId: '', name: '', zip: '', address: '' };
      return {
        filer: { ...empty, zeimushoCode: '', zeimushoName: '' },
        businessName: '',
        invoiceNumber: '',
        missing: false,
        invalid: true,
      };
    }
  }
  // 復元された値は .xtx に書けない形でも DB に入りうるため、組み立てる前に洗い出して理由を示す
  async function xtxBlocker(y: number, scope: 'income' | 'consumption'): Promise<string> {
    const found = await findOversizedAmounts({ year: y });
    if (found.total > 0) {
      return describeFoundAmounts(found);
    }
    const invalid = await findInvalidStoredAmounts(y, scope);
    const oversized = scope === 'consumption' ? await findOversizedConsumptionTaxSettings(y) : [];
    return [
      ...(invalid.length > 0 ? [new InvalidStoredValuesError(invalid).message] : []),
      ...(oversized.length > 0 ? [new OversizedStoredValuesError(oversized).message] : []),
    ].join('\n');
  }
  // 所得税 .xtx の出力前検査。物件明細の文字欄 → 保存値（読めない・100 兆円以上）→ 入力値の小数の順に見て、最初の理由だけを返す
  async function incomeXtxBlocker(
    y: number,
    storedDeductions: PersonalDeductionInput | undefined,
    fixedAssets: FixedAsset[],
  ): Promise<string> {
    if (hasInvalidXtxPropertyText(fixedAssets, ledger.realEstateIncomeEnabled)) {
      return m.reports_xtx_property_text_invalid();
    }
    const blocker = await xtxBlocker(y, 'income');
    if (blocker !== '') {
      return blocker;
    }
    return hasInvalidXtxAmounts(storedDeductions, fixedAssets, ledger.realEstateIncomeEnabled)
      ? m.reports_xtx_amount_invalid()
      : '';
  }
  const DETAIL_OVERFLOW_SECTION_LABEL = {
    depreciation: () => m.reports_xtx_detail_overflow_depreciation(),
    realEstateProperty: () => m.reports_xtx_detail_overflow_real_estate_property(),
    rentPaid: () => m.reports_xtx_detail_overflow_rent_paid(),
    loanInterestPaid: () => m.reports_xtx_detail_overflow_loan_interest_paid(),
    professionalFee: () => m.reports_xtx_detail_overflow_professional_fee(),
    familyEmployee: () => m.reports_xtx_detail_overflow_family_employee(),
    transferIncome: () => m.reports_xtx_detail_overflow_transfer_income(),
    filingNotice: () => m.reports_xtx_detail_overflow_filing_notice(),
  } satisfies Record<XtxDetailOverflowItem['section'], () => string>;
  function describeKoa020Blocker(b: Koa020InputBlocker): string {
    switch (b.reason) {
      case 'asset-transfer-failed':
        return m.reports_xtx_asset_transfer_failed({ names: b.names.join('、') });
      case 'nonessential-unconfirmed':
        return m.reports_xtx_nonessential_unconfirmed();
      case 'transfer-koc020':
        return m.reports_xtx_transfer_koc020();
      case 'netting-statement':
        return m.reports_xtx_netting_statement();
      case 'payer-name-missing':
        return m.reports_xtx_occasional_payer_missing();
    }
  }
  function detailOverflowText(item: XtxDetailOverflowItem): string {
    const subject =
      item.amount === undefined
        ? item.label
        : item.label === ''
          ? formatJPY(item.amount)
          : `${item.label}（${formatJPY(item.amount)}）`;
    return `${item.formId} ${DETAIL_OVERFLOW_SECTION_LABEL[item.section]()}：${subject}`;
  }
  // testReiwa7：令和8年分の e-Tax 様式・モジュールが未提供のため、実機検証は
  // 令和7年分（NENBUN=7）で行う。.xtx のファイル構造は年分に依存しない（同一コード生成）。
  async function downloadXtx(testReiwa7 = false) {
    if (yearInvalid) {
      return;
    }
    // 年度切替直後は画面 $state（pl/monthly/bs）が旧年度値を保持しうるため、実行時に
    // 対象年度をその場再計算して .xtx を組み立てる（消費税側の processYear 方式と統一）
    const filingYear = year;
    let built: Awaited<ReturnType<typeof buildAll>>;
    try {
      built = await buildAll(filingYear, breakdownAxis);
    } catch (e) {
      // 画面を開いたあとに読めない明細が入ると集計が例外を投げる。原因の明細を示して止める
      const found = await findOversizedAmounts({ year: filingYear });
      if (found.total === 0) {
        throw e;
      }
      lockError = describeFoundAmounts(found);
      xtxOverflowWarning = '';
      xtxDetailOverflowWarning = '';
      return;
    }
    const { monthly, pl, bs } = built;
    if (!monthly || !pl || !bs) {
      lockError = m.reports_no_data_for_year({ year: filingYear });
      xtxOverflowWarning = '';
      xtxDetailOverflowWarning = '';
      return;
    }
    if (filingYear !== 2026) {
      lockError = m.reports_xtx_unsupported_year({ year: filingYear });
      xtxOverflowWarning = '';
      xtxDetailOverflowWarning = '';
      return;
    }
    const { filer, businessName, invoiceNumber, missing, invalid } = await loadFiler();
    if (invalid) {
      lockError = m.reports_xtx_filer_invalid();
      xtxOverflowWarning = '';
      xtxDetailOverflowWarning = '';
      return;
    }
    if (missing) {
      lockError = m.reports_xtx_filer_incomplete();
      xtxOverflowWarning = '';
      xtxDetailOverflowWarning = '';
      return;
    }
    const filingType = (await getSetting('filingType')) ?? 'blue';
    const aoiroDeductionKind = (await getSetting('aoiroDeductionKind')) ?? 'electronic';
    const cashBasisElection = (await getSetting('cashBasisElection')) ?? false;
    const fixedAssets = await db.fixedAssets.toArray();
    const exportYear = testReiwa7 ? 2025 : filingYear;
    const storedDeductions = await db.personalDeductions.get(filingYear);
    const blocker = await incomeXtxBlocker(filingYear, storedDeductions, fixedAssets);
    if (blocker !== '') {
      lockError = blocker;
      xtxOverflowWarning = '';
      xtxDetailOverflowWarning = '';
      return;
    }
    lockError = '';
    xtxOverflowWarning = '';
    xtxDetailOverflowWarning = '';
    const realEstatePl = ledger.realEstateIncomeEnabled
      ? await buildPL(filingYear, undefined, 'realEstate')
      : undefined;
    let xml: string;
    let xtxCtx: Parameters<typeof buildXtx2026>[0];
    try {
      // 少額特例の年合計上限の月割（措法28の2）に使う。年末の減価償却と同じ値を読む
      const businessDates = await loadEffectiveBusinessDates();
      const fixedAssetTransfer = await resolveFixedAssetTransfer(
        fixedAssets,
        filingYear,
        async () => businessDates,
      );
      const filingNotices = xtxFilingNoticesOf(
        storedDeductions?.filingNotices,
        realEstatePl !== undefined,
      );
      xtxCtx = {
        year: exportYear,
        dataYear: filingYear,
        businessName,
        invoiceNumber,
        monthly,
        pl,
        bs,
        filer,
        fixedAssets,
        filingType,
        aoiroDeductionKind,
        cashBasis: cashBasisElection,
        ...businessDates,
        fixedAssetTransfer,
        ...(realEstatePl ? { realEstatePl } : {}),
        ...(storedDeductions
          ? { personalDeductions: personalDeductionsToCtx(storedDeductions) }
          : {}),
        ...(filingNotices ? { filingNotices } : {}),
      };
      const inputBlocker = koa020InputBlocker(xtxCtx);
      if (inputBlocker) {
        lockError = describeKoa020Blocker(inputBlocker);
        return;
      }
      xml = buildXtx2026(xtxCtx);
    } catch (e) {
      if (e instanceof BsExtraAccountOverflowError) {
        lockError = m.reports_xtx_bs_extra_overflow({
          list: e.accountNames.join('、'),
          assetMax: e.assetMax,
          liabilityEquityMax: e.liabilityEquityMax,
        });
        return;
      }
      if (e instanceof XtxFilingNoticeTextTooLongError) {
        lockError = m.reports_xtx_filing_notice_too_long({ tag: e.tag, max: e.max });
        return;
      }
      if (e instanceof XtxFilingNoticeTextMissingError) {
        lockError = m.reports_xtx_filing_notice_missing({ tag: e.tag });
        return;
      }
      lockError =
        e instanceof RealEstateIncomeInputMissingError
          ? m.reports_xtx_real_estate_input_missing()
          : describeStorageError(e);
      return;
    }
    const overflow = xtxAdditionalExpenseOverflow(xtxCtx);
    xtxOverflowWarning = [
      overflow.length > 0
        ? m.reports_xtx_additional_expense_overflow({
            list: overflow.map((o) => `${o.accountName}（${formatJPY(o.amount)}）`).join('、'),
          })
        : '',
      describeConversionBasisOverCost(fixedAssets),
    ]
      .filter((t) => t !== '')
      .join(' ');
    const allOverflow = xtxDetailOverflow(xtxCtx);
    const noticeOverflow = allOverflow.filter((o) => o.section === 'filingNotice');
    const detailOverflow = allOverflow.filter((o) => o.section !== 'filingNotice');
    xtxDetailOverflowWarning = [
      detailOverflow.length > 0
        ? m.reports_xtx_detail_overflow({
            list: detailOverflow.map(detailOverflowText).join('、'),
          })
        : '',
      noticeOverflow.length > 0
        ? m.reports_xtx_filing_notice_overflow({
            list: noticeOverflow.map(detailOverflowText).join('、'),
          })
        : '',
    ]
      .filter((t) => t !== '')
      .join(' ');
    await saveTextFile(xml, `aoiko-${exportYear}.xtx`, 'application/xml');
  }
  function xtxNoticePart(
    part: StoredFilingNotices | undefined,
    withdrawalYear?: number,
  ): XtxFilingNotices | undefined {
    const apps = part?.methodApplications ?? [];
    if (part?.closureDate === undefined && apps.length === 0 && withdrawalYear === undefined) {
      return undefined;
    }
    return {
      ...(part?.closureDate !== undefined ? { closureDate: part.closureDate } : {}),
      ...(withdrawalYear !== undefined ? { blueReturnWithdrawalYear: withdrawalYear } : {}),
      methodApplications: apps,
    };
  }
  // 青色申告の取りやめは人単位で、事業用の様式に載せる。不動産所得用の様式も出すときはそちらにも載せる
  function xtxFilingNoticesOf(
    stored: PersonalDeductionInput['filingNotices'],
    realEstateEmitted: boolean,
  ): Parameters<typeof buildXtx2026>[0]['filingNotices'] {
    const business = xtxNoticePart(stored?.business, stored?.blueReturnWithdrawalYear);
    const realEstate = xtxNoticePart(
      stored?.realEstate,
      realEstateEmitted ? stored?.blueReturnWithdrawalYear : undefined,
    );
    if (!business && !realEstate) {
      return undefined;
    }
    return { ...(business ? { business } : {}), ...(realEstate ? { realEstate } : {}) };
  }
  async function downloadXml(xml: string, filename: string): Promise<void> {
    await saveTextFile(xml, filename, 'application/xml');
  }
  // 2割特例（消費税）の .xtx を出力する。SHA020(簡易課税用の様式を流用)＋付表6。
  // 2割特例は確定申告書への付記で適用する制度（28年改正法附則51の2③）のため中間申告（仮決算）非対応。
  async function downloadConsumptionTaxXtx() {
    if (yearInvalid) {
      return;
    }
    if (!isTwoWariEligibleYear(year, await loadWariEligibilityInputs())) {
      consumptionTaxXtxError = m.reports_consumption_tax_xtx_unsupported_year({ year });
      return;
    }
    if (interimPaidInvalid) {
      consumptionTaxXtxError = interimPaidError;
      return;
    }
    const { filer, businessName, missing, invalid } = await loadFiler();
    if (invalid) {
      consumptionTaxXtxError = m.reports_xtx_filer_invalid();
      return;
    }
    if (missing) {
      consumptionTaxXtxError = m.reports_xtx_filer_incomplete();
      return;
    }
    const blocker = await xtxBlocker(year, 'consumption');
    if (blocker !== '') {
      consumptionTaxXtxError = blocker;
      return;
    }
    if (
      isAmountInputInvalid(wariSalesReturnTax78Input) ||
      isAmountInputInvalid(wariSalesReturnTax624Input) ||
      wariSpecifiedSmallAssetTransfers.some((t) => isAmountInputInvalid(t.netTax))
    ) {
      consumptionTaxXtxError = m.common_amount_invalid();
      return;
    }
    consumptionTaxXtxError = '';
    const processed = await processYear(year);
    const unsupported = processed.foodRateLines + processed.unsupportedRateLines;
    if (unsupported > 0) {
      consumptionTaxXtxError = m.reports_consumption_xtx_unsupported_rate({ count: unsupported });
      return;
    }
    const adjustments = await loadWariBaseAdjustments(year);
    let xml: string;
    try {
      xml = buildTwoWariXtx({
        year,
        businessName,
        filer,
        taxableBase10: processed.taxableBase10,
        taxableBase8: processed.taxableBase8,
        badDebtTax10: processed.badDebtTax10,
        badDebtTax8: processed.badDebtTax8,
        badDebtRecoveryTax10: processed.badDebtRecoveryTax10,
        badDebtRecoveryTax8: processed.badDebtRecoveryTax8,
        ...(adjustments.salesReturnTax78 ? { salesReturnTax78: adjustments.salesReturnTax78 } : {}),
        ...(adjustments.salesReturnTax624
          ? { salesReturnTax624: adjustments.salesReturnTax624 }
          : {}),
        interimPaidNational: safeDecimal(interimPaidNationalInput),
        interimPaidLocal: safeDecimal(interimPaidLocalInput),
      });
    } catch (e) {
      consumptionTaxXtxError = describeStorageError(e);
      return;
    }
    await downloadXml(xml, `aoiko-shohi-${year}.xtx`);
  }
  // 簡易課税（単一事業区分。印の付いた行があれば+第四種の兼業）の .xtx を出力する。SHA020＋付表4-3＋付表5-3。
  async function downloadSimplifiedXtx(period?: { start: string; end: string }) {
    if (yearInvalid) {
      return;
    }
    if (!isConsumptionXtxSupported(year, period)) {
      consumptionTaxXtxError = m.reports_consumption_xtx_unsupported_year();
      return;
    }
    if (period === undefined && interimPaidInvalid) {
      consumptionTaxXtxError = interimPaidError;
      return;
    }
    const { filer, businessName, missing, invalid } = await loadFiler();
    if (invalid) {
      consumptionTaxXtxError = m.reports_xtx_filer_invalid();
      return;
    }
    if (missing) {
      consumptionTaxXtxError = m.reports_xtx_filer_incomplete();
      return;
    }
    const blocker = await xtxBlocker(year, 'consumption');
    if (blocker !== '') {
      consumptionTaxXtxError = blocker;
      return;
    }
    consumptionTaxXtxError = '';
    const processed = await processYear(year, period);
    const unsupported = processed.foodRateLines + processed.unsupportedRateLines;
    if (unsupported > 0) {
      consumptionTaxXtxError = m.reports_consumption_xtx_unsupported_rate({ count: unsupported });
      return;
    }
    let xml: string;
    try {
      xml = buildSimplifiedXtx({
        year,
        businessName,
        filer,
        taxableBase10: processed.taxableBase10,
        taxableBase8: processed.taxableBase8,
        category: simplifiedCategory,
        deemedInputRate: deemedInputRate(simplifiedCategory),
        badDebtTax10: processed.badDebtTax10,
        badDebtTax8: processed.badDebtTax8,
        badDebtRecoveryTax10: processed.badDebtRecoveryTax10,
        badDebtRecoveryTax8: processed.badDebtRecoveryTax8,
        markedTransferBase10: processed.markedTransferBase10,
        markedTransferBase8: processed.markedTransferBase8,
        ...(period
          ? { interimPeriod: period }
          : {
              interimPaidNational: safeDecimal(interimPaidNationalInput),
              interimPaidLocal: safeDecimal(interimPaidLocalInput),
            }),
      });
    } catch (e) {
      consumptionTaxXtxError = describeStorageError(e);
      return;
    }
    await downloadXml(xml, `aoiko-shohi-${year}${period ? '-interim' : ''}.xtx`);
  }
  // 一般課税（本則）の .xtx を出力する。SHA010＋付表1-3＋付表2-3。
  async function downloadGeneralXtx(period?: { start: string; end: string }) {
    if (yearInvalid) {
      return;
    }
    if (!isConsumptionXtxSupported(year, period)) {
      consumptionTaxXtxError = m.reports_consumption_xtx_unsupported_year();
      return;
    }
    if (period === undefined && interimPaidInvalid) {
      consumptionTaxXtxError = interimPaidError;
      return;
    }
    const { filer, businessName, missing, invalid } = await loadFiler();
    if (invalid) {
      consumptionTaxXtxError = m.reports_xtx_filer_invalid();
      return;
    }
    if (missing) {
      consumptionTaxXtxError = m.reports_xtx_filer_incomplete();
      return;
    }
    const blocker = await xtxBlocker(year, 'consumption');
    if (blocker !== '') {
      consumptionTaxXtxError = blocker;
      return;
    }
    consumptionTaxXtxError = '';
    const processed = await processYear(year, period, {
      smallAmountSpecial: await loadSmallAmountSpecialInputs(),
    });
    const unsupported = processed.foodRateLines + processed.unsupportedRateLines;
    if (unsupported > 0) {
      consumptionTaxXtxError = m.reports_consumption_xtx_unsupported_rate({ count: unsupported });
      return;
    }
    const attributionMethod =
      (await getSetting('consumptionTaxAttributionMethod')) ?? 'proportional';
    let xml: string;
    try {
      xml = buildGeneralXtx({
        year,
        businessName,
        filer,
        taxableBase10: processed.taxableBase10,
        taxableBase8: processed.taxableBase8,
        input10: processed.input10,
        input8: processed.input8,
        exportExemptSalesBase: processed.exportExemptSalesBase,
        nonTaxableSalesBase: processed.nonTaxableSalesBase,
        inputCommon10: processed.inputCommon10,
        inputCommon8: processed.inputCommon8,
        inputNonTaxableOnly10: processed.inputNonTaxableOnly10,
        inputNonTaxableOnly8: processed.inputNonTaxableOnly8,
        importTax10: processed.importTax10,
        importTax8: processed.importTax8,
        reverseChargeBase: processed.reverseChargeBase,
        reverseChargeTax: processed.reverseChargeTax,
        reverseChargeCommonTax: processed.reverseChargeCommonTax,
        reverseChargeNonTaxableOnlyTax: processed.reverseChargeNonTaxableOnlyTax,
        attributionMethod,
        badDebtTax10: processed.badDebtTax10,
        badDebtTax8: processed.badDebtTax8,
        badDebtRecoveryTax10: processed.badDebtRecoveryTax10,
        badDebtRecoveryTax8: processed.badDebtRecoveryTax8,
        ...(period
          ? { interimPeriod: period }
          : {
              interimPaidNational: safeDecimal(interimPaidNationalInput),
              interimPaidLocal: safeDecimal(interimPaidLocalInput),
            }),
      });
    } catch (e) {
      consumptionTaxXtxError = describeStorageError(e);
      return;
    }
    await downloadXml(xml, `aoiko-shohi-${year}${period ? '-interim' : ''}.xtx`);
  }
  // 月別売上のバー高さ計算用、月内の最大売上を取る
  function maxSales(rep: MonthlyReport | null) {
    if (!rep) {
      return D(0);
    }
    return rep.months.reduce((mx, x) => (mx.greaterThan(x.sales) ? mx : D(x.sales)), D(0));
  }
  const monthlyMax = $derived(maxSales(monthly));

  function barWidth(value: string): string {
    if (monthlyMax.isZero()) {
      return '0%';
    }
    const pct = D(value).dividedBy(monthlyMax).times(100).toNumber();
    return `${Math.min(100, Math.max(0, pct))}%`;
  }
</script>

<div id="reports-page" class="space-y-8">
  <header class="flex items-end justify-between">
    <div>
      <h2 class="text-2xl font-bold">{m.reports_title()}</h2>
      <p class="text-xs text-muted-foreground">{m.reports_subtitle()}</p>
    </div>
    <label class="block">
      <span class="text-xs text-muted-foreground">{m.journal_list_filter_year()}</span>
      <input
        type="number"
        name="reportNen"
        autocomplete="off"
        value={year}
        oninput={assignInputNumberOrEmpty((v) => {
          yearInvalid = !isProcessingYear(v);
          if (isProcessingYear(v)) {
            year = v;
          }
        })}
        min={PROCESSING_YEAR_MIN}
        max={PROCESSING_YEAR_MAX}
        step="1"
        class="mt-1 w-24 px-3 py-2 bg-background border rounded text-foreground tabular-nums"
      />
      {#if yearInvalid}
        <span class="block mt-1 text-xs text-destructive">
          {m.common_integer_invalid(YEAR_RANGE)}
        </span>
      {/if}
    </label>
  </header>

  {#if lockError}
    <div
      class="border border-destructive bg-destructive/10 text-destructive rounded-lg px-4 py-2 text-sm"
    >
      {lockError}
    </div>
  {/if}

  {#if xtxOverflowWarning}
    <div class="border border-amber-500 rounded-lg px-4 py-2 text-sm text-warning">
      {xtxOverflowWarning}
    </div>
  {/if}
  {#if xtxDetailOverflowWarning}
    <div class="border border-amber-500 rounded-lg px-4 py-2 text-sm text-warning">
      {xtxDetailOverflowWarning}
    </div>
  {/if}

  {#if lockNotice}
    <div class="border border-amber-500 rounded-lg px-4 py-2 text-sm text-warning">
      {lockNotice}
    </div>
  {/if}

  {#if reportsError}
    <div
      class="border border-destructive bg-destructive/10 text-destructive rounded-lg px-4 py-2 text-sm"
    >
      {m.reports_load_error({ message: reportsError })}
    </div>
  {/if}
  {#if storedUnreadable}
    <div
      class="border border-destructive bg-destructive/10 text-foreground rounded-lg px-4 py-2 text-sm space-y-1"
      role="alert"
    >
      <p>{m.reports_stored_unreadable()}</p>
      {#if storedUnreadable.found.total > 0}
        <p>{describeFoundAmounts(storedUnreadable.found)}</p>
      {/if}
      {#if storedUnreadable.invalid.length > 0}
        <p>{new InvalidStoredValuesError(storedUnreadable.invalid).message}</p>
      {/if}
    </div>
  {/if}
  {#if oversizedAmounts && oversizedAmounts.year === year && oversizedAmounts.found.total > 0 && !storedUnreadable}
    <div
      class="border border-destructive bg-destructive/10 text-foreground rounded-lg px-4 py-2 text-sm"
      role="alert"
    >
      {describeFoundAmounts(oversizedAmounts.found)}
    </div>
  {/if}

  {#if pl}
    <section class="bg-card text-card-foreground rounded-2xl p-8 space-y-4 shadow-sm">
      <header class="flex items-center justify-between">
        <h3 class="text-lg font-semibold">{m.reports_overview_title({ year })}</h3>
        <div class="flex items-center gap-3">
          {#if locked}
            <span class="text-xs px-2 py-1 rounded bg-primary/10 text-primary">
              {m.reports_filed_badge()}
            </span>
            <button
              type="button"
              onclick={() => (confirmingUnlock = true)}
              disabled={yearInvalid}
              class="text-xs text-muted-foreground hover:text-destructive disabled:opacity-50"
            >
              {m.reports_unlock_button()}
            </button>
          {:else}
            <button
              type="button"
              onclick={askLock}
              disabled={yearInvalid}
              class="text-xs px-3 py-1 border rounded hover:bg-accent disabled:opacity-50"
            >
              {m.reports_lock_button()}
            </button>
          {/if}
          {#if yearInvalid}
            <span class="text-xs text-destructive">{m.common_integer_invalid(YEAR_RANGE)}</span>
          {/if}
        </div>
      </header>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 text-sm">
        <div>
          <div class="text-xs text-muted-foreground mb-1">{m.home_overview_revenue()}</div>
          <div class="text-2xl font-bold tabular-nums">{formatJPY(pl.totalRevenue)}</div>
        </div>
        <div>
          <div class="text-xs text-muted-foreground mb-1">{m.home_overview_expense()}</div>
          <div class="text-2xl font-bold tabular-nums">{formatJPY(pl.totalExpense)}</div>
        </div>
        <div>
          <div class="text-xs text-muted-foreground mb-1">
            {m.reports_overview_income()}{hasRealEstate
              ? m.reports_net_income_scope_business()
              : ''}
          </div>
          <div
            class={[
              'text-2xl font-bold tabular-nums',
              { 'text-destructive': D(pl.netIncome).isNegative() },
            ]}
          >
            {formatJPY(pl.netIncome)}
          </div>
        </div>
        <div>
          <div class="text-xs text-muted-foreground mb-1">{m.reports_overview_entries()}</div>
          <div class="text-2xl font-bold tabular-nums">{pl.entryCount}</div>
        </div>
      </div>
    </section>
  {/if}

  {#if monthly}
    <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-4 shadow-sm">
      <header class="flex items-baseline justify-between">
        <h3 class="text-lg font-semibold">{m.reports_monthly_title()}</h3>
        <span class="text-xs text-muted-foreground tabular-nums">
          {m.reports_monthly_annual({ amount: formatJPY(monthly.totalSales) })}
        </span>
      </header>
      <ul class="space-y-1">
        {#each monthly.months as mo (mo.month)}
          <li class="grid grid-cols-[3rem_1fr_auto] gap-3 items-center text-sm">
            <span class="text-muted-foreground tabular-nums">
              {m.reports_monthly_month({ m: mo.month })}
            </span>
            <div class="h-2 bg-background rounded overflow-hidden">
              <div
                class="h-full bg-primary/60 transition-all"
                style:width={barWidth(mo.sales)}
              ></div>
            </div>
            <span class="tabular-nums whitespace-nowrap text-right w-28">
              {formatJPY(mo.sales)}
            </span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if pl}
    <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-6 shadow-sm">
      <h3 class="text-lg font-semibold">{m.reports_pl_title()}</h3>

      <div>
        <h4 class="text-sm text-muted-foreground mb-2">{m.reports_pl_revenue()}</h4>
        {#if pl.revenue.length > 0}
          <ul class="space-y-1 text-sm">
            {#each pl.revenue as row (row.accountCode)}
              <li class="grid grid-cols-[auto_1fr_auto] gap-3 items-baseline">
                <span class="font-mono text-xs text-muted-foreground">{row.accountCode}</span>
                <span>{row.accountName}</span>
                <span class="tabular-nums whitespace-nowrap">{formatJPY(row.amount)}</span>
              </li>
            {/each}
          </ul>
          <div class="mt-2 pt-2 border-t border-border/50 flex justify-between text-sm font-medium">
            <span>{m.reports_pl_revenue_total()}</span>
            <span class="tabular-nums">{formatJPY(pl.totalRevenue)}</span>
          </div>
        {:else}
          <p class="text-sm text-muted-foreground">{m.reports_pl_no_entries()}</p>
        {/if}
      </div>

      <div>
        <h4 class="text-sm text-muted-foreground mb-2">{m.reports_pl_expense()}</h4>
        {#if pl.expense.length > 0}
          <ul class="space-y-1 text-sm">
            {#each pl.expense as row (row.accountCode)}
              <li class="grid grid-cols-[auto_1fr_auto] gap-3 items-baseline">
                <span class="font-mono text-xs text-muted-foreground">{row.accountCode}</span>
                <span>{row.accountName}</span>
                <span class="tabular-nums whitespace-nowrap">{formatJPY(row.amount)}</span>
              </li>
            {/each}
          </ul>
          <div class="mt-2 pt-2 border-t border-border/50 flex justify-between text-sm font-medium">
            <span>{m.reports_pl_expense_total()}</span>
            <span class="tabular-nums">{formatJPY(pl.totalExpense)}</span>
          </div>
        {:else}
          <p class="text-sm text-muted-foreground">{m.reports_pl_no_entries()}</p>
        {/if}
      </div>

      {#if inventoryValuation && inventoryValuation.items.length > 0}
        <div class="border rounded px-3 py-2 text-xs text-muted-foreground space-y-1">
          <p class="font-medium text-foreground">{m.reports_pl_inventory_suggestion_title()}</p>
          <p class="tabular-nums">
            {m.reports_pl_inventory_suggestion_total({
              amount: formatJPY(inventoryValuation.totalValue.toString()),
            })}
          </p>
          <p>{m.reports_pl_inventory_suggestion_hint()}</p>
        </div>
      {/if}
      {#if inventoryValuation && inventoryValuation.unreadable.length > 0}
        <div class="border border-destructive rounded px-3 py-2 text-xs space-y-1" role="alert">
          <p class="font-medium text-destructive">{m.reports_inventory_quantity_unreadable()}</p>
          <ul class="list-disc pl-4">
            {#each inventoryValuation.unreadable as u, i (i)}
              <li>{u.date} {u.description}</li>
            {/each}
          </ul>
        </div>
      {/if}

      <div class="pt-4 border-t border-border flex justify-between items-baseline">
        <span class="text-base font-semibold">
          {m.reports_pl_net_income_label()}{hasRealEstate
            ? m.reports_net_income_scope_business()
            : ''}
        </span>
        <span
          class={[
            'text-2xl font-bold tabular-nums',
            { 'text-destructive': D(pl.netIncome).isNegative() },
          ]}
        >
          {formatJPY(pl.netIncome)}
        </span>
      </div>
    </section>
  {/if}

  {#if bs && (bs.assets.length > 0 || bs.liabilities.length > 0 || bs.equity.length > 0)}
    <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-6 shadow-sm">
      <header class="flex items-baseline justify-between">
        <h3 class="text-lg font-semibold">{m.reports_bs_title()}</h3>
        <span class="text-xs text-muted-foreground tabular-nums">
          {m.reports_bs_asof({ date: bs.asOf })}
        </span>
      </header>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div>
          <h4 class="text-sm text-muted-foreground mb-2">{m.reports_bs_assets()}</h4>
          {#if bs.assets.length > 0}
            <ul class="space-y-1 text-sm">
              {#each bs.assets as r (r.accountCode)}
                <li class="grid grid-cols-[auto_1fr_auto] gap-3 items-baseline">
                  <span class="font-mono text-xs text-muted-foreground">{r.accountCode}</span>
                  <span>{r.accountName}</span>
                  <span class="tabular-nums whitespace-nowrap">{formatJPY(r.balance)}</span>
                </li>
              {/each}
            </ul>
            <div
              class="mt-2 pt-2 border-t border-border/50 flex justify-between text-sm font-medium"
            >
              <span>{m.reports_bs_assets_total()}</span>
              <span class="tabular-nums">{formatJPY(bs.totalAssets)}</span>
            </div>
          {:else}
            <p class="text-sm text-muted-foreground">{m.reports_pl_no_entries()}</p>
          {/if}
        </div>

        <div class="space-y-6">
          <div>
            <h4 class="text-sm text-muted-foreground mb-2">{m.reports_bs_liabilities()}</h4>
            {#if bs.liabilities.length > 0}
              <ul class="space-y-1 text-sm">
                {#each bs.liabilities as r (r.accountCode)}
                  <li class="grid grid-cols-[auto_1fr_auto] gap-3 items-baseline">
                    <span class="font-mono text-xs text-muted-foreground">{r.accountCode}</span>
                    <span>{r.accountName}</span>
                    <span class="tabular-nums whitespace-nowrap">{formatJPY(r.balance)}</span>
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="text-sm text-muted-foreground">{m.reports_pl_no_entries()}</p>
            {/if}
          </div>

          <div>
            <h4 class="text-sm text-muted-foreground mb-2">{m.reports_bs_equity()}</h4>
            <ul class="space-y-1 text-sm">
              {#each bs.equity as r (r.accountCode)}
                <li class="grid grid-cols-[auto_1fr_auto] gap-3 items-baseline">
                  <span class="font-mono text-xs text-muted-foreground">{r.accountCode}</span>
                  <span>{r.accountName}</span>
                  <span class="tabular-nums whitespace-nowrap">{formatJPY(r.balance)}</span>
                </li>
              {/each}
              <li class="grid grid-cols-[auto_1fr_auto] gap-3 items-baseline">
                <span class="font-mono text-xs text-muted-foreground">—</span>
                <span>
                  {m.reports_bs_net_income_row()}{hasRealEstate
                    ? m.reports_net_income_scope_whole()
                    : ''}
                </span>
                <span
                  class={[
                    'tabular-nums whitespace-nowrap',
                    { 'text-destructive': D(bs.netIncome).isNegative() },
                  ]}
                >
                  {formatJPY(bs.netIncome)}
                </span>
              </li>
            </ul>
          </div>

          <div class="pt-2 border-t border-border/50 flex justify-between text-sm font-medium">
            <span>{m.reports_bs_liab_equity_total()}</span>
            <span class="tabular-nums">{formatJPY(bs.totalLiabilitiesAndEquity)}</span>
          </div>
        </div>
      </div>

      {#if !bs.balanced}
        <div
          class="border border-destructive bg-destructive/10 text-destructive rounded px-3 py-2 text-xs"
        >
          {m.reports_bs_imbalance_warning({
            assets: formatJPY(bs.totalAssets),
            liabEquity: formatJPY(bs.totalLiabilitiesAndEquity),
          })}
        </div>
      {/if}
    </section>
  {/if}

  {#if pl && pl.entryCount === 0}
    <div class="bg-card text-card-foreground rounded-xl p-12 text-center shadow-sm">
      <p class="text-sm text-muted-foreground">
        {m.reports_empty({ year })}
      </p>
    </div>
  {/if}

  {#if monthlyPL && (monthlyPL.revenue.length > 0 || monthlyPL.expense.length > 0)}
    <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-4 shadow-sm">
      <header class="flex items-baseline justify-between">
        <h3 class="text-lg font-semibold">{m.reports_monthly_pl_title()}</h3>
        <span class="text-xs text-muted-foreground tabular-nums">
          {m.reports_monthly_pl_net_income({ amount: formatJPY(monthlyPL.netIncome) })}
        </span>
      </header>
      <ScrollX>
        <table class="w-full min-w-[960px] text-xs tabular-nums border-separate border-spacing-0">
          <thead>
            <tr class="text-muted-foreground [&>th]:border-b">
              <th class="text-left font-normal py-2 pr-2 sticky left-0 bg-card">
                {m.reports_monthly_pl_th_account()}
              </th>
              {#each Array(12) as _, i (i)}
                <th class="text-right font-normal px-2">
                  {m.reports_monthly_pl_th_month({ m: i + 1 })}
                </th>
              {/each}
              <th class="text-right font-medium px-2">{m.reports_monthly_pl_th_total()}</th>
            </tr>
          </thead>
          <tbody>
            {#if monthlyPL.revenue.length > 0}
              <tr class="text-muted-foreground bg-muted/30">
                <td class="py-1 pr-2 sticky left-0 bg-card">
                  {m.reports_monthly_pl_revenue_row()}
                </td>
                <td colspan="13"></td>
              </tr>
              {#each monthlyPL.revenue as row (row.accountCode)}
                <tr class="[&>td]:border-b [&>td]:border-border/40">
                  <td class="py-1 pr-2 sticky left-0 bg-card">{row.accountName}</td>
                  {#each row.monthly as v, i (i)}
                    <td class={['text-right px-2', { 'text-muted-foreground': v === '0' }]}>
                      {v === '0' ? '' : formatJPY(v)}
                    </td>
                  {/each}
                  <td class="text-right px-2 font-medium">{formatJPY(row.total)}</td>
                </tr>
              {/each}
              <tr class="[&>td]:border-b font-medium">
                <td class="py-1 pr-2 sticky left-0 bg-card">
                  {m.reports_monthly_pl_revenue_total()}
                </td>
                {#each monthlyPL.monthlyRevenueTotals as v, i (i)}
                  <td class={['text-right px-2', { 'text-muted-foreground': v === '0' }]}>
                    {v === '0' ? '' : formatJPY(v)}
                  </td>
                {/each}
                <td class="text-right px-2">{formatJPY(monthlyPL.totalRevenue)}</td>
              </tr>
            {/if}
            {#if monthlyPL.expense.length > 0}
              <tr class="text-muted-foreground bg-muted/30">
                <td class="py-1 pr-2 sticky left-0 bg-card">
                  {m.reports_monthly_pl_expense_row()}
                </td>
                <td colspan="13"></td>
              </tr>
              {#each monthlyPL.expense as row (row.accountCode)}
                <tr class="[&>td]:border-b [&>td]:border-border/40">
                  <td class="py-1 pr-2 sticky left-0 bg-card">{row.accountName}</td>
                  {#each row.monthly as v, i (i)}
                    <td class={['text-right px-2', { 'text-muted-foreground': v === '0' }]}>
                      {v === '0' ? '' : formatJPY(v)}
                    </td>
                  {/each}
                  <td class="text-right px-2 font-medium">{formatJPY(row.total)}</td>
                </tr>
              {/each}
              <tr class="[&>td]:border-b font-medium">
                <td class="py-1 pr-2 sticky left-0 bg-card">
                  {m.reports_monthly_pl_expense_total()}
                </td>
                {#each monthlyPL.monthlyExpenseTotals as v, i (i)}
                  <td class={['text-right px-2', { 'text-muted-foreground': v === '0' }]}>
                    {v === '0' ? '' : formatJPY(v)}
                  </td>
                {/each}
                <td class="text-right px-2">{formatJPY(monthlyPL.totalExpense)}</td>
              </tr>
            {/if}
            <tr class="font-semibold [&>td]:border-t-2">
              <td class="py-1 pr-2 sticky left-0 bg-card">
                {m.reports_monthly_pl_net_income_row()}
              </td>
              {#each monthlyPL.monthlyNetIncomes as v, i (i)}
                <td class={['text-right px-2', { 'text-destructive': D(v).isNegative() }]}>
                  {v === '0' ? '' : formatJPY(v)}
                </td>
              {/each}
              <td
                class={[
                  'text-right px-2',
                  { 'text-destructive': D(monthlyPL.netIncome).isNegative() },
                ]}
              >
                {formatJPY(monthlyPL.netIncome)}
              </td>
            </tr>
          </tbody>
        </table>
      </ScrollX>
    </section>
  {/if}

  {#if pl && (breakdownError || (breakdown && breakdown.groups.length > 0))}
    <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-4 shadow-sm">
      <header class="flex items-baseline justify-between">
        <h3 class="text-lg font-semibold">{m.reports_breakdown_title()}</h3>
        <div class="flex gap-1 text-xs">
          <button
            type="button"
            onclick={() => (breakdownAxis = 'vendor')}
            class={[
              'px-3 py-1 border rounded',
              {
                'bg-primary': breakdownAxis === 'vendor',
                'text-primary-foreground': breakdownAxis === 'vendor',
                'hover:bg-accent': breakdownAxis !== 'vendor',
              },
            ]}
          >
            {m.reports_breakdown_by_vendor()}
          </button>
          <button
            type="button"
            onclick={() => (breakdownAxis = 'subAccount')}
            class={[
              'px-3 py-1 border rounded',
              {
                'bg-primary': breakdownAxis === 'subAccount',
                'text-primary-foreground': breakdownAxis === 'subAccount',
                'hover:bg-accent': breakdownAxis !== 'subAccount',
              },
            ]}
          >
            {m.reports_breakdown_by_subaccount()}
          </button>
          <button
            type="button"
            onclick={() => (breakdownAxis = 'department')}
            class={[
              'px-3 py-1 border rounded',
              {
                'bg-primary': breakdownAxis === 'department',
                'text-primary-foreground': breakdownAxis === 'department',
                'hover:bg-accent': breakdownAxis !== 'department',
              },
            ]}
          >
            {m.reports_breakdown_by_department()}
          </button>
        </div>
      </header>
      {#if breakdownError}
        <div
          class="border border-destructive bg-destructive/10 text-destructive rounded-lg px-4 py-2 text-sm"
        >
          {m.reports_breakdown_load_error({ message: breakdownError })}
        </div>
      {:else if breakdown}
        <div class="space-y-4">
          {#each breakdown.groups as g (g.accountCode)}
            <div>
              <header
                class="flex items-baseline justify-between text-sm font-medium border-b pb-1 mb-1"
              >
                <span>
                  <span class="font-mono text-xs text-muted-foreground mr-2">
                    {g.accountCode}
                  </span>{g.accountName}
                </span>
                <span class="tabular-nums">{formatJPY(g.total)}</span>
              </header>
              <ul class="space-y-0.5 text-sm pl-4">
                {#each g.entries as e (e.key)}
                  <li class="grid grid-cols-[1fr_auto_auto] gap-3 items-baseline">
                    <span class={{ 'text-muted-foreground': !e.key }}>{e.label}</span>
                    <span class="text-xs text-muted-foreground tabular-nums">
                      {m.reports_breakdown_count({ n: e.count })}
                    </span>
                    <span class="tabular-nums whitespace-nowrap w-28 text-right">
                      {formatJPY(e.amount)}
                    </span>
                  </li>
                {/each}
              </ul>
            </div>
          {/each}
        </div>
      {/if}
    </section>
  {/if}

  <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-4 shadow-sm">
    <header class="flex items-baseline justify-between flex-wrap gap-2">
      <h3 class="text-lg font-semibold">{m.reports_trend_title()}</h3>
      <div class="flex flex-wrap items-end gap-2 text-xs">
        <label class="block">
          <span class="text-muted-foreground">{m.reports_trend_from()}</span>
          <input
            type="number"
            name="trendStartNen"
            autocomplete="off"
            value={trendStartYear}
            oninput={assignInputNumber((v) => (trendStartYear = v))}
            min="2020"
            max="2099"
            step="1"
            class="mt-1 w-24 h-7 px-2 bg-background border rounded text-foreground tabular-nums"
          />
        </label>
        <label class="block">
          <span class="text-muted-foreground">{m.reports_trend_to()}</span>
          <input
            type="number"
            name="trendEndNen"
            autocomplete="off"
            value={trendEndYear}
            oninput={assignInputNumber((v) => (trendEndYear = v))}
            min="2020"
            max="2099"
            step="1"
            class="mt-1 w-24 h-7 px-2 bg-background border rounded text-foreground tabular-nums"
          />
        </label>
        <button
          type="button"
          onclick={loadTrend}
          disabled={trendLoading}
          class="h-7 px-3 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
        >
          {trendLoading ? m.reports_trend_loading() : m.reports_trend_run()}
        </button>
      </div>
    </header>

    {#if trendError}
      <div
        class="border border-destructive bg-destructive/10 text-destructive rounded-lg px-3 py-2 text-sm"
      >
        {trendError}
      </div>
    {/if}

    {#if multiYearPL}
      <ScrollX>
        <table class="w-full min-w-[480px] text-sm">
          <thead>
            <tr class="text-xs text-muted-foreground">
              <th class="text-left font-normal px-3 py-2">{m.reports_trend_account()}</th>
              {#each multiYearPL.years as y (y)}
                <th class="text-right font-normal px-3 py-2 tabular-nums">{y}</th>
              {/each}
            </tr>
          </thead>
          <tbody>
            <tr class="text-xs text-muted-foreground border-t border-border/50">
              <td class="px-3 py-1 font-medium" colspan={multiYearPL.years.length + 1}>
                {m.reports_pl_revenue()}
              </td>
            </tr>
            {#each multiYearPL.revenue as row (row.accountCode)}
              <tr class="border-t border-border/50">
                <td class="px-3 py-1">
                  <span class="font-mono text-xs text-muted-foreground mr-2">
                    {row.accountCode}
                  </span>{row.accountName}
                </td>
                {#each row.amounts as a, i (i)}
                  <td class="px-3 py-1 text-right tabular-nums">{formatJPY(a)}</td>
                {/each}
              </tr>
            {/each}
            <tr class="border-t border-border/50 font-medium">
              <td class="px-3 py-1">{m.reports_pl_revenue_total()}</td>
              {#each multiYearPL.yearlyTotalRevenue as v, i (i)}
                <td class="px-3 py-1 text-right tabular-nums">{formatJPY(v)}</td>
              {/each}
            </tr>
            <tr class="text-xs text-muted-foreground border-t border-border/50">
              <td class="px-3 py-1 font-medium" colspan={multiYearPL.years.length + 1}>
                {m.reports_pl_expense()}
              </td>
            </tr>
            {#each multiYearPL.expense as row (row.accountCode)}
              <tr class="border-t border-border/50">
                <td class="px-3 py-1">
                  <span class="font-mono text-xs text-muted-foreground mr-2">
                    {row.accountCode}
                  </span>{row.accountName}
                </td>
                {#each row.amounts as a, i (i)}
                  <td class="px-3 py-1 text-right tabular-nums">{formatJPY(a)}</td>
                {/each}
              </tr>
            {/each}
            <tr class="border-t border-border/50 font-medium">
              <td class="px-3 py-1">{m.reports_pl_expense_total()}</td>
              {#each multiYearPL.yearlyTotalExpense as v, i (i)}
                <td class="px-3 py-1 text-right tabular-nums">{formatJPY(v)}</td>
              {/each}
            </tr>
            <tr class="border-t-2 border-border font-semibold">
              <td class="px-3 py-1">
                {m.reports_pl_net_income_label()}{hasRealEstate
                  ? m.reports_net_income_scope_business()
                  : ''}
              </td>
              {#each multiYearPL.yearlyNetIncome as v, i (i)}
                <td
                  class={[
                    'px-3 py-1 text-right tabular-nums',
                    { 'text-destructive': D(v).isNegative() },
                  ]}
                >
                  {formatJPY(v)}
                </td>
              {/each}
            </tr>
          </tbody>
        </table>
      </ScrollX>
    {/if}

    {#if multiYearBS}
      <ScrollX class="pt-4 border-t border-border/50">
        <table class="w-full min-w-[480px] text-sm">
          <thead>
            <tr class="text-xs text-muted-foreground">
              <th class="text-left font-normal px-3 py-2">{m.reports_trend_account()}</th>
              {#each multiYearBS.years as y (y)}
                <th class="text-right font-normal px-3 py-2 tabular-nums">{y}</th>
              {/each}
            </tr>
          </thead>
          <tbody>
            <tr class="text-xs text-muted-foreground border-t border-border/50">
              <td class="px-3 py-1 font-medium" colspan={multiYearBS.years.length + 1}>
                {m.reports_bs_assets()}
              </td>
            </tr>
            {#each multiYearBS.assets as row (row.accountCode)}
              <tr class="border-t border-border/50">
                <td class="px-3 py-1">
                  <span class="font-mono text-xs text-muted-foreground mr-2">
                    {row.accountCode}
                  </span>{row.accountName}
                </td>
                {#each row.balances as b, i (i)}
                  <td class="px-3 py-1 text-right tabular-nums">{formatJPY(b)}</td>
                {/each}
              </tr>
            {/each}
            <tr class="border-t border-border/50 font-medium">
              <td class="px-3 py-1">{m.reports_bs_assets_total()}</td>
              {#each multiYearBS.yearlyTotalAssets as v, i (i)}
                <td class="px-3 py-1 text-right tabular-nums">{formatJPY(v)}</td>
              {/each}
            </tr>
          </tbody>
        </table>
      </ScrollX>
    {/if}
  </section>

  <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-4 shadow-sm">
    <h3 class="text-lg font-semibold">{m.reports_budget_title()}</h3>
    <ScrollX>
      <table class="w-full min-w-[840px] text-sm">
        <thead>
          <tr class="text-xs text-muted-foreground">
            <th class="text-left font-normal px-3 py-2">{m.reports_budget_month()}</th>
            <th class="text-right font-normal px-3 py-2">{m.reports_budget_revenue_budget()}</th>
            <th class="text-right font-normal px-3 py-2">{m.reports_budget_revenue_actual()}</th>
            <th class="text-right font-normal px-3 py-2">{m.reports_budget_revenue_diff()}</th>
            <th class="text-right font-normal px-3 py-2">{m.reports_budget_expense_budget()}</th>
            <th class="text-right font-normal px-3 py-2">{m.reports_budget_expense_actual()}</th>
            <th class="text-right font-normal px-3 py-2">{m.reports_budget_expense_diff()}</th>
          </tr>
        </thead>
        <tbody>
          {#each budgetDrafts as d, i (d.month)}
            {const actual = $derived(budgetVsActual?.months[i])}
            <tr class="border-t border-border/50">
              <td class="px-3 py-1 tabular-nums">
                {m.journal_list_filter_month_label({ m: d.month })}
              </td>
              <td class="px-3 py-1 text-right">
                <input
                  type="number"
                  name="budget-revenue-{d.month}"
                  autocomplete="off"
                  aria-label="{m.journal_list_filter_month_label({
                    m: d.month,
                  })} {m.reports_budget_revenue_budget()}"
                  value={d.revenueBudget}
                  oninput={(ev) => {
                    d.revenueBudget = ev.currentTarget.value;
                    d.revenueBadInput = ev.currentTarget.validity.badInput;
                  }}
                  min="0"
                  step="1"
                  class="w-28 px-2 py-1 bg-background border rounded text-foreground text-right tabular-nums"
                />
                {#if isNumberInputInvalid(d.revenueBudget, d.revenueBadInput)}
                  <p class="text-xs text-destructive text-left">
                    {numberInputError(d.revenueBudget, d.revenueBadInput)}
                  </p>
                {/if}
              </td>
              <td class="px-3 py-1 text-right tabular-nums">
                {formatJPY(actual?.revenueActual ?? '0')}
              </td>
              <td
                class={[
                  'px-3 py-1 text-right tabular-nums',
                  {
                    'text-destructive':
                      actual?.revenueDiff === '' || D(actual?.revenueDiff ?? '0').isNegative(),
                  },
                ]}
              >
                {actual?.revenueDiff === ''
                  ? m.common_stored_amount_unreadable()
                  : formatJPY(actual?.revenueDiff ?? '0')}
              </td>
              <td class="px-3 py-1 text-right">
                <input
                  type="number"
                  name="budget-keihi-{d.month}"
                  autocomplete="off"
                  aria-label="{m.journal_list_filter_month_label({
                    m: d.month,
                  })} {m.reports_budget_expense_budget()}"
                  value={d.expenseBudget}
                  oninput={(ev) => {
                    d.expenseBudget = ev.currentTarget.value;
                    d.expenseBadInput = ev.currentTarget.validity.badInput;
                  }}
                  min="0"
                  step="1"
                  class="w-28 px-2 py-1 bg-background border rounded text-foreground text-right tabular-nums"
                />
                {#if isNumberInputInvalid(d.expenseBudget, d.expenseBadInput)}
                  <p class="text-xs text-destructive text-left">
                    {numberInputError(d.expenseBudget, d.expenseBadInput)}
                  </p>
                {/if}
              </td>
              <td class="px-3 py-1 text-right tabular-nums">
                {formatJPY(actual?.expenseActual ?? '0')}
              </td>
              <td
                class={[
                  'px-3 py-1 text-right tabular-nums',
                  {
                    'text-destructive':
                      actual?.expenseDiff === '' || D(actual?.expenseDiff ?? '0').isPositive(),
                  },
                ]}
              >
                {actual?.expenseDiff === ''
                  ? m.common_stored_amount_unreadable()
                  : formatJPY(actual?.expenseDiff ?? '0')}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </ScrollX>
    <div class="flex justify-end">
      <button
        type="button"
        onclick={saveBudgets}
        disabled={budgetSaving}
        class="px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
      >
        {budgetSaved ? m.settings_basic_saved() : m.reports_budget_save()}
      </button>
    </div>
  </section>

  <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-4 shadow-sm">
    <h3 class="text-lg font-semibold">{m.reports_arap_title()}</h3>

    <form onsubmit={submitArApEntry} class="flex flex-wrap gap-2 items-end text-xs">
      <label class="block">
        <span class="text-muted-foreground">{m.reports_arap_type()}</span>
        <select
          name="arapType"
          bind:value={newArApType}
          class="mt-1 h-8 px-2 bg-background border rounded text-foreground"
        >
          <option value="receivable">{m.reports_arap_type_receivable()}</option>
          <option value="payable">{m.reports_arap_type_payable()}</option>
        </select>
      </label>
      <label class="block flex-1 min-w-40">
        <span class="text-muted-foreground">{m.reports_arap_description()}</span>
        <input
          type="text"
          name="arapDescription"
          autocomplete="off"
          bind:value={newArApDescription}
          required
          class="mt-1 w-full h-8 px-2 bg-background border rounded text-foreground"
        />
      </label>
      <label class="block">
        <span class="text-muted-foreground">{m.reports_arap_due_date()}</span>
        <input
          type="date"
          name="arapDueDate"
          autocomplete="off"
          bind:value={newArApDueDate}
          required
          class="mt-1 h-8 px-2 bg-background border rounded text-foreground tabular-nums supports-[-webkit-touch-callout:none]:appearance-none supports-[-webkit-touch-callout:none]:w-40 [&::-webkit-date-and-time-value]:text-left"
        />
      </label>
      <label class="block">
        <span class="text-muted-foreground">{m.reports_arap_amount()}</span>
        <input
          type="number"
          name="arapAmount"
          autocomplete="off"
          value={newArApAmount}
          oninput={assignInputString((v) => (newArApAmount = v))}
          min="0"
          step="1"
          required
          class="mt-1 w-28 h-8 px-2 bg-background border rounded text-foreground text-right tabular-nums"
        />
        {#if isAmountInputInvalid(newArApAmount)}
          <span class="block text-xs text-destructive">{amountInputError(newArApAmount)}</span>
        {/if}
      </label>
      <button
        type="submit"
        disabled={isAmountInputInvalid(newArApAmount)}
        class="h-8 px-3 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
      >
        {m.reports_arap_add()}
      </button>
    </form>

    {#if arApError}
      <div
        class="border border-destructive bg-destructive/10 text-destructive rounded-lg px-3 py-2 text-sm"
      >
        {arApError}
      </div>
    {/if}

    {#if arApEntries.length > 0}
      <ScrollX>
        <table class="w-full min-w-[720px] text-sm">
          <thead>
            <tr class="text-xs text-muted-foreground">
              <th class="text-left font-normal px-3 py-2">{m.reports_arap_type()}</th>
              <th class="text-left font-normal px-3 py-2">{m.reports_arap_description()}</th>
              <th class="text-left font-normal px-3 py-2">{m.reports_arap_due_date()}</th>
              <th class="text-right font-normal px-3 py-2">{m.reports_arap_amount()}</th>
              <th class="text-right font-normal px-3 py-2">{m.reports_arap_remaining()}</th>
              <th class="text-left font-normal px-3 py-2">{m.reports_arap_record_payment()}</th>
            </tr>
          </thead>
          <tbody>
            {#each arApEntries as e (e.id)}
              {const remaining = $derived(remainingBalance(e))}
              <tr class="border-t border-border/50">
                <td class="px-3 py-1">
                  {e.type === 'receivable'
                    ? m.reports_arap_type_receivable()
                    : m.reports_arap_type_payable()}
                </td>
                <td class="px-3 py-1">{arApDisplayDescription(e, arApVendorsById)}</td>
                <td class="px-3 py-1 tabular-nums whitespace-nowrap">{e.dueDate}</td>
                {#if remaining === undefined}
                  <td class="px-3 py-1 text-right text-xs text-destructive" colspan="2">
                    {m.common_stored_amount_unreadable()}
                  </td>
                {:else}
                  <td class="px-3 py-1 text-right tabular-nums">{formatJPY(e.originalAmount)}</td>
                  <td class="px-3 py-1 text-right tabular-nums">{formatRemaining(remaining)}</td>
                {/if}
                <td class="px-3 py-1">
                  {#if remaining?.isPositive() === true}
                    <div class="flex gap-1 print:hidden">
                      <input
                        type="number"
                        name="arap-payment-{e.id}"
                        autocomplete="off"
                        aria-label={m.reports_arap_payment_placeholder()}
                        value={paymentDrafts[e.id] ?? ''}
                        oninput={(ev) => {
                          paymentDrafts = {
                            ...paymentDrafts,
                            [e.id]: ev.currentTarget.value,
                          };
                          paymentBadInput = {
                            ...paymentBadInput,
                            [e.id]: ev.currentTarget.validity.badInput,
                          };
                        }}
                        min="0"
                        step="1"
                        placeholder={m.reports_arap_payment_placeholder()}
                        class="w-24 px-2 py-1 bg-background border rounded text-foreground text-right tabular-nums text-xs"
                      />
                      <button
                        type="button"
                        onclick={() => submitPayment(e.id)}
                        class="px-2 py-1 border rounded hover:bg-accent text-xs whitespace-nowrap"
                      >
                        {m.reports_arap_record_payment()}
                      </button>
                    </div>
                    {#if isPaymentInvalid(e.id)}
                      <p class="text-xs text-destructive">
                        {numberInputError(
                          paymentDrafts[e.id] ?? '',
                          paymentBadInput[e.id] === true,
                        )}
                      </p>
                    {/if}
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </ScrollX>
    {:else}
      <p class="text-sm text-muted-foreground">{m.reports_arap_empty()}</p>
    {/if}

    <div class="pt-4 border-t border-border/50 space-y-3">
      <h4 class="text-sm font-semibold">{m.reports_cashflow_title()}</h4>
      <div class="flex flex-wrap items-end gap-2 text-xs print:hidden">
        <label class="block">
          <span class="text-muted-foreground">{m.reports_cashflow_asof()}</span>
          <input
            type="date"
            name="cashFlowAsOfDate"
            autocomplete="off"
            bind:value={cashFlowAsOfDate}
            class="mt-1 h-8 px-2 bg-background border rounded text-foreground tabular-nums supports-[-webkit-touch-callout:none]:appearance-none supports-[-webkit-touch-callout:none]:w-40 [&::-webkit-date-and-time-value]:text-left"
          />
        </label>
        <label class="block">
          <span class="text-muted-foreground">{m.reports_cashflow_horizon()}</span>
          <input
            type="number"
            name="cashFlowHorizon"
            autocomplete="off"
            value={cashFlowHorizon}
            oninput={assignInputNumberOrEmpty((v) => (cashFlowHorizon = v))}
            min="1"
            max="24"
            step="1"
            class="mt-1 w-20 h-8 px-2 bg-background border rounded text-foreground tabular-nums"
          />
          {#if cashFlowHorizonMonths === undefined}
            <span class="block text-xs text-destructive">
              {m.common_integer_invalid(HORIZON_RANGE)}
            </span>
          {/if}
        </label>
        <button
          type="button"
          onclick={loadCashFlowForecast}
          disabled={cashFlowInputInvalid}
          class="h-8 px-3 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
        >
          {m.reports_cashflow_run()}
        </button>
      </div>

      {#if cashFlowError}
        <p class="text-xs text-destructive" role="alert">{cashFlowError}</p>
      {/if}
      {#if cashFlowForecastResult && cashFlowForecastResult.unreadableCount > 0}
        <p class="text-xs text-destructive">
          {m.reports_cashflow_unreadable({ count: cashFlowForecastResult.unreadableCount })}
        </p>
      {/if}
      {#if cashFlowForecastResult}
        <ScrollX>
          <table class="w-full min-w-[480px] text-sm">
            <thead>
              <tr class="text-xs text-muted-foreground">
                <th class="text-left font-normal px-3 py-2">{m.reports_cashflow_month()}</th>
                <th class="text-right font-normal px-3 py-2">{m.reports_cashflow_inflow()}</th>
                <th class="text-right font-normal px-3 py-2">{m.reports_cashflow_outflow()}</th>
                <th class="text-right font-normal px-3 py-2">{m.reports_cashflow_net()}</th>
              </tr>
            </thead>
            <tbody>
              {#each cashFlowForecastResult.months as mo (mo.yearMonth)}
                <tr class="border-t border-border/50">
                  <td class="px-3 py-1 tabular-nums">{mo.yearMonth}</td>
                  <td class="px-3 py-1 text-right tabular-nums">{formatJPY(mo.expectedInflow)}</td>
                  <td class="px-3 py-1 text-right tabular-nums">{formatJPY(mo.expectedOutflow)}</td>
                  <td
                    class={[
                      'px-3 py-1 text-right tabular-nums',
                      { 'text-destructive': D(mo.netChange).isNegative() },
                    ]}
                  >
                    {formatJPY(mo.netChange)}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </ScrollX>
      {/if}
    </div>
  </section>

  {#if amendment}
    {const a = $derived(amendment)}
    <section
      class={[
        'bg-card text-card-foreground rounded-2xl p-6 space-y-4 shadow-sm',
        { 'border-2': a.hasChange, 'border-amber-500': a.hasChange },
      ]}
    >
      <header class="flex items-baseline justify-between">
        <h3 class="text-lg font-semibold">{m.reports_amendment_title()}</h3>
        <span class="text-xs text-muted-foreground">
          {m.reports_amendment_filed_at({ date: toISODateLocal(new Date(a.filedAt)) })}
        </span>
      </header>
      {#if a.unreadable}
        <p class="text-sm text-destructive" role="alert">
          {m.common_stored_amount_unreadable()}
        </p>
      {:else if !a.hasChange}
        <p class="text-sm text-muted-foreground">
          {m.reports_amendment_no_change()}
        </p>
      {:else}
        <p class="text-sm text-warning">
          {m.reports_amendment_has_change()}
        </p>
        <div class="grid grid-cols-3 gap-4 text-sm tabular-nums border rounded p-3">
          <div>
            <div class="text-xs text-muted-foreground">{m.reports_amendment_revenue()}</div>
            <div>{m.reports_amendment_filed_value({ amount: formatJPY(a.filedTotalRevenue) })}</div>
            <div class="font-medium">
              {m.reports_amendment_current_value({ amount: formatJPY(a.currentTotalRevenue) })}
            </div>
          </div>
          <div>
            <div class="text-xs text-muted-foreground">{m.reports_amendment_expense()}</div>
            <div>{m.reports_amendment_filed_value({ amount: formatJPY(a.filedTotalExpense) })}</div>
            <div class="font-medium">
              {m.reports_amendment_current_value({ amount: formatJPY(a.currentTotalExpense) })}
            </div>
          </div>
          <div>
            <div class="text-xs text-muted-foreground">{m.reports_amendment_net_income()}</div>
            <div>{m.reports_amendment_filed_value({ amount: formatJPY(a.filedNetIncome) })}</div>
            <div class={['font-medium', { 'text-destructive': D(a.netIncomeDelta).isNegative() }]}>
              {m.reports_amendment_current_value_with_delta({
                amount: formatJPY(a.currentNetIncome),
                delta: formatJPY(a.netIncomeDelta),
              })}
            </div>
          </div>
        </div>
        <ol class="space-y-2 text-sm list-decimal list-inside pt-2">
          {#each amendmentChecklist() as item (item.key)}
            <li>
              <span class="font-medium">{checklistLabel(item.key, year)}</span>
              <p class="text-xs text-muted-foreground pl-5">{checklistDetail(item.key)}</p>
            </li>
          {/each}
        </ol>
      {/if}
    </section>
  {/if}

  {#if staleCarryover}
    <section
      class="bg-card text-card-foreground rounded-2xl p-6 space-y-2 shadow-sm border-2 border-amber-500"
    >
      <p class="text-sm text-warning">
        {m.reports_stale_carryover_warning({ year })}
      </p>
    </section>
  {/if}

  {#if consumptionTax && consumptionTax.length > 0}
    {const ct = $derived(consumptionTax)}
    {const cat = $derived(simplifiedCategory)}
    {const best = $derived(bestMethod(ct))}
    <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-4 shadow-sm">
      <header class="flex items-baseline justify-between">
        <h3 class="text-lg font-semibold">{m.reports_consumption_tax_title()}</h3>
      </header>
      {#if taxRegistration === 'tax-free'}
        <p class="text-sm text-muted-foreground">{m.reports_consumption_tax_tax_free()}</p>
      {/if}
      <p class="text-xs text-muted-foreground">
        {m.reports_consumption_tax_taxable_base({ amount: formatJPY(ct[0]?.taxableBase ?? '0') })}
      </p>
      <p class="text-xs text-muted-foreground">
        {m.reports_consumption_tax_sales_ratio({ percent: taxableSalesRatioPercent })}
        {#if !taxableSalesRatioFullDeduction}
          <span class="ml-1">{m.reports_consumption_tax_sales_ratio_partial()}</span>
        {/if}
      </p>
      {#if unsupportedRateLines > 0}
        <p class="text-sm font-medium text-destructive">
          {m.reports_consumption_unsupported_rate({ count: unsupportedRateLines })}
        </p>
      {/if}
      <ScrollX>
        <table class="w-full min-w-[720px] text-sm tabular-nums">
          <thead>
            <tr class="text-xs text-muted-foreground border-b">
              <th class="text-left font-normal py-2 pr-2">
                {m.reports_consumption_tax_th_method()}
              </th>
              <th class="text-right font-normal px-2">{m.reports_consumption_tax_th_output()}</th>
              <th class="text-right font-normal px-2">
                {m.reports_consumption_tax_th_input_raw()}
              </th>
              <th class="text-right font-normal px-2">{m.reports_consumption_tax_th_input()}</th>
              <th class="text-right font-medium px-2">{m.reports_consumption_tax_th_net()}</th>
              <th class="text-right font-medium px-2">{m.reports_consumption_tax_th_filing()}</th>
            </tr>
          </thead>
          <tbody>
            {#each ct as r (r.method)}
              <tr
                class={[
                  'border-b border-border/40',
                  { 'bg-primary': r.method === best, 'text-primary-foreground': r.method === best },
                ]}
              >
                <td class="py-2 pr-2">
                  {consumptionTaxMethodLabel(r, cat)}
                  {#if r.method === best}
                    <span class="ml-1 text-xs">{m.reports_consumption_tax_best()}</span>
                  {/if}
                </td>
                <td class="text-right px-2">{formatJPY(r.outputTax.total)}</td>
                <td
                  class={[
                    'text-right px-2 text-muted-foreground',
                    { 'text-primary-foreground': r.method === best },
                  ]}
                >
                  {r.method === 'general' ? formatJPY(r.inputTaxRaw.total) : '—'}
                </td>
                <td class="text-right px-2">{formatJPY(r.inputTax.total)}</td>
                <td class="text-right px-2 font-medium">{formatJPY(r.netTax.total)}</td>
                <td class="text-right px-2 font-medium">{formatJPY(r.filingRounded.total)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </ScrollX>
      <details class="text-xs text-muted-foreground">
        <summary class="cursor-pointer">
          {m.reports_consumption_tax_breakdown_national()} / {m.reports_consumption_tax_breakdown_local()}
        </summary>
        <ScrollX class="mt-2">
          <table class="w-full min-w-[720px] text-xs tabular-nums">
            <thead>
              <tr class="text-muted-foreground border-b">
                <th class="text-left font-normal py-1 pr-2">
                  {m.reports_consumption_tax_th_method()}
                </th>
                <th class="text-right font-normal px-2">
                  {m.reports_consumption_tax_breakdown_national()}（{m.reports_consumption_tax_th_net()}）
                </th>
                <th class="text-right font-normal px-2">
                  {m.reports_consumption_tax_breakdown_local()}（{m.reports_consumption_tax_th_net()}）
                </th>
                <th class="text-right font-normal px-2">
                  {m.reports_consumption_tax_breakdown_national()}（{m.reports_consumption_tax_th_filing()}）
                </th>
                <th class="text-right font-normal px-2">
                  {m.reports_consumption_tax_breakdown_local()}（{m.reports_consumption_tax_th_filing()}）
                </th>
              </tr>
            </thead>
            <tbody>
              {#each ct as r (`bd-${r.method}`)}
                <tr class="border-b border-border/30">
                  <td class="py-1 pr-2">{consumptionTaxMethodLabel(r, cat)}</td>
                  <td class="text-right px-2">{formatJPY(r.netTax.national)}</td>
                  <td class="text-right px-2">{formatJPY(r.netTax.local)}</td>
                  <td class="text-right px-2">{formatJPY(r.filingRounded.national)}</td>
                  <td class="text-right px-2">{formatJPY(r.filingRounded.local)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </ScrollX>
      </details>
      <p class="text-xs text-muted-foreground border-t pt-2">
        {m.reports_consumption_tax_caveat()}
      </p>
      <p class="text-xs text-muted-foreground">
        {m.reports_consumption_tax_filing_caveat()}
      </p>
      <p class="text-xs text-muted-foreground">
        {m.reports_consumption_tax_settings_link()}
      </p>
      <div class="border-t pt-3 space-y-2">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label class="text-xs text-muted-foreground">
            {m.reports_interim_paid_national_label()}
            <input
              type="text"
              name="interimPaidNational"
              autocomplete="off"
              inputmode="numeric"
              bind:value={interimPaidNationalInput}
              placeholder="0"
              class="mt-1 w-full border rounded px-2 py-1 text-sm"
            />
            {#if isAmountInputInvalid(interimPaidNationalInput)}
              <span class="block text-xs text-destructive">
                {amountInputError(interimPaidNationalInput)}
              </span>
            {/if}
          </label>
          <label class="text-xs text-muted-foreground">
            {m.reports_interim_paid_local_label()}
            <input
              type="text"
              name="interimPaidLocal"
              autocomplete="off"
              inputmode="numeric"
              bind:value={interimPaidLocalInput}
              placeholder="0"
              class="mt-1 w-full border rounded px-2 py-1 text-sm"
            />
            {#if isAmountInputInvalid(interimPaidLocalInput)}
              <span class="block text-xs text-destructive">
                {amountInputError(interimPaidLocalInput)}
              </span>
            {/if}
          </label>
        </div>
        <p class="text-xs text-muted-foreground">{m.reports_interim_paid_hint()}</p>
        {#if ct.some((r) => r.method === 'two-wari' || r.method === 'three-wari')}
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label class="text-xs text-muted-foreground">
              {m.reports_wari_sales_return_tax_78()}
              <input
                type="text"
                name="wariSalesReturnTax78"
                autocomplete="off"
                inputmode="numeric"
                disabled={!wariReady}
                bind:value={wariSalesReturnTax78Input}
                onfocus={(e) => trackFocus('wariSalesReturnTax78', e.currentTarget)}
                oninput={(e) => trackAmountInput('wariSalesReturnTax78', e.currentTarget)}
                onchange={(e) => commitAmount('wariSalesReturnTax78', e.currentTarget)}
                placeholder="0"
                class="mt-1 w-full border rounded px-2 py-1 text-sm"
              />
              {#if isWariFieldBlocked('wariSalesReturnTax78', wariSalesReturnTax78Input)}
                <span class="block text-xs text-destructive">
                  {wariFieldError(wariSalesReturnTax78Input)}
                </span>
              {/if}
            </label>
            <label class="text-xs text-muted-foreground">
              {m.reports_wari_sales_return_tax_624()}
              <input
                type="text"
                name="wariSalesReturnTax624"
                autocomplete="off"
                inputmode="numeric"
                disabled={!wariReady}
                bind:value={wariSalesReturnTax624Input}
                onfocus={(e) => trackFocus('wariSalesReturnTax624', e.currentTarget)}
                oninput={(e) => trackAmountInput('wariSalesReturnTax624', e.currentTarget)}
                onchange={(e) => commitAmount('wariSalesReturnTax624', e.currentTarget)}
                placeholder="0"
                class="mt-1 w-full border rounded px-2 py-1 text-sm"
              />
              {#if isWariFieldBlocked('wariSalesReturnTax624', wariSalesReturnTax624Input)}
                <span class="block text-xs text-destructive">
                  {wariFieldError(wariSalesReturnTax624Input)}
                </span>
              {/if}
            </label>
          </div>
          <p class="text-xs text-muted-foreground">{m.reports_wari_sales_return_tax_hint()}</p>
          <div class="space-y-1">
            <p class="text-xs text-muted-foreground">
              {m.reports_wari_specified_small_asset_transfers()}
            </p>
            <p class="text-xs text-muted-foreground">
              {m.reports_wari_specified_small_asset_transfers_hint()}
            </p>
            {#each wariSpecifiedSmallAssetTransfers as transfer, i}
              <div
                class="grid grid-cols-[minmax(8.5rem,1fr)_auto_minmax(0,1fr)_auto] gap-1 items-end"
              >
                <input
                  type="date"
                  name="wariTransfer-date-{i}"
                  autocomplete="off"
                  aria-label="{m.reports_wari_specified_small_asset_transfers()} {m.journal_th_date()}"
                  bind:value={transfer.date}
                  onfocus={(e) => trackFocus(`date-${i}`, e.currentTarget)}
                  oninput={(e) => trackInput(`date-${i}`, e.currentTarget)}
                  onchange={(e) =>
                    commitPending(`date-${i}`, e.currentTarget, saveWariBaseAdjustments)}
                  class="w-full min-w-0 border rounded px-2 py-1 text-sm supports-[-webkit-touch-callout:none]:appearance-none [&::-webkit-date-and-time-value]:text-left"
                />
                <select
                  name="wariTransfer-rate-{i}"
                  aria-label="{m.reports_wari_specified_small_asset_transfers()} {m.order_th_tax_rate()}"
                  bind:value={transfer.rate}
                  onchange={saveWariBaseAdjustments}
                  class="border rounded px-2 py-1 text-sm"
                >
                  <option value={0.1}>10%</option>
                  <option value={0.08}>8%</option>
                </select>
                <input
                  type="text"
                  name="wariTransfer-netTax-{i}"
                  autocomplete="off"
                  aria-label="{m.reports_wari_specified_small_asset_transfers()} {m.reports_consumption_tax_breakdown_national()}"
                  inputmode="numeric"
                  bind:value={transfer.netTax}
                  onfocus={(e) => trackFocus(`netTax-${i}`, e.currentTarget)}
                  oninput={(e) => trackAmountInput(`netTax-${i}`, e.currentTarget)}
                  onchange={(e) => commitAmount(`netTax-${i}`, e.currentTarget)}
                  placeholder="0"
                  class="border rounded px-2 py-1 text-sm"
                />
                <button
                  type="button"
                  onclick={() => removeWariSpecifiedSmallAssetTransfer(i)}
                  class="px-2 py-1 border rounded text-xs hover:bg-accent"
                >
                  {m.income_deductions_dependent_remove()}
                </button>
                {#if isWariFieldBlocked(`netTax-${i}`, transfer.netTax)}
                  <p class="col-span-full text-xs text-destructive">
                    {wariFieldError(transfer.netTax)}
                  </p>
                {/if}
              </div>
            {/each}
            <button
              type="button"
              disabled={!wariReady}
              onclick={addWariSpecifiedSmallAssetTransfer}
              class="px-2 py-1 border rounded text-xs hover:bg-accent"
            >
              {m.settings_action_add()}
            </button>
          </div>
        {/if}
        {#if ct.some((r) => r.method === 'two-wari')}
          <p class="text-xs text-muted-foreground">
            {m.reports_consumption_tax_xtx_two_wari_intro()}
          </p>
          <button
            type="button"
            disabled={yearInvalid}
            onclick={() => downloadConsumptionTaxXtx()}
            class="px-4 py-2 border rounded hover:bg-accent disabled:opacity-50"
          >
            {m.reports_consumption_tax_xtx_two_wari_download()}
          </button>
        {/if}
        <p class="text-xs text-muted-foreground">
          {m.reports_consumption_tax_xtx_simplified_intro()}
        </p>
        <button
          type="button"
          disabled={yearInvalid}
          onclick={() => downloadSimplifiedXtx()}
          class="px-4 py-2 border rounded hover:bg-accent disabled:opacity-50"
        >
          {m.reports_consumption_tax_xtx_simplified_download()}
        </button>
        <p class="text-xs text-muted-foreground">
          {m.reports_consumption_tax_xtx_general_intro()}
        </p>
        <button
          type="button"
          disabled={yearInvalid}
          onclick={() => downloadGeneralXtx()}
          class="px-4 py-2 border rounded hover:bg-accent disabled:opacity-50"
        >
          {m.reports_consumption_tax_xtx_general_download()}
        </button>
        {#if yearInvalid}
          <p class="text-xs text-destructive">{m.common_integer_invalid(YEAR_RANGE)}</p>
        {/if}
        {#if consumptionTaxXtxError}
          <p
            class="text-sm font-medium text-destructive border border-destructive rounded px-3 py-2 whitespace-pre-line"
          >
            {consumptionTaxXtxError}
          </p>
        {/if}
      </div>
    </section>

    <section class="bg-card text-card-foreground rounded-2xl p-6 space-y-4 shadow-sm">
      <header class="flex items-baseline justify-between">
        <h3 class="text-lg font-semibold">{m.reports_interim_title()}</h3>
      </header>
      <p class="text-xs text-muted-foreground">{m.reports_interim_intro()}</p>
      <label class="block text-xs text-muted-foreground">
        {m.reports_interim_prior_year_label({ year: year - 1 })}
        <input
          type="text"
          name="interimPriorNenAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={priorYearAmountInput}
          placeholder="0"
          class="mt-1 w-full border rounded px-2 py-1 text-sm"
        />
        {#if isAmountInputInvalid(priorYearAmountInput)}
          <span class="block text-xs text-destructive">
            {amountInputError(priorYearAmountInput)}
          </span>
        {/if}
      </label>
      <label class="block text-xs text-muted-foreground">
        {m.reports_interim_prior_period_months()}
        <input
          type="text"
          name="interimPriorPeriodMonths"
          autocomplete="off"
          inputmode="numeric"
          disabled={!monthsReady}
          bind:value={interimPriorPeriodMonthsInput}
          onfocus={(e) => trackFocus('months', e.currentTarget)}
          oninput={(e) => trackCheckedInput('months', e.currentTarget, isMonthsInputInvalid)}
          onchange={(e) => commitMonths(e.currentTarget)}
          placeholder="12"
          class="mt-1 w-full border rounded px-2 py-1 text-sm"
        />
        {#if isMonthsInputInvalid(interimPriorPeriodMonthsInput)}
          <span class="block text-xs text-destructive">
            {m.reports_interim_prior_period_months_invalid()}
          </span>
        {/if}
      </label>
      {#if interimObligation === null}
        <p class="text-sm text-muted-foreground">{m.reports_interim_inputs_invalid()}</p>
      {:else if interimObligation.installmentCount === 0}
        <p class="text-sm text-muted-foreground">{m.reports_interim_no_obligation()}</p>
      {:else}
        <p class="text-sm">
          {m.reports_interim_installment_count({ n: interimObligation.installmentCount })}
        </p>
        <ScrollX>
          <table class="w-full text-sm tabular-nums">
            <thead>
              <tr class="text-xs text-muted-foreground border-b">
                <th class="text-left font-normal py-2 pr-2">{m.reports_interim_th_period()}</th>
                <th class="text-left font-normal px-2">{m.reports_interim_th_due()}</th>
                <th class="text-right font-normal px-2">{m.reports_interim_th_amount()}</th>
              </tr>
            </thead>
            <tbody>
              {#each interimObligation.installments as inst (inst.start)}
                <tr class="border-b border-border/40">
                  <td class="py-2 pr-2">{inst.start} 〜 {inst.end}</td>
                  <td class="px-2">{inst.dueDate}</td>
                  <td class="text-right px-2">{formatJPY(inst.amount.total)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </ScrollX>
        <p class="text-xs text-muted-foreground">{m.reports_interim_yotei_note()}</p>
        <div class="border-t pt-3 space-y-2">
          <label class="block text-xs text-muted-foreground">
            {m.reports_interim_period_select_label()}
            <select
              name="interimInstallment"
              bind:value={selectedInstallmentIndex}
              class="mt-1 w-full border rounded px-2 py-1 text-sm"
            >
              {#each interimObligation.installments as inst, i (inst.start)}
                <option value={i}>
                  {inst.start} 〜 {inst.end}（{m.reports_interim_th_due()}
                  {inst.dueDate}）
                </option>
              {/each}
            </select>
          </label>
          <p class="text-xs text-muted-foreground">{m.reports_interim_kari_kessan_intro()}</p>
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={yearInvalid}
              onclick={() => downloadSimplifiedXtx(selectedInstallment)}
              class="px-4 py-2 border rounded hover:bg-accent disabled:opacity-50"
            >
              {m.reports_consumption_tax_xtx_simplified_download()}
            </button>
            <button
              type="button"
              disabled={yearInvalid}
              onclick={() => downloadGeneralXtx(selectedInstallment)}
              class="px-4 py-2 border rounded hover:bg-accent disabled:opacity-50"
            >
              {m.reports_consumption_tax_xtx_general_download()}
            </button>
          </div>
          {#if yearInvalid}
            <p class="text-xs text-destructive">{m.common_integer_invalid(YEAR_RANGE)}</p>
          {/if}
          {#if consumptionTaxXtxError}
            <p
              class="text-sm font-medium text-destructive border border-destructive rounded px-3 py-2 whitespace-pre-line"
            >
              {consumptionTaxXtxError}
            </p>
          {/if}
        </div>
      {/if}
    </section>
  {/if}

  {#if monthly && pl && bs && pl.entryCount > 0}
    <section class="bg-card text-card-foreground rounded-xl p-6 space-y-3 shadow-sm">
      <h3 class="text-lg font-semibold">{m.reports_xtx_title()}</h3>
      <p class="text-xs text-muted-foreground">
        {@html filingType === 'white'
          ? m.reports_xtx_intro_white_html()
          : m.reports_xtx_intro_html()}
      </p>
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={yearInvalid}
          onclick={() => downloadXtx(false)}
          class="px-4 py-2 border rounded hover:bg-accent disabled:opacity-50"
        >
          {m.reports_xtx_download()}
        </button>
        {#if import.meta.env.DEV}
          <button
            type="button"
            disabled={yearInvalid}
            onclick={() => downloadXtx(true)}
            class="px-4 py-2 border border-dashed rounded text-muted-foreground hover:bg-accent disabled:opacity-50"
            title={m.reports_xtx_download_reiwa7_hint()}
          >
            {m.reports_xtx_download_reiwa7()}
          </button>
        {/if}
      </div>
      {#if yearInvalid}
        <p class="text-xs text-destructive">{m.common_integer_invalid(YEAR_RANGE)}</p>
      {/if}
    </section>
  {/if}
</div>

<AlertDialog.Root bind:open={confirmingLock}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{m.reports_lock_confirm_title({ year })}</AlertDialog.Title>
      <AlertDialog.Description>
        {m.reports_lock_confirm_desc({ year })}
      </AlertDialog.Description>
    </AlertDialog.Header>
    {#if lockMethodOptions.length > 0}
      <label class="block text-sm">
        <span class="text-xs text-muted-foreground">{m.reports_lock_filed_method_label()}</span>
        <select
          name="lockMethod"
          bind:value={lockMethod}
          data-testid="lock-method-select"
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        >
          {#each lockMethodOptions as r (r.method)}
            <option value={r.method}>{consumptionTaxMethodLabel(r, simplifiedCategory)}</option>
          {/each}
        </select>
        <span class="mt-1 block text-xs text-muted-foreground">
          {m.reports_lock_filed_method_hint()}
        </span>
      </label>
    {/if}
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action onclick={lockYear}>{m.reports_lock_confirm_action()}</AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<AlertDialog.Root bind:open={confirmingUnlock}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{m.reports_unlock_confirm_title()}</AlertDialog.Title>
      <AlertDialog.Description>
        {m.reports_unlock_confirm_desc({ year })}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action
        onclick={unlock}
        class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
      >
        {m.reports_unlock_button()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
