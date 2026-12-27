<script lang="ts">
  import { onMount } from 'svelte';
  import { liveQuery } from 'dexie';
  import { router, link, clearUnsavedGuard, setUnsavedGuard } from '../router.svelte';
  import { ledger } from '../stores/ledger.svelte';
  import { m } from '../paraglide/messages';
  import { D, formatJPY, type Decimal } from '../lib/decimal';
  import {
    amountInputError,
    isAmountInputInvalid,
    isJournalAmountTooLarge,
    normalizeAmountInput,
    parseAmountInput,
  } from '../lib/amount-input';
  import { isValidIsoDate, todayISO } from '../lib/date';
  import { assignInputNumberOrEmpty, assignInputString } from '../lib/number-input';
  import { validateFixedAsset } from '../domain/fixed-asset-check';
  import { isSmallAssetEligible, smallAssetThreshold } from '../tax-schema/2026/limits';
  import { DEPRECIABLE_ASSET_ACCOUNTS } from '../tax-schema/2026/accounts';
  import {
    buildMissingOpeningAsset,
    computeConvertedAssetBasis,
    dismissInterruptedOpeningYear,
    dismissMissingOpeningAsset,
    generateOpeningEntries,
    isConvertedAssetLifeSupported,
    missingOpeningAssetBasis,
    OpeningRestoreAborted,
    previewInterruptedOpeningRestore,
    readOpeningRecoveryState,
    readOpeningYears,
    registerMissingOpeningAsset,
    replaceOpeningEntries,
    restoreInterruptedOpeningEntries,
    showDismissedInterruptedOpeningYears,
    type ExpenseAmortization,
    type MissingOpeningAsset,
    type OpeningCustomItem,
    type OpeningDateSettings,
    type OpeningRecoveryState,
    type OpeningRestorePreview,
    type OpeningSetupInput,
  } from '../domain/business-opening';
  import {
    hasConfirmedAssetEntries,
    InvalidBusinessDateError,
    readBusinessDateSources,
    selectEffectiveBusinessDates,
    type BusinessDateSelection,
    type BusinessDateSources,
  } from '../domain/depreciation';
  import {
    saveBusinessDateSettings,
    type BusinessDateField,
    type BusinessDateWrites,
  } from '../domain/business-date-settings';
  import {
    changedBusinessDateYears,
    draftBusinessDateSources,
    retiredBusinessDates,
  } from '../domain/business-date-edit';
  import type { StoredBusinessDate } from '../domain/stored-business-date';
  import BusinessDatesSummary from '../components/BusinessDatesSummary.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { getSetting } from '../lib/settings';
  import { describeStorageError } from '../lib/storage-error';
  import { filedYearGuard } from '../lib/filed-year-guard.svelte';
  import type { DepreciationMethod } from '../db/types';
  import type { FilingType } from '../tax-schema/2026/xtx';
  // 少額特例は青色申告限定（措法28の2）。
  let filingType = $state<FilingType>('blue');
  onMount(async () => {
    filingType = (await getSetting('filingType')) ?? 'blue';
  });
  type DateSourcesState =
    | { status: 'loading' }
    | { status: 'ready'; sources: BusinessDateSources }
    | { status: 'failed'; reason: string };
  let dateSources = $state.raw<DateSourcesState>({ status: 'loading' });
  $effect(() => {
    const sub = liveQuery(() => readBusinessDateSources()).subscribe({
      next: (sources) => {
        dateSources = { status: 'ready', sources };
      },
      error: (e: unknown) => {
        dateSources = { status: 'failed', reason: describeStorageError(e) };
      },
    });
    return () => sub.unsubscribe();
  });
  const NO_DATE_SOURCES: BusinessDateSources = {
    openingStartByYear: new Map(),
    invalidOpeningDates: [],
  };
  const storedDates = $derived(
    dateSources.status === 'ready' ? dateSources.sources : NO_DATE_SOURCES,
  );
  // 変えた欄だけ持つ。shown は変え始めたときに欄に出ていた値、base はそのときの保存済みの値
  interface DateEdit {
    value: string;
    shown: string;
    base: unknown;
  }
  let startEdit = $state.raw<DateEdit | null>(null);
  let closeEdit = $state.raw<DateEdit | null>(null);
  function shownStartDate(sources: BusinessDateSources): string {
    if (sources.settingStart?.valid === false) {
      return '';
    }
    const setting = selectEffectiveBusinessDates(sources).startSources.find(
      (s) => s.source === 'setting',
    );
    const latestYear = Math.max(...sources.openingStartByYear.keys());
    return setting?.date ?? sources.openingStartByYear.get(latestYear) ?? '';
  }
  const shownStart = $derived(shownStartDate(storedDates));
  const shownClose = $derived(
    storedDates.settingClose?.valid ? String(storedDates.settingClose.value) : '',
  );
  const businessStartDate = $derived(startEdit?.value ?? shownStart);
  // 少額特例の年合計上限の月割（措法28の2）に使う。未入力は廃業なし（全年扱い）。
  const businessCloseDate = $derived(closeEdit?.value ?? shownClose);
  function editStartDate(value: string): void {
    startEdit =
      startEdit === null
        ? { value, shown: shownStart, base: storedDates.settingStart?.value }
        : { ...startEdit, value };
    redoOfferYear = null;
    error = '';
    writeFailed = false;
  }
  function editCloseDate(value: string): void {
    closeEdit =
      closeEdit === null
        ? { value, shown: shownClose, base: storedDates.settingClose?.value }
        : { ...closeEdit, value };
    error = '';
    writeFailed = false;
  }

  interface ExpenseRow {
    name: string;
    amount: string;
  }
  let expenses = $state<ExpenseRow[]>([]);
  let expenseAmortization = $state<ExpenseAmortization>('immediate');
  let customAmortizationAmount = $state('');
  let expenseName = $state('');
  let expenseAmount = $state('');
  // 名前を入れたのに金額が空のまま追加しようとしたとき、黙って無視せず示す
  let expenseAddAttempted = $state(false);
  // 金額欄の入力に対する案内。空欄は追加を試みた後にだけ誤りとして示す
  function amountHint(raw: string, emptyIsError: boolean): string {
    if (normalizeAmountInput(raw) === '') {
      return emptyIsError ? m.common_amount_invalid() : '';
    }
    return amountInputError(raw);
  }
  const expenseAmountHint = $derived(
    amountHint(expenseAmount, expenseAddAttempted && expenseName.trim() !== ''),
  );
  function addExpense() {
    expenseAddAttempted = true;
    if (!expenseName.trim() || expenseAmountHint !== '') {
      return;
    }
    expenses.push({
      name: expenseName.trim(),
      amount: (parseAmountInput(expenseAmount) ?? D(0)).toFixed(),
    });
    expenseName = '';
    expenseAmount = '';
    expenseAddAttempted = false;
  }
  function removeExpense(i: number) {
    expenses.splice(i, 1);
  }
  const expenseTotal = $derived(expenses.reduce((sum, e) => sum.plus(D(e.amount || '0')), D(0)));

  interface ConvertedAssetRow {
    name: string;
    acquisitionDate: string;
    acquisitionCost: string;
    usefulLifeYears: number;
    accountCode: string;
    depreciationMethod: DepreciationMethod;
    applySmallAssetSpecial: boolean;
  }
  let convertedAssets = $state<ConvertedAssetRow[]>([]);
  let newAssetName = $state('');
  let newAssetAcqDate = $state('');
  let newAssetCost = $state('');
  let newAssetLife = $state<number | undefined>(4);
  let newAssetAccount = $state('1510');
  const newAssetCostError = $derived(amountInputError(newAssetCost));
  // 開業時に登録する資産も減価償却・.xtx の検査（validateFixedAsset）を通る形に限る
  const newAssetLifeError = $derived(
    validateFixedAsset({
      id: '',
      name: '',
      acquisitionDate: newAssetAcqDate,
      acquisitionCost: '0',
      usefulLifeYears: newAssetLife ?? Number.NaN,
      depreciationMethod: 'straight-line',
      accountCode: newAssetAccount,
    }).some((i) => i.kind === 'useful-life')
      ? m.fixed_asset_issue_useful_life()
      : newAssetLife !== undefined && !isConvertedAssetLifeSupported(newAssetLife)
        ? m.opening_asset_life_unsupported()
        : '',
  );

  const newAssetAcqDateError = $derived(
    isValidIsoDate(businessStartDate) &&
      isValidIsoDate(newAssetAcqDate) &&
      newAssetAcqDate > businessStartDate
      ? m.opening_asset_acquired_after_start({
          acquisitionDate: newAssetAcqDate,
          businessStartDate,
        })
      : '',
  );

  function addConvertedAsset() {
    const cost = parseAmountInput(newAssetCost);
    if (
      !newAssetName.trim() ||
      !newAssetAcqDate ||
      cost === undefined ||
      newAssetCostError !== '' ||
      newAssetLifeError !== '' ||
      newAssetAcqDateError !== '' ||
      newAssetLife === undefined
    ) {
      return;
    }
    convertedAssets.push({
      name: newAssetName.trim(),
      acquisitionDate: newAssetAcqDate,
      acquisitionCost: cost.toFixed(),
      usefulLifeYears: newAssetLife,
      accountCode: newAssetAccount,
      depreciationMethod: 'straight-line',
      applySmallAssetSpecial: false,
    });
    newAssetName = '';
    newAssetAcqDate = '';
    newAssetCost = '';
  }
  function removeConvertedAsset(i: number) {
    convertedAssets.splice(i, 1);
  }
  type AssetBasisResult =
    { basis: ReturnType<typeof computeConvertedAssetBasis> } | { error: string } | null;
  // 計算できない行を 0 円として数えると、上限の判定と作成の結果が食い違う
  function assetBasisResult(row: ConvertedAssetRow): AssetBasisResult {
    if (!row.acquisitionDate || !businessStartDate || !row.acquisitionCost) {
      return null;
    }
    try {
      return {
        basis: computeConvertedAssetBasis(
          row.acquisitionDate,
          businessStartDate,
          row.acquisitionCost,
          row.usefulLifeYears,
        ),
      };
    } catch (e) {
      return {
        error: m.fixed_asset_invalid({
          name: row.name,
          reasons: e instanceof Error ? e.message : String(e),
        }),
      };
    }
  }
  function assetBasis(row: ConvertedAssetRow) {
    const r = assetBasisResult(row);
    return r !== null && 'basis' in r ? r.basis : null;
  }
  const convertedAssetErrors = $derived(
    convertedAssets.flatMap((row) => {
      const r = assetBasisResult(row);
      return r !== null && 'error' in r ? [r.error] : [];
    }),
  );
  // 少額特例の適用の閾値は原始取得価額で判定する（所令135条：転用資産も所令126条の取得価額が基準）。
  // 30/40 万円閾値切替（令和8年改正、2026-04-01）は取得日で判定する（措法 28 の 2）
  function smallAssetEligibleByAcquisition(row: ConvertedAssetRow): boolean {
    if (!row.acquisitionDate || !row.acquisitionCost) {
      return false;
    }
    return isSmallAssetEligible(row.acquisitionDate, row.acquisitionCost);
  }
  function toggleSmallAssetSpecial(row: ConvertedAssetRow) {
    row.applySmallAssetSpecial = !row.applySmallAssetSpecial;
    row.depreciationMethod = row.applySmallAssetSpecial ? 'small-asset-special' : 'straight-line';
  }

  let showInventory = $state(false);
  let showDeposit = $state(false);
  interface CustomRow {
    name: string;
    amount: string;
    accountCode: string;
    side: 'debit' | 'credit';
  }
  let customItems = $state<CustomRow[]>([]);
  let customName = $state('');
  let customAmount = $state('');
  let customAccount = $state('');
  let customSide = $state<'debit' | 'credit'>('debit');

  let customAddAttempted = $state(false);
  const customAmountHint = $derived(
    amountHint(customAmount, customAddAttempted && customName.trim() !== ''),
  );
  function addCustomItem() {
    customAddAttempted = true;
    if (!customName.trim() || !customAccount || customAmountHint !== '') {
      return;
    }
    customItems.push({
      name: customName.trim(),
      amount: (parseAmountInput(customAmount) ?? D(0)).toFixed(),
      accountCode: customAccount,
      side: customSide,
    });
    customName = '';
    customAmount = '';
    customAccount = '';
    customAddAttempted = false;
  }
  function removeCustomItem(i: number) {
    customItems.splice(i, 1);
  }

  let step = $state<'form' | 'preview' | 'done'>('form');
  let generating = $state(false);
  let error = $state('');
  // 書き込みが失敗して取引ごと取り消されたときに、何も変えていないことを添える
  let writeFailed = $state(false);
  // 既存の開業仕訳で作らなかった年。開業日を変えたら作り直しの案内と前回の結果を消す
  let redoOfferYear = $state<number | null>(null);
  let redoConfirmOpen = $state(false);
  // 作り直しで打ち消す年と作る年。打ち消すのはいつも 1 つの年だけ
  let redoTarget = $state.raw({ reverseYear: 0, createYear: 0 });
  // 入力の年に開業仕訳が無く、ほかの年にある。再開業か開業日の変更かはデータから分からないので選んでもらう
  let crossYear = $state.raw<{ years: number[]; latest: number; year: number }>({
    years: [],
    latest: 0,
    year: 0,
  });
  let crossYearOpen = $state(false);
  let savedDatesOnly = $state(false);
  let depreciationConfirm = $state.raw<((proceed: boolean) => void) | null>(null);

  const hasAnyItem = $derived(
    expenses.length > 0 || convertedAssets.length > 0 || customItems.length > 0,
  );
  const canRedo = $derived(
    hasAnyItem && redoOfferYear !== null && redoOfferYear === Number(businessStartDate.slice(0, 4)),
  );
  // 欄を変える前の値と違う値。変えていなければ undefined
  function touchedValue(edit: DateEdit | null): string | undefined {
    return edit !== null && edit.value !== edit.shown ? edit.value : undefined;
  }
  // 仕訳を生成する前に画面を離れると、入力した開業費・転用資産が全て消える。
  // 入力途中の行（追加ボタンを押していないもの）も対象に含める。
  const isDirty = $derived(
    step !== 'done' &&
      (hasAnyItem ||
        expenseName !== '' ||
        expenseAmount !== '' ||
        newAssetName !== '' ||
        newAssetCost !== '' ||
        customName !== '' ||
        customAmount !== '' ||
        touchedValue(startEdit) !== undefined ||
        touchedValue(closeEdit) !== undefined),
  );
  const unsavedToken = {};
  $effect(() => {
    setUnsavedGuard(unsavedToken, isDirty);
    return () => clearUnsavedGuard(unsavedToken);
  });
  // 読めない額のまま作成に進むと内部のエラー文が出るか、償却 0 として作られてしまう。
  // 開業費の合計が 0 ならドメインは償却額を読まない
  function customAmortizationInvalid(): boolean {
    if (expenseAmortization !== 'custom') {
      return false;
    }
    if (
      isAmountInputInvalid(customAmortizationAmount) &&
      !isJournalAmountTooLarge(customAmortizationAmount)
    ) {
      return true;
    }
    if (parseAmountInput(customAmortizationAmount) !== undefined) {
      return false;
    }
    try {
      return !expenses.reduce((sum, e) => sum.plus(D(e.amount)), D(0)).isZero();
    } catch {
      // 読めない開業費の額はドメインが作成時にエラーとして示す
      return false;
    }
  }
  // 作成で書き込まれる各仕訳明細の金額（開業費合計・償却額・転用資産・自由項目・元入金）が上限に収まるか
  function openingAmountsTooLarge(): boolean {
    const exceeds = (d: Decimal): boolean => d.abs().gte('1e14');
    const expenseSum = expenses.reduce((sum, e) => sum.plus(D(e.amount)), D(0));
    if (exceeds(expenseSum)) {
      return true;
    }
    if (expenseAmortization === 'custom' && isJournalAmountTooLarge(customAmortizationAmount)) {
      return true;
    }
    let net = D(0);
    for (const row of convertedAssets) {
      const basis = assetBasis(row)?.businessStartBasis;
      if (basis !== undefined) {
        if (exceeds(basis)) {
          return true;
        }
        net = net.plus(basis);
      }
    }
    for (const c of customItems) {
      const amount = D(c.amount);
      if (exceeds(amount)) {
        return true;
      }
      net = c.side === 'debit' ? net.plus(amount) : net.minus(amount);
    }
    return exceeds(net);
  }
  // 作成・作り直しの前にすべて確かめる。打ち消した後で止まると、開業仕訳が無いまま残る
  function blockingError(): string {
    if (convertedAssetErrors.length > 0) {
      return convertedAssetErrors.join(' / ');
    }
    if (customAmortizationInvalid()) {
      return m.common_amount_invalid();
    }
    if (openingAmountsTooLarge()) {
      return m.common_amount_too_large();
    }
    return '';
  }
  // 書くのは変えた欄と、保存済みの値が読めない欄（消す）
  function dateWriteValue(
    edit: DateEdit | null,
    stored: StoredBusinessDate | undefined,
  ): string | undefined {
    return touchedValue(edit) ?? (stored?.valid === false ? '' : undefined);
  }
  const dateWrites = $derived<BusinessDateWrites>({
    start: {
      value: hasAnyItem ? businessStartDate : dateWriteValue(startEdit, storedDates.settingStart),
      expected: startEdit ? startEdit.base : storedDates.settingStart?.value,
    },
    close: {
      value: dateWriteValue(closeEdit, storedDates.settingClose),
      expected: closeEdit ? closeEdit.base : storedDates.settingClose?.value,
    },
  });
  // 書いた後に計算に使う日付。開業仕訳を作るときは作る年の仕訳を足し、打ち消す年の仕訳は除く
  function datesAfter(
    sources: BusinessDateSources,
    writes: BusinessDateWrites,
    opening?: { date: string; reverseYear?: number | undefined },
  ): BusinessDateSelection {
    const draft = draftBusinessDateSources(sources, {
      start: writes.start.value,
      close: writes.close.value,
    });
    if (opening === undefined) {
      return selectEffectiveBusinessDates(draft);
    }
    const openingStartByYear = new Map(draft.openingStartByYear);
    let invalidOpeningDates = draft.invalidOpeningDates;
    const { date, reverseYear } = opening;
    if (reverseYear !== undefined) {
      openingStartByYear.delete(reverseYear);
      invalidOpeningDates = invalidOpeningDates.filter(
        (v) => Number(v.slice(0, 4)) !== reverseYear,
      );
    }
    const year = Number(date.slice(0, 4));
    const existing = openingStartByYear.get(year);
    if (existing === undefined || date < existing) {
      openingStartByYear.set(year, date);
    }
    return selectEffectiveBusinessDates({ ...draft, openingStartByYear, invalidOpeningDates });
  }
  // 書くと残らなくなる、読めない保存済みの値
  const removedUnreadable = $derived(
    (['start', 'close'] as const).flatMap((f) => {
      const stored = f === 'start' ? storedDates.settingStart : storedDates.settingClose;
      return stored?.valid === false && dateWrites[f].value !== undefined
        ? [String(stored.value)]
        : [];
    }),
  );
  // 項目が無いと開業仕訳は作らないので、開業仕訳が開業日を決める年は変えられない
  function entryDecidingStart(): { year: number; date: string } | null {
    if (startEdit === null || touchedValue(startEdit) === undefined) {
      return null;
    }
    let year = Number(businessStartDate.slice(0, 4));
    if (businessStartDate === '') {
      year = Number(startEdit.shown.slice(0, 4));
      if (
        storedDates.settingStart?.valid === false ||
        storedDates.openingStartByYear.get(year) !== startEdit.shown
      ) {
        return null;
      }
    }
    const date = storedDates.openingStartByYear.get(year);
    return date === undefined ? null : { year, date };
  }
  // 確認画面へ進めない理由。確定の時にも同じ判定を使う
  const blockedReason = $derived.by(() => {
    if ([businessStartDate, businessCloseDate].some((d) => d !== '' && !isValidIsoDate(d))) {
      return m.opening_dates_invalid();
    }
    if (hasAnyItem) {
      return businessStartDate === '' ? m.opening_start_required() : '';
    }
    const pending = [
      expenseName,
      expenseAmount,
      newAssetName,
      newAssetCost,
      newAssetAcqDate,
      customName,
      customAmount,
    ];
    if (pending.some((v) => v !== '')) {
      return m.opening_pending_item();
    }
    const decided = entryDecidingStart();
    if (decided !== null) {
      return m.opening_start_has_entry(decided);
    }
    const changed = changedBusinessDateYears(
      selectEffectiveBusinessDates(storedDates),
      datesAfter(storedDates, dateWrites),
    );
    return changed.length === 0 && removedUnreadable.length === 0
      ? m.opening_nothing_to_save()
      : '';
  });
  const startUsedYear = $derived.by(() => {
    if (dateSources.status !== 'ready' || !isValidIsoDate(businessStartDate)) {
      return null;
    }
    const year = Number(businessStartDate.slice(0, 4));
    return storedDates.openingStartByYear.has(year) ? null : year;
  });
  const closeReopens = $derived.by(() => {
    const draft = datesAfter(storedDates, dateWrites);
    const close = draft.businessCloseDate;
    if (close === undefined) {
      return false;
    }
    const start = draft.businessStartDates.find((d) => d.slice(0, 4) === close.slice(0, 4));
    return start !== undefined && close < start;
  });
  function startChangeRows(before: BusinessDateSelection, after: BusinessDateSelection): string[] {
    const years = [...new Set([...before.startSources, ...after.startSources].map((s) => s.year))];
    return years
      .sort((a, b) => a - b)
      .flatMap((year) => {
        const from = before.startSources.find((s) => s.year === year)?.date;
        const to = after.startSources.find((s) => s.year === year)?.date;
        return from === to
          ? []
          : [
              m.opening_change_start_row({
                year,
                before: from ?? m.opening_change_none(),
                after: to ?? m.opening_change_none(),
              }),
            ];
      });
  }
  // 項目なしで開業仕訳の無い年の開業日を入れたとき、ほかの年の開業仕訳がどうなるかを示す
  function otherEntryYearsNote(): string {
    if (hasAnyItem || !touchedValue(startEdit)) {
      return '';
    }
    const year = Number(businessStartDate.slice(0, 4));
    const entryYears = [...storedDates.openingStartByYear.keys()].sort((a, b) => a - b);
    const earliest = entryYears[0];
    if (
      earliest === undefined ||
      entryYears.includes(year) ||
      storedDates.invalidOpeningDates.some((v) => Number(v.slice(0, 4)) === year)
    ) {
      return '';
    }
    const params = { years: entryYears.join('、'), year };
    return year > earliest
      ? m.opening_start_reopening(params)
      : m.opening_start_before_entries(params);
  }
  const preview = $derived.by(() => {
    const before = selectEffectiveBusinessDates(storedDates);
    const after = datesAfter(
      storedDates,
      dateWrites,
      hasAnyItem && isValidIsoDate(businessStartDate)
        ? {
            date: businessStartDate,
            reverseYear: canRedo ? (redoOfferYear ?? undefined) : undefined,
          }
        : undefined,
    );
    const changes = startChangeRows(before, after);
    if (before.businessCloseDate !== after.businessCloseDate) {
      changes.push(
        m.opening_change_close_row({
          before: before.businessCloseDate ?? m.opening_change_none(),
          after: after.businessCloseDate ?? m.opening_change_none(),
        }),
      );
    }
    for (const value of removedUnreadable) {
      changes.push(m.opening_unreadable_removed({ value: value.slice(0, 40) }));
    }
    const retired = retiredBusinessDates(before, after);
    const newIssues = after.issues.filter(
      (i) =>
        i.source === 'opening-entry' &&
        !before.issues.some((b) => b.source === i.source && b.value === i.value),
    );
    const warnings = newIssues.map((i) => new InvalidBusinessDateError(i.source, i.value).message);
    if (warnings.length === 0 && retired.start !== undefined) {
      warnings.push(
        m.opening_start_date_replace_notice({
          old: retired.start,
          year: Number(retired.start.slice(0, 4)),
        }),
      );
    }
    if (retired.close !== undefined) {
      warnings.push(
        m.opening_close_date_replace_notice({
          old: retired.close,
          year: Number(retired.close.slice(0, 4)),
        }),
      );
    }
    return { changes, warnings, note: otherEntryYearsNote() };
  });
  // 申告済みの確認に出す年。最も早い年から、今の年までを並べる
  function affectedYears(years: number[], from = Math.min(...years)): number[] {
    const to = Math.max(...years, ledger.currentYear);
    if (!Number.isInteger(from) || from < 1900) {
      return [...new Set(years)];
    }
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  }
  // 開業仕訳を書く年の範囲に、開業日・廃業日の変わる年から今の年までを加える
  function dateGuardYears(written: number[], changed: number[]): number[] {
    const years = new Set(written.length > 0 ? affectedYears(written) : []);
    if (changed.length > 0) {
      // 1900 年より前の年は誤入力として 1 つずつ足し、範囲は 1900 年から数える
      const recent = [...changed, Number(todayISO().slice(0, 4))].filter((y) => y >= 1900);
      const from = Math.max(Math.min(...changed), 1900);
      for (const y of [...changed, ...affectedYears(recent, from)]) {
        years.add(y);
      }
    }
    return [...years].sort((a, b) => a - b);
  }
  // 償却や除却の仕訳があるときは、計算に使う日付を変える前にもう一度確かめる
  async function confirmDepreciation(changed: number[]): Promise<boolean> {
    if (
      changed.length === 0 ||
      !(await hasConfirmedAssetEntries(ledger.fixedAssets.map((a) => a.id)))
    ) {
      return true;
    }
    return new Promise((resolve) => {
      depreciationConfirm = resolve;
    });
  }
  function answerDepreciation(proceed: boolean): void {
    depreciationConfirm?.(proceed);
    depreciationConfirm = null;
  }
  function openingDetail(input: OpeningSetupInput): string {
    return m.filed_year_warning_detail_opening({
      expenses: input.expenses.length,
      assets: input.convertedAssets.length,
      custom: input.customItems.length,
    });
  }
  function openingInput(): OpeningSetupInput {
    const items: OpeningCustomItem[] = customItems.map((c) => ({
      name: c.name,
      amount: c.amount,
      accountCode: c.accountCode,
      side: c.side,
    }));
    return {
      businessStartDate,
      expenses: expenses.map((e) => ({ ...e })),
      expenseAmortization,
      ...(expenseAmortization === 'custom'
        ? { customAmortizationAmount: normalizeAmountInput(customAmortizationAmount) }
        : {}),
      convertedAssets: convertedAssets.map((a) => ({
        name: a.name,
        acquisitionDate: a.acquisitionDate,
        acquisitionCost: a.acquisitionCost,
        usefulLifeYears: a.usefulLifeYears,
        accountCode: a.accountCode,
        // チェック後に取得日等を書き換えて不適格になった行の取りこぼし防止
        depreciationMethod:
          a.depreciationMethod === 'small-asset-special' && !smallAssetEligibleByAcquisition(a)
            ? 'straight-line'
            : a.depreciationMethod,
      })),
      customItems: items,
    };
  }
  // 押した時点の内容。確認に出す年・各確認・書き込みはこれだけを使い、間に画面の値が変わっても変えない
  interface Snapshot {
    sources: BusinessDateSources;
    writes: BusinessDateWrites;
    input: OpeningSetupInput;
    hasItems: boolean;
    rejection: string;
  }
  let snapshot: Snapshot | null = null;
  function takeSnapshot(): Snapshot | null {
    if (dateSources.status !== 'ready') {
      return null;
    }
    return {
      sources: dateSources.sources,
      writes: dateWrites,
      input: openingInput(),
      hasItems: hasAnyItem,
      rejection: blockedReason || blockingError(),
    };
  }
  function showWriteFailure(e: unknown): void {
    error = describeStorageError(e);
    writeFailed = true;
  }
  // 食い違った欄は入力を捨てて保存済みの値を出す。もう片方の入力は残す
  function showDateConflict(conflicts: BusinessDateField[]): void {
    if (conflicts.includes('start')) {
      startEdit = null;
    }
    if (conflicts.includes('close')) {
      closeEdit = null;
    }
    error = m.settings_business_dates_conflict({
      fields:
        conflicts.length > 1
          ? m.settings_business_dates_field_both()
          : conflicts[0] === 'start'
            ? m.settings_business_dates_field_start()
            : m.settings_business_dates_field_close(),
    });
  }
  // 確認中に開業日がほかの画面で別の年へ変わっていれば、案内する作り直しは無いので食い違いとして伝える
  function offerRedo(year: number): void {
    if (startEdit === null && Number(businessStartDate.slice(0, 4)) !== year) {
      showDateConflict(['start']);
      return;
    }
    redoOfferYear = year;
  }
  function openingDateSettings(writes: BusinessDateWrites): OpeningDateSettings {
    return { startExpected: writes.start.expected, close: writes.close };
  }
  // 確認は呼出元で済ませておく。開業日・廃業日の設定値（少額特例の年合計上限の月割に使う）も同じ取引で書き、作らなかったときは書かない
  async function createOpening(
    current: Snapshot,
    options: { allowedFiledYears: readonly number[] },
  ): Promise<void> {
    let result: Awaited<ReturnType<typeof generateOpeningEntries>>;
    try {
      result = await generateOpeningEntries(current.input, {
        ...options,
        dateSettings: openingDateSettings(current.writes),
      });
    } catch (e) {
      showWriteFailure(e);
      return;
    }
    if ('reason' in result) {
      if (result.reason === 'dates-changed') {
        showDateConflict(result.conflicts);
        return;
      }
      offerRedo(Number(current.input.businessStartDate.slice(0, 4)));
      return;
    }
    step = 'done';
  }
  async function writeDates(
    current: Snapshot,
    options: { allowedFiledYears: readonly number[] },
  ): Promise<void> {
    let result: Awaited<ReturnType<typeof saveBusinessDateSettings>>;
    try {
      result = await saveBusinessDateSettings(current.writes, options);
    } catch (e) {
      showWriteFailure(e);
      return;
    }
    if (result.conflicts.length > 0) {
      showDateConflict(result.conflicts);
      return;
    }
    savedDatesOnly = true;
    step = 'done';
  }
  async function saveDatesOnly(current: Snapshot): Promise<void> {
    const changed = changedBusinessDateYears(
      selectEffectiveBusinessDates(current.sources),
      datesAfter(current.sources, current.writes),
    );
    // 計算に使う日付が変わらなければ、どの年の計算も変わらない
    if (changed.length === 0) {
      await writeDates(current, { allowedFiledYears: [] });
      return;
    }
    const consent = await filedYearGuard.confirm(dateGuardYears([], changed));
    if (!consent || !(await confirmDepreciation(changed))) {
      return;
    }
    await writeDates(current, { allowedFiledYears: consent });
  }
  async function runGuarded(work: (current: Snapshot) => Promise<void>): Promise<void> {
    const current = snapshot;
    if (current === null || generating) {
      return;
    }
    error = current.rejection;
    writeFailed = false;
    if (current.rejection !== '') {
      snapshot = null;
      return;
    }
    generating = true;
    try {
      await work(current);
    } catch (e) {
      error = describeStorageError(e);
    } finally {
      generating = false;
      if (!crossYearOpen && !redoConfirmOpen) {
        snapshot = null;
      }
    }
  }
  async function confirmAndCreate(current: Snapshot): Promise<void> {
    const date = current.input.businessStartDate;
    const changed = changedBusinessDateYears(
      selectEffectiveBusinessDates(current.sources),
      datesAfter(current.sources, current.writes, { date }),
    );
    const years = dateGuardYears([Number(date.slice(0, 4))], changed);
    const consent = await filedYearGuard.confirm(years, { detail: openingDetail(current.input) });
    if (!consent || !(await confirmDepreciation(changed))) {
      return;
    }
    await createOpening(current, { allowedFiledYears: consent });
  }
  // 入力の年に開業仕訳があれば作成（既存ありの案内へ）、無くてほかの年にあれば選んでもらい、どこにも無ければそのまま作る
  async function routeCreate(current: Snapshot, openingYears: number[]): Promise<void> {
    const year = Number(current.input.businessStartDate.slice(0, 4));
    const otherYears = openingYears.filter((y) => y !== year);
    if (!openingYears.includes(year) && otherYears.length > 0) {
      crossYear = { years: otherYears, latest: otherYears[otherYears.length - 1]!, year };
      crossYearOpen = true;
      return;
    }
    await confirmAndCreate(current);
  }
  async function handleGenerate() {
    snapshot = takeSnapshot();
    await runGuarded(async (current) => {
      if (current.hasItems) {
        await routeCreate(current, await readOpeningYears());
      } else {
        await saveDatesOnly(current);
      }
    });
  }
  async function chooseRestart() {
    crossYearOpen = false;
    await runGuarded(confirmAndCreate);
  }
  function chooseChangeStart() {
    crossYearOpen = false;
    redoTarget = { reverseYear: crossYear.latest, createYear: crossYear.year };
    redoConfirmOpen = true;
  }
  function cancelFlow(): void {
    redoConfirmOpen = false;
    crossYearOpen = false;
    snapshot = null;
  }
  // 打ち消す年は押した時点のデータで決める。入力の年の開業仕訳が無くなっていれば作成と同じ流れにする
  async function openRedo() {
    snapshot = takeSnapshot();
    if (snapshot === null) {
      return;
    }
    const year = Number(snapshot.input.businessStartDate.slice(0, 4));
    let openingYears: number[];
    try {
      openingYears = await readOpeningYears();
    } catch (e) {
      error = describeStorageError(e);
      snapshot = null;
      return;
    }
    if (openingYears.includes(year)) {
      redoTarget = { reverseYear: year, createYear: year };
      redoConfirmOpen = true;
      return;
    }
    redoOfferYear = null;
    await runGuarded((current) => routeCreate(current, openingYears));
  }
  // 1 つの年の開業仕訳を打ち消し、いまの入力で作る。打消し・作成・設定値の書き込みは 1 つの取引で行い、
  // 途中で止まれば何も変えない。確認は打ち消す前に 1 度だけ出す。ここでの読み取りは早めの判定で、決めるのは取引の中の読み直し
  async function handleRedo() {
    redoConfirmOpen = false;
    const { reverseYear } = redoTarget;
    await runGuarded(async (current) => {
      const openingYears = await readOpeningYears();
      if (!openingYears.includes(reverseYear)) {
        redoOfferYear = null;
        await routeCreate(current, openingYears);
        return;
      }
      const date = current.input.businessStartDate;
      const changed = changedBusinessDateYears(
        selectEffectiveBusinessDates(current.sources),
        datesAfter(current.sources, current.writes, { date, reverseYear }),
      );
      const years = dateGuardYears([reverseYear, Number(date.slice(0, 4))], changed);
      const consent = await filedYearGuard.confirm(years, { detail: openingDetail(current.input) });
      if (!consent || !(await confirmDepreciation(changed))) {
        return;
      }
      let result: Awaited<ReturnType<typeof replaceOpeningEntries>>;
      try {
        result = await replaceOpeningEntries(
          {
            reverseYear,
            input: current.input,
            dateSettings: openingDateSettings(current.writes),
          },
          { allowedFiledYears: consent },
        );
      } catch (e) {
        showWriteFailure(e);
        return;
      }
      if (!('reason' in result)) {
        redoOfferYear = null;
        step = 'done';
        return;
      }
      switch (result.reason) {
        case 'nothing-to-reverse':
          redoOfferYear = null;
          await routeCreate(current, await readOpeningYears());
          return;
        case 'already-exists':
          offerRedo(result.year);
          return;
        case 'has-depreciation':
          error = m.opening_redo_blocked({ assets: result.assetNames.join('、') });
          return;
        case 'empty':
          error = m.opening_redo_empty();
          return;
        case 'dates-changed':
          showDateConflict(result.conflicts);
          return;
      }
    });
  }
  // 作り直しの途中で止まった年と、元に戻した年の登録し直す転用資産。ほかの画面での変更にも追従する
  let recovery = $state.raw<OpeningRecoveryState>({
    interrupted: [],
    dismissedYears: [],
    missing: [],
    assumed: [],
    dismissedAssets: [],
    missingError: null,
  });
  $effect(() => {
    const sub = liveQuery(() => readOpeningRecoveryState()).subscribe({
      next: (state) => {
        recovery = state;
      },
    });
    return () => sub.unsubscribe();
  });
  const visibleInterrupted = $derived(
    recovery.interrupted.filter((y) => !recovery.dismissedYears.includes(y)),
  );
  const hiddenInterruptedCount = $derived(recovery.interrupted.length - visibleInterrupted.length);
  const visibleMissing = $derived(
    recovery.missing.filter((x) => !recovery.dismissedAssets.includes(x.key)),
  );
  let recoveryMessage = $state('');
  let recoveryError = $state('');
  let recoveryBusy = $state(false);
  let restoreTarget = $state.raw<{ year: number; preview: OpeningRestorePreview } | null>(null);
  let restoreOpen = $state(false);
  let dismissOpen = $state(false);
  let dismissYear = $state<number | null>(null);
  function recoveryFailure(e: unknown): string {
    if (e instanceof OpeningRestoreAborted) {
      return e.reason === 'target-invalid'
        ? m.opening_restore_target_invalid()
        : m.opening_restore_amount_invalid();
    }
    return `${describeStorageError(e)} ${m.opening_nothing_changed()}`;
  }
  function restoreDateNotice(preview: OpeningRestorePreview): string {
    const setting = preview.settingStart;
    const differing = preview.entries.find((e) => e.date !== setting);
    return setting !== undefined && differing !== undefined
      ? m.opening_restore_date_differs({ entryDate: differing.date, settingDate: setting })
      : '';
  }
  async function openRestore(year: number): Promise<void> {
    recoveryMessage = '';
    recoveryError = '';
    try {
      restoreTarget = { year, preview: await previewInterruptedOpeningRestore(year) };
      restoreOpen = true;
    } catch (e) {
      recoveryError = recoveryFailure(e);
    }
  }
  async function confirmRestore(): Promise<void> {
    restoreOpen = false;
    const target = restoreTarget;
    if (target === null || recoveryBusy) {
      return;
    }
    recoveryBusy = true;
    try {
      const consent = await filedYearGuard.confirm(affectedYears([target.year]));
      if (!consent) {
        return;
      }
      const result = await restoreInterruptedOpeningEntries(target.year, {
        allowedFiledYears: consent,
      });
      if ('reason' in result) {
        recoveryError = m.opening_restore_not_interrupted();
        return;
      }
      recoveryMessage = m.opening_restore_success({ count: result.entryIds.length });
    } catch (e) {
      recoveryError = recoveryFailure(e);
    } finally {
      recoveryBusy = false;
    }
  }
  async function confirmDismiss(): Promise<void> {
    dismissOpen = false;
    const year = dismissYear;
    if (year === null) {
      return;
    }
    try {
      await dismissInterruptedOpeningYear(year);
    } catch (e) {
      recoveryError = describeStorageError(e);
    }
  }
  async function showHiddenYears(): Promise<void> {
    try {
      await showDismissedInterruptedOpeningYears();
    } catch (e) {
      recoveryError = describeStorageError(e);
    }
  }
  async function dismissAsset(key: string): Promise<void> {
    try {
      await dismissMissingOpeningAsset(key);
    } catch (e) {
      recoveryError = describeStorageError(e);
    }
  }
  let registeringKey = $state<string | null>(null);
  let regAcqDate = $state('');
  let regCost = $state('');
  let regLife = $state<number | undefined>(4);
  let regSmallAsset = $state(false);
  let regError = $state('');
  let regDiffers = $state('');
  const regCostError = $derived(amountInputError(regCost));
  function openRegister(target: MissingOpeningAsset): void {
    registeringKey = target.key;
    regAcqDate = '';
    regCost = '';
    regLife = 4;
    regSmallAsset = false;
    regError = '';
    regDiffers = '';
    recoveryMessage = '';
    recoveryError = '';
  }
  function resetRegisterChecks(): void {
    regError = '';
    regDiffers = '';
  }
  // 確認を通った後に、その明細がまだ足りないかを取引の中で数え直して登録する
  async function submitRegister(target: MissingOpeningAsset, acknowledged: boolean): Promise<void> {
    if (recoveryBusy) {
      return;
    }
    regError = '';
    if (regCostError !== '') {
      return;
    }
    const form = {
      acquisitionDate: regAcqDate,
      acquisitionCost: normalizeAmountInput(regCost),
      usefulLifeYears: regLife ?? Number.NaN,
      depreciationMethod:
        regSmallAsset && filingType === 'blue'
          ? ('small-asset-special' as const)
          : ('straight-line' as const),
    };
    let booked: string;
    try {
      booked = buildMissingOpeningAsset(target, form).conversionBasis!;
    } catch (e) {
      regError = e instanceof Error ? e.message : String(e);
      regDiffers = '';
      return;
    }
    // 帳簿の額（仕訳の金額）で登録する。入力から計算した額と違えば、両方を見せてから登録する
    const computed = computeConvertedAssetBasis(
      form.acquisitionDate,
      target.openingDate,
      form.acquisitionCost,
      form.usefulLifeYears,
    ).businessStartBasis;
    if (!acknowledged && !computed.eq(booked)) {
      regDiffers = m.opening_missing_assets_basis_differs({
        computed: formatJPY(computed),
        booked: formatJPY(booked),
      });
      return;
    }
    recoveryBusy = true;
    try {
      const consent = await filedYearGuard.confirm(affectedYears([target.year]));
      if (!consent) {
        return;
      }
      const result = await registerMissingOpeningAsset(
        {
          entryId: target.entryId,
          lineId: target.lineId,
          ...form,
        },
        { allowedFiledYears: consent },
      );
      registeringKey = null;
      if ('reason' in result) {
        recoveryError = m.opening_missing_assets_not_missing();
        return;
      }
      recoveryMessage = m.opening_missing_assets_registered({ name: target.name });
    } catch (e) {
      regError = recoveryFailure(e);
    } finally {
      recoveryBusy = false;
    }
  }
</script>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <h2 class="text-xl font-semibold">{m.opening_title()}</h2>
    <a href="/settings" {@attach link} class="text-sm text-muted-foreground hover:text-foreground">
      {m.nav_settings()}
    </a>
  </div>
  <p class="text-sm text-muted-foreground">{m.opening_intro()}</p>
  {#if dateSources.status === 'failed'}
    <p class="text-sm text-destructive" role="alert">
      {m.opening_preload_failed({ reason: dateSources.reason })}
    </p>
  {/if}
  {#if visibleInterrupted.length > 0}
    <section
      data-testid="opening-interrupted-years"
      class="space-y-2 border border-amber-500/50 rounded-lg p-4 bg-card text-card-foreground"
    >
      <p class="text-sm">
        {m.opening_interrupted_years({ years: visibleInterrupted.join('、') })}
      </p>
      <ul class="space-y-1">
        {#each visibleInterrupted as year (year)}
          <li
            data-testid="opening-interrupted-year-{year}"
            class="flex flex-wrap items-center gap-2 text-sm"
          >
            <span class="tabular-nums font-medium">{year}</span>
            <button
              type="button"
              data-testid="opening-restore-{year}"
              disabled={recoveryBusy}
              onclick={() => openRestore(year)}
              class="px-3 py-1 border rounded hover:bg-accent disabled:opacity-50"
            >
              {m.opening_restore_button()}
            </button>
            <button
              type="button"
              data-testid="opening-dismiss-{year}"
              onclick={() => {
                dismissYear = year;
                dismissOpen = true;
              }}
              class="px-3 py-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {m.opening_interrupted_dismiss()}
            </button>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if hiddenInterruptedCount > 0}
    <button
      type="button"
      data-testid="opening-show-dismissed"
      onclick={showHiddenYears}
      class="text-xs text-muted-foreground hover:text-foreground underline"
    >
      {m.opening_interrupted_show_dismissed({ count: hiddenInterruptedCount })}
    </button>
  {/if}
  {#if recoveryMessage}
    <p data-testid="opening-recovery-message" class="text-sm text-success">{recoveryMessage}</p>
  {/if}
  {#if recoveryError}
    <p data-testid="opening-recovery-error" class="text-sm text-destructive" role="alert">
      {recoveryError}
    </p>
  {/if}
  {#if recovery.missingError !== null}
    <p
      data-testid="opening-missing-assets-load-error"
      class="text-sm text-destructive"
      role="alert"
    >
      {m.opening_missing_assets_load_failed({
        reason: describeStorageError(recovery.missingError),
      })}
    </p>
  {/if}
  {#if visibleMissing.length > 0 || recovery.assumed.length > 0}
    <section
      data-testid="opening-missing-assets"
      class="space-y-3 border rounded-lg p-6 bg-card text-card-foreground"
    >
      <h3 class="text-lg font-semibold">{m.opening_missing_assets_title()}</h3>
      <p class="text-xs text-muted-foreground">{m.opening_missing_assets_intro()}</p>
      {#if recovery.assumed.length > 0}
        <ul data-testid="opening-missing-assets-assumed" class="text-xs text-warning space-y-0.5">
          {#each recovery.assumed as a, i (i)}
            <li>{m.opening_missing_assets_assumed({ name: a.name, date: a.acquisitionDate })}</li>
          {/each}
        </ul>
      {/if}
      <ul class="space-y-3">
        {#each visibleMissing as item (item.key)}
          {const basis = $derived(missingOpeningAssetBasis(item))}
          <li data-testid="opening-missing-asset" class="border rounded p-3 text-sm space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span>
                {m.opening_missing_assets_row({
                  name: item.name,
                  year: item.year,
                  amount: basis !== undefined ? formatJPY(basis) : m.common_dash(),
                })}
              </span>
              <span class="flex items-center gap-3">
                {#if basis !== undefined && registeringKey !== item.key}
                  <button
                    type="button"
                    data-testid="opening-missing-asset-register"
                    onclick={() => openRegister(item)}
                    class="px-3 py-1 border rounded hover:bg-accent"
                  >
                    {m.opening_missing_assets_register()}
                  </button>
                {/if}
                <button
                  type="button"
                  data-testid="opening-missing-asset-dismiss"
                  onclick={() => dismissAsset(item.key)}
                  class="text-xs text-muted-foreground hover:text-foreground"
                >
                  {m.opening_missing_assets_dismiss()}
                </button>
              </span>
            </div>
            {#if basis === undefined}
              <p class="text-xs text-destructive">{m.opening_missing_assets_basis_unreadable()}</p>
            {:else if registeringKey === item.key}
              <form
                onsubmit={(e) => {
                  e.preventDefault();
                  submitRegister(item, false);
                }}
                class="space-y-2"
              >
                <p class="text-xs text-muted-foreground">
                  {m.opening_missing_assets_opening_date({ date: item.openingDate })}
                </p>
                <p class="text-xs text-muted-foreground">
                  {item.accountCode}
                  {DEPRECIABLE_ASSET_ACCOUNTS.find((a) => a.code === item.accountCode)?.name ?? ''}
                </p>
                <div class="flex flex-wrap gap-2 items-center">
                  <input
                    type="date"
                    name="missingAssetAcqDate"
                    autocomplete="off"
                    aria-label={m.opening_converted_acq_date_title()}
                    title={m.opening_converted_acq_date_title()}
                    value={regAcqDate}
                    oninput={assignInputString((v) => {
                      regAcqDate = v;
                      resetRegisterChecks();
                    })}
                    class="px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums supports-[-webkit-touch-callout:none]:appearance-none supports-[-webkit-touch-callout:none]:w-40 [&::-webkit-date-and-time-value]:text-left"
                  />
                  <input
                    type="number"
                    name="missingAssetCost"
                    autocomplete="off"
                    aria-label={m.settings_asset_cost_placeholder()}
                    placeholder={m.settings_asset_cost_placeholder()}
                    value={regCost}
                    oninput={assignInputString((v) => {
                      regCost = v;
                      resetRegisterChecks();
                    })}
                    min="0"
                    step="1"
                    class="flex-1 min-w-40 px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums text-right"
                  />
                  <input
                    type="number"
                    name="missingAssetLife"
                    autocomplete="off"
                    aria-label={m.settings_asset_life_title()}
                    title={m.settings_asset_life_title()}
                    value={regLife}
                    oninput={assignInputNumberOrEmpty((v) => {
                      regLife = v;
                      resetRegisterChecks();
                    })}
                    min="1"
                    step="1"
                    class="w-20 px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums"
                  />
                </div>
                {#if regCostError}
                  <p
                    data-testid="opening-missing-asset-error"
                    class="text-xs text-destructive text-right"
                  >
                    {regCostError}
                  </p>
                {/if}
                {#if filingType === 'blue'}
                  <label class="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={regSmallAsset}
                      onchange={() => {
                        regSmallAsset = !regSmallAsset;
                        resetRegisterChecks();
                      }}
                    />
                    <span>{m.opening_small_asset_apply_label()}</span>
                  </label>
                {/if}
                {#if regError}
                  <p data-testid="opening-missing-asset-error" class="text-xs text-destructive">
                    {regError}
                  </p>
                {/if}
                {#if regDiffers}
                  <p data-testid="opening-missing-asset-basis-differs" class="text-xs text-warning">
                    {regDiffers}
                  </p>
                {/if}
                <div class="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onclick={() => (registeringKey = null)}
                    class="px-3 py-1 border rounded hover:bg-accent"
                  >
                    {m.common_cancel()}
                  </button>
                  {#if regDiffers}
                    <button
                      type="button"
                      data-testid="opening-missing-asset-submit-anyway"
                      disabled={recoveryBusy}
                      onclick={() => submitRegister(item, true)}
                      class="px-3 py-1 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
                    >
                      {m.opening_missing_assets_submit_anyway()}
                    </button>
                  {:else}
                    <button
                      type="submit"
                      data-testid="opening-missing-asset-submit"
                      disabled={recoveryBusy}
                      class="px-3 py-1 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
                    >
                      {m.opening_missing_assets_register()}
                    </button>
                  {/if}
                </div>
              </form>
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if dateSources.status === 'loading'}
    <p class="text-sm text-muted-foreground">{m.opening_loading()}</p>
  {:else if step === 'form'}
    <section class="space-y-3 border rounded-lg p-6 bg-card text-card-foreground">
      <p class="text-xs text-muted-foreground">{m.settings_business_dates_intro()}</p>
      {#if dateSources.status === 'ready'}
        <BusinessDatesSummary sources={dateSources.sources} />
      {/if}
      <div class="space-y-1">
        <label class="block text-sm font-medium">
          {m.opening_start_date_title()}
          <input
            type="date"
            name="jigyoStartDate"
            autocomplete="off"
            bind:value={() => businessStartDate, editStartDate}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums supports-[-webkit-touch-callout:none]:appearance-none supports-[-webkit-touch-callout:none]:w-40 [&::-webkit-date-and-time-value]:text-left"
          />
        </label>
        {#if storedDates.settingStart?.valid === false}
          <p class="text-xs text-destructive">
            {m.settings_business_dates_stored_unreadable({
              value: String(storedDates.settingStart.value).slice(0, 40),
            })}
          </p>
        {/if}
        {#if startUsedYear !== null}
          <p class="text-xs text-muted-foreground">
            {m.settings_business_dates_start_used({ year: startUsedYear })}
          </p>
        {/if}
      </div>
      <div class="space-y-1">
        <label class="block text-sm font-medium">
          {m.opening_business_close_date()}
          <input
            type="date"
            name="jigyoCloseDate"
            autocomplete="off"
            bind:value={() => businessCloseDate, editCloseDate}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums supports-[-webkit-touch-callout:none]:appearance-none supports-[-webkit-touch-callout:none]:w-40 [&::-webkit-date-and-time-value]:text-left"
          />
        </label>
        {#if storedDates.settingClose?.valid === false}
          <p class="text-xs text-destructive">
            {m.settings_business_dates_stored_unreadable({
              value: String(storedDates.settingClose.value).slice(0, 40),
            })}
          </p>
        {/if}
        {#if closeReopens}
          <p class="text-xs text-muted-foreground">{m.settings_business_dates_close_reopen()}</p>
        {/if}
      </div>
    </section>

    <section class="space-y-3 border rounded-lg p-6 bg-card text-card-foreground">
      <h3 class="text-lg font-semibold">{m.opening_expense_title()}</h3>
      <p class="text-xs text-muted-foreground">{m.opening_expense_intro()}</p>
      <form
        onsubmit={(e) => {
          e.preventDefault();
          addExpense();
        }}
        class="flex flex-wrap gap-2 items-center"
      >
        <input
          type="text"
          name="openingKeihiTitle"
          aria-label={m.opening_expense_name_placeholder()}
          autocomplete="off"
          bind:value={expenseName}
          placeholder={m.opening_expense_name_placeholder()}
          class="flex-1 min-w-40 px-3 py-2 bg-background border rounded text-foreground text-sm"
        />
        <input
          type="number"
          name="openingKeihiAmount"
          autocomplete="off"
          aria-label={m.opening_amount_placeholder()}
          value={expenseAmount}
          oninput={assignInputString((v) => (expenseAmount = v))}
          min="0"
          step="1"
          placeholder={m.opening_amount_placeholder()}
          class="w-32 px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums text-right"
        />
        <button
          type="submit"
          class="px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90"
        >
          {m.settings_action_add()}
        </button>
      </form>
      {#if expenseAmountHint}
        <p class="text-xs text-destructive">{expenseAmountHint}</p>
      {/if}
      {#if expenses.length > 0}
        <ul class="text-sm divide-y divide-border/50">
          {#each expenses as ex, i}
            <li class="flex items-center justify-between py-1.5">
              <span>{ex.name}</span>
              <span class="flex items-center gap-3">
                <span class="font-mono">{formatJPY(ex.amount)}</span>
                <button
                  type="button"
                  onclick={() => removeExpense(i)}
                  class="text-xs text-destructive hover:underline"
                >
                  {m.settings_action_delete()}
                </button>
              </span>
            </li>
          {/each}
        </ul>
        <p class="text-sm font-semibold text-right">
          {m.opening_expense_total({ amount: formatJPY(String(expenseTotal)) })}
        </p>
        <div class="flex gap-4 text-sm">
          <label class="flex items-center gap-1">
            <input type="radio" bind:group={expenseAmortization} value="immediate" />
            {m.opening_expense_amortize_immediate()}
          </label>
          <label class="flex items-center gap-1">
            <input type="radio" bind:group={expenseAmortization} value="five-year" />
            {m.opening_expense_amortize_five_year()}
          </label>
          <label class="flex items-center gap-1">
            <input type="radio" bind:group={expenseAmortization} value="custom" />
            {m.opening_expense_amortize_custom()}
          </label>
        </div>
        {#if expenseAmortization === 'custom'}
          <input
            type="text"
            name="openingKeihiCustomAmortization"
            autocomplete="off"
            aria-label={m.opening_expense_custom_amount()}
            inputmode="numeric"
            value={customAmortizationAmount}
            oninput={assignInputString((v) => (customAmortizationAmount = v))}
            placeholder={m.opening_expense_custom_amount()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums w-40"
          />
          {#if isAmountInputInvalid(customAmortizationAmount) && !isJournalAmountTooLarge(customAmortizationAmount)}
            <p class="text-xs text-destructive">{m.common_amount_invalid()}</p>
          {:else if isJournalAmountTooLarge(customAmortizationAmount)}
            <p class="text-xs text-destructive">{m.common_amount_too_large()}</p>
          {/if}
        {/if}
      {/if}
    </section>

    <section class="space-y-3 border rounded-lg p-6 bg-card text-card-foreground">
      <h3 class="text-lg font-semibold">{m.opening_converted_title()}</h3>
      <p class="text-xs text-muted-foreground">{m.opening_converted_intro()}</p>
      <form
        onsubmit={(e) => {
          e.preventDefault();
          addConvertedAsset();
        }}
        class="space-y-2"
      >
        <input
          type="text"
          name="convertedAssetTitle"
          aria-label={m.settings_asset_name_placeholder()}
          autocomplete="off"
          bind:value={newAssetName}
          placeholder={m.settings_asset_name_placeholder()}
          class="w-full px-3 py-2 bg-background border rounded text-foreground text-sm"
        />
        <div class="flex flex-wrap gap-2 items-center">
          <input
            type="date"
            name="convertedAssetAcquisitionDate"
            autocomplete="off"
            aria-label={m.opening_converted_acq_date_title()}
            bind:value={newAssetAcqDate}
            title={m.opening_converted_acq_date_title()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums supports-[-webkit-touch-callout:none]:appearance-none supports-[-webkit-touch-callout:none]:w-40 [&::-webkit-date-and-time-value]:text-left"
          />
          <input
            type="number"
            name="convertedAssetAcquisitionCost"
            autocomplete="off"
            aria-label={m.settings_asset_cost_placeholder()}
            value={newAssetCost}
            oninput={assignInputString((v) => (newAssetCost = v))}
            min="0"
            step="1"
            placeholder={m.settings_asset_cost_placeholder()}
            class="flex-1 min-w-40 px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums text-right"
          />
          <input
            type="number"
            name="convertedAssetUsefulLife"
            autocomplete="off"
            aria-label={m.settings_asset_life_title()}
            value={newAssetLife}
            oninput={assignInputNumberOrEmpty((v) => (newAssetLife = v))}
            min="1"
            step="1"
            title={m.settings_asset_life_title()}
            class="w-20 px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums"
          />
          <select
            bind:value={newAssetAccount}
            name="convertedAssetAccount"
            aria-label={m.settings_asset_account_title()}
            title={m.settings_asset_account_title()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm"
          >
            {#each DEPRECIABLE_ASSET_ACCOUNTS as acc (acc.code)}
              <option value={acc.code}>{acc.code} {acc.name}</option>
            {/each}
          </select>
          <button
            type="submit"
            class="ml-auto px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90"
          >
            {m.settings_action_add()}
          </button>
        </div>
        {#if newAssetCostError}
          <p class="text-xs text-destructive">
            {m.settings_asset_cost_placeholder()}：{newAssetCostError}
          </p>
        {/if}
        {#if newAssetLifeError}
          <p class="text-xs text-destructive">
            {m.settings_asset_life_title()}：{newAssetLifeError}
          </p>
        {/if}
        {#if newAssetAcqDateError}
          <p class="text-xs text-destructive">{newAssetAcqDateError}</p>
        {/if}
      </form>
      {#if convertedAssets.length > 0}
        <ul class="space-y-3">
          {#each convertedAssets as row, i}
            {const basis = $derived(assetBasis(row))}
            {const basisResult = $derived(assetBasisResult(row))}
            <li class="border rounded p-3 text-sm space-y-1">
              <div class="flex items-center justify-between">
                <span class="font-medium">{row.name}</span>
                <button
                  type="button"
                  onclick={() => removeConvertedAsset(i)}
                  class="text-xs text-destructive hover:underline"
                >
                  {m.settings_action_delete()}
                </button>
              </div>
              {#if basisResult !== null && 'error' in basisResult}
                <p class="text-xs text-destructive">{basisResult.error}</p>
              {/if}
              {#if basis}
                <p class="text-muted-foreground">
                  {m.opening_converted_basis_result({
                    nonBusiness: formatJPY(basis.nonBusinessDepreciation.toString()),
                    basis: formatJPY(basis.businessStartBasis.toString()),
                  })}
                </p>
                {#if filingType === 'blue'}
                  {const eligible = $derived(smallAssetEligibleByAcquisition(row))}
                  <label class="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={row.applySmallAssetSpecial && eligible}
                      disabled={!eligible}
                      onchange={() => toggleSmallAssetSpecial(row)}
                    />
                    <span>
                      {m.opening_small_asset_apply_label()}
                      <span class="text-muted-foreground">
                        {m.opening_small_asset_threshold_note({
                          threshold: formatJPY(String(smallAssetThreshold(row.acquisitionDate))),
                        })}
                      </span>
                    </span>
                  </label>
                  <p class="text-xs text-warning">{m.opening_gray_area_warning()}</p>
                {/if}
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="border rounded-lg p-6 bg-card text-card-foreground">
      <button
        type="button"
        class="text-sm font-semibold"
        onclick={() => (showInventory = !showInventory)}
      >
        {showInventory ? '▾' : '▸'}
        {m.opening_inventory_title()}
      </button>
      {#if showInventory}
        <p class="text-xs text-muted-foreground mt-2">{m.opening_inventory_hint()}</p>
      {/if}
    </section>

    <section class="border rounded-lg p-6 bg-card text-card-foreground">
      <button
        type="button"
        class="text-sm font-semibold"
        onclick={() => (showDeposit = !showDeposit)}
      >
        {showDeposit ? '▾' : '▸'}
        {m.opening_deposit_title()}
      </button>
      {#if showDeposit}
        <p class="text-xs text-muted-foreground mt-2">{m.opening_deposit_hint()}</p>
      {/if}
    </section>

    <section class="space-y-3 border rounded-lg p-6 bg-card text-card-foreground">
      <h3 class="text-lg font-semibold">{m.opening_custom_title()}</h3>
      <form
        onsubmit={(e) => {
          e.preventDefault();
          addCustomItem();
        }}
        class="flex flex-wrap gap-2 items-center"
      >
        <input
          type="text"
          name="customItemTitle"
          aria-label={m.opening_custom_name_placeholder()}
          autocomplete="off"
          bind:value={customName}
          placeholder={m.opening_custom_name_placeholder()}
          class="flex-1 min-w-32 px-3 py-2 bg-background border rounded text-foreground text-sm"
        />
        <select
          bind:value={customAccount}
          name="customItemAccount"
          aria-label={m.opening_custom_account_placeholder()}
          class="px-3 py-2 bg-background border rounded text-foreground text-sm"
        >
          <option value="">{m.opening_custom_account_placeholder()}</option>
          {#each ledger.allAccounts as a (a.code)}
            <option value={a.code}>{a.code} {a.name}</option>
          {/each}
        </select>
        <select
          bind:value={customSide}
          name="customItemSide"
          aria-label={m.opening_custom_side_label()}
          class="px-3 py-2 bg-background border rounded text-foreground text-sm"
        >
          <option value="debit">{m.opening_custom_side_debit()}</option>
          <option value="credit">{m.opening_custom_side_credit()}</option>
        </select>
        <input
          type="number"
          name="customItemAmount"
          autocomplete="off"
          aria-label={m.opening_amount_placeholder()}
          value={customAmount}
          oninput={assignInputString((v) => (customAmount = v))}
          min="0"
          step="1"
          placeholder={m.opening_amount_placeholder()}
          class="w-32 px-3 py-2 bg-background border rounded text-foreground text-sm tabular-nums text-right"
        />
        <button
          type="submit"
          class="px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90"
        >
          {m.settings_action_add()}
        </button>
      </form>
      {#if customAmountHint}
        <p class="text-xs text-destructive">{customAmountHint}</p>
      {/if}
      {#if customItems.length > 0}
        <ul class="text-sm divide-y divide-border/50">
          {#each customItems as c, i}
            <li class="flex items-center justify-between py-1.5">
              <span>{c.name}（{c.accountCode}）</span>
              <span class="flex items-center gap-3">
                <span class="font-mono">{formatJPY(c.amount)}</span>
                <button
                  type="button"
                  onclick={() => removeCustomItem(i)}
                  class="text-xs text-destructive hover:underline"
                >
                  {m.settings_action_delete()}
                </button>
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <div class="flex flex-wrap items-center justify-end gap-2">
      {#if blockedReason}
        <p data-testid="opening-blocked-reason" class="text-sm text-muted-foreground">
          {blockedReason}
        </p>
      {/if}
      <button
        type="button"
        disabled={blockedReason !== ''}
        onclick={() => (step = 'preview')}
        class="px-6 py-2 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
      >
        {m.opening_action_preview()}
      </button>
    </div>
  {:else if step === 'preview'}
    <section class="space-y-3 border rounded-lg p-6 bg-card text-card-foreground">
      <h3 class="text-lg font-semibold">
        {hasAnyItem ? m.opening_preview_title() : m.opening_dates_only_title()}
      </h3>
      {#if hasAnyItem}
        <p class="text-sm">{m.opening_preview_start_date({ date: businessStartDate })}</p>
      {/if}
      {#if expenses.length > 0}
        <p class="text-sm">
          {m.opening_preview_expense({ amount: formatJPY(String(expenseTotal)) })}
        </p>
      {/if}
      {#if convertedAssets.length > 0}
        <p class="text-sm">{m.opening_preview_assets({ count: convertedAssets.length })}</p>
      {/if}
      {#if customItems.length > 0}
        <p class="text-sm">{m.opening_preview_custom({ count: customItems.length })}</p>
      {/if}
      {#each preview.changes as line, i (i)}
        <p class="text-sm tabular-nums">{line}</p>
      {/each}
      {#each preview.warnings as line, i (i)}
        <p class="text-sm text-warning">{line}</p>
      {/each}
      {#if preview.note}
        <p class="text-sm text-muted-foreground">{preview.note}</p>
      {/if}
      {#if convertedAssetErrors.length > 0}
        <p class="text-sm text-destructive">{convertedAssetErrors.join(' / ')}</p>
      {:else if error}
        <p data-testid="opening-error" class="text-sm text-destructive">{error}</p>
        {#if writeFailed}
          <p
            data-testid="opening-write-failed-nothing-changed"
            class="text-sm text-muted-foreground"
          >
            {m.opening_write_failed_nothing_changed()}
          </p>
        {/if}
      {:else if canRedo && !generating}
        <p data-testid="opening-error" class="text-sm text-destructive">
          {m.opening_already_exists()}
        </p>
      {/if}
      {#if canRedo}
        <button
          type="button"
          onclick={openRedo}
          disabled={generating || dateSources.status !== 'ready'}
          class="px-4 py-2 border rounded hover:bg-accent disabled:opacity-50"
        >
          {m.opening_redo_button()}
        </button>
      {/if}
      <div class="flex justify-end gap-2">
        <button
          type="button"
          onclick={() => (step = 'form')}
          class="px-4 py-2 border rounded hover:bg-accent"
        >
          {m.opening_action_back()}
        </button>
        <button
          type="button"
          disabled={generating || convertedAssetErrors.length > 0 || dateSources.status !== 'ready'}
          onclick={handleGenerate}
          class="px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
        >
          {hasAnyItem ? m.opening_action_confirm() : m.settings_action_save()}
        </button>
      </div>
    </section>
  {:else if savedDatesOnly}
    <section class="space-y-3 border rounded-lg p-6 bg-card text-card-foreground text-center">
      <p class="text-sm">{m.opening_dates_only_done()}</p>
      <a
        href="/settings"
        {@attach link}
        class="inline-block px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90"
      >
        {m.opening_dates_only_go_settings()}
      </a>
    </section>
  {:else}
    <section class="space-y-3 border rounded-lg p-6 bg-card text-card-foreground text-center">
      <p class="text-sm">{m.opening_done_message()}</p>
      <a
        href="/journal"
        {@attach link}
        class="inline-block px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90"
      >
        {m.nav_journal()}
      </a>
    </section>
  {/if}
</div>

<AlertDialog.Root
  open={redoConfirmOpen}
  onOpenChange={(o: boolean) => {
    if (!o) {
      cancelFlow();
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{m.opening_redo_confirm_title()}</AlertDialog.Title>
      <AlertDialog.Description>
        {m.opening_redo_confirm_desc(redoTarget)}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action onclick={handleRedo}>
        {m.opening_redo_confirm_action()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<AlertDialog.Root
  open={crossYearOpen}
  onOpenChange={(o: boolean) => {
    if (!o) {
      cancelFlow();
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{m.opening_cross_year_title()}</AlertDialog.Title>
      <AlertDialog.Description>
        {m.opening_cross_year_desc({
          years: crossYear.years.join('、'),
          year: crossYear.year,
        })}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer class="sm:flex-col-reverse">
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action onclick={chooseRestart} class="h-auto min-h-9 whitespace-normal py-1.5">
        {m.opening_cross_year_restart({ year: crossYear.latest })}
      </AlertDialog.Action>
      <AlertDialog.Action
        onclick={chooseChangeStart}
        class="h-auto min-h-9 whitespace-normal py-1.5"
      >
        {m.opening_cross_year_change({ year: crossYear.latest })}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<AlertDialog.Root
  open={depreciationConfirm !== null}
  onOpenChange={(o: boolean) => {
    if (!o) {
      answerDepreciation(false);
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{m.settings_business_dates_confirm_title()}</AlertDialog.Title>
      <AlertDialog.Description>
        {m.settings_business_dates_confirm_desc()}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action onclick={() => answerDepreciation(true)}>
        {m.settings_business_dates_confirm_action()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<AlertDialog.Root
  open={restoreOpen}
  onOpenChange={(o: boolean) => {
    if (!o) {
      restoreOpen = false;
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>
        {m.opening_restore_confirm_title({ year: restoreTarget?.year ?? 0 })}
      </AlertDialog.Title>
      <AlertDialog.Description>
        {m.opening_restore_confirm_desc()}
      </AlertDialog.Description>
    </AlertDialog.Header>
    {#if restoreTarget !== null}
      <ul data-testid="opening-restore-confirm" class="text-sm space-y-0.5">
        {#each restoreTarget.preview.entries as e (e.id)}
          <li>
            {m.opening_restore_entry_row({
              description: e.description,
              amount: e.amount !== undefined ? formatJPY(e.amount) : m.common_dash(),
            })}
          </li>
        {/each}
      </ul>
      {#if restoreDateNotice(restoreTarget.preview)}
        <p class="text-sm text-warning">{restoreDateNotice(restoreTarget.preview)}</p>
      {/if}
    {/if}
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action data-testid="opening-restore-confirm-action" onclick={confirmRestore}>
        {m.opening_restore_confirm_action()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<AlertDialog.Root
  open={dismissOpen}
  onOpenChange={(o: boolean) => {
    if (!o) {
      dismissOpen = false;
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>
        {m.opening_interrupted_dismiss_confirm_title({ year: dismissYear ?? 0 })}
      </AlertDialog.Title>
      <AlertDialog.Description>
        {m.opening_interrupted_dismiss_confirm_desc()}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action data-testid="opening-dismiss-confirm-action" onclick={confirmDismiss}>
        {m.opening_interrupted_dismiss()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
