<script lang="ts">
  import { clearUnsavedGuard, setUnsavedGuard } from '../router.svelte';
  import { untrack } from 'svelte';
  import { db } from '../db';
  import { D, formatJPY } from '../lib/decimal';
  import {
    amountInputError,
    isAmountInputInvalid,
    parseAmountInput,
    parseIntegerInput,
  } from '../lib/amount-input';
  import { newId } from '../lib/id';
  import {
    isProcessingYear,
    PROCESSING_YEAR_MAX,
    PROCESSING_YEAR_MIN,
  } from '../lib/initial-processing-year';
  import { assignInputNumberOrEmpty } from '../lib/number-input';
  import { getSetting } from '../lib/settings';
  import { describeStorageError } from '../lib/storage-error';
  import { buildPL } from '../domain/reports';
  import { loadEffectiveBusinessDates } from '../domain/depreciation';
  import {
    computeIncomeDeductions,
    computeIncomeTax,
    isRaisedLifeInsuranceEligible,
    singleParentOrWidowIncomeLimit,
    workingStudentIncomeLimit,
  } from '../tax-schema/2026/income-deductions';
  import {
    PENSION_SALARY_CAP_FIRST_YEAR,
    totalWithholdingTax,
  } from '../tax-schema/2026/other-income';
  import {
    businessFamilyEmployeeDeductionResultForOutput,
    generalIncomeOf,
    publicPensionIncomeOf,
    realEstateFamilyEmployeeDeductionResult,
    totalIncomeAmount,
  } from '../tax-schema/2026/xtx-mapping-koa020';
  import {
    NO_FIXED_ASSET_TRANSFER,
    aggregateIncomeAmount,
    legalTotalIncomeAmount,
    resolveFixedAssetTransfer,
    totalIncomeAmountEtc,
    type FixedAssetTransfer,
  } from '../tax-schema/2026/general-income';
  import { familyEmployeeExclusion } from '../tax-schema/2026/family-employee-deduction';
  import type {
    FamilyEmployeeRelation,
    PersonalDeductionDependent,
    PersonalDeductionFamilyEmployee,
    PersonalDeductionInput,
    GeneralTransferItem,
    RealEstateLoanInterestPaidDetail,
    RealEstateProfessionalFeeDetail,
    RealEstateRentPaidDetail,
    RelativeDisability,
    StoredFilingNotices,
    StoredMethodApplication,
  } from '../db/types';
  import type { AoiroDeductionKind } from '../tax-schema/2026/aoiro-deduction';
  import { personalDeductionsToCtx, type FilingType } from '../tax-schema/2026/xtx';
  import {
    ADOPTED_YEAR_MIN,
    FILING_NOTICE_YEAR_MAX,
    type FilingNoticeRequiredField,
    isFilingNoticeDate,
    isFilingNoticeTextTooLong,
    missingFilingNoticeFields,
    validatePersonalDeductions,
  } from '../domain/stored-value-checks';
  import {
    ASSET_CLASS_MAX,
    BUSINESS_OR_ASSET_TYPE_MAX,
    CURRENT_METHOD_MAX,
    MEMO_MAX,
    NEW_METHOD_MAX,
  } from '../tax-schema/2026/xtx-filing-notices';
  import { ledger } from '../stores/ledger.svelte';
  import { m } from '../paraglide/messages';
  // 処理年度の変更には追従しない。年度が変わると欄を読み直すため、未保存の入力が消える。
  let year = $state(ledger.currentYear);

  let socialInsurancePaid = $state('0');
  let smallBusinessMutualAidPaid = $state('0');
  let lifeNewGeneral = $state('0');
  let lifeOldGeneral = $state('0');
  let lifeNewMedical = $state('0');
  let lifeNewPension = $state('0');
  let lifeOldPension = $state('0');
  let earthquakeInsurancePaid = $state('0');
  let oldLongTermInsurancePaid = $state('0');
  let medicalExpensePaid = $state('0');
  let medicalInsuranceReimbursement = $state('0');
  let donationAmount = $state('0');
  let casualtyLossDeduction = $state('0');
  let isDisabled = $state(false);
  let isSpecialDisabled = $state(false);
  let isSingleParent = $state(false);
  let isWidow = $state(false);
  let isWorkingStudent = $state(false);
  let hasSpouse = $state(false);
  let spouseIncome = $state('0');
  let spouseAge = $state<number | undefined>(40);
  let spouseDisability = $state<RelativeDisability>('none');
  let dependents = $state<
    Array<{
      id: string;
      name: string;
      age: number | undefined;
      totalIncome: string;
      livesWithLinealAscendant: boolean;
      disability: RelativeDisability;
      claimedByOther: boolean;
    }>
  >([]);
  let familyEmployees = $state<
    Array<{
      id: string;
      name: string;
      relation: FamilyEmployeeRelation;
      age: number | undefined;
      monthsWorked: number | undefined;
      incomeType: 'business' | 'realEstate';
    }>
  >([]);
  let dividendDeductionAmount = $state('0');
  let mortgageDeductionAmount = $state('0');
  let politicalDonationCreditAmount = $state('0');
  let housingRenovationCreditAmount = $state('0');
  let foreignTaxCreditAmount = $state('0');
  let otherTaxCreditAmount = $state('0');
  let disasterExemptionAmount = $state('0');
  let hasSalaryIncome = $state(false);
  let salaryPaidAmount = $state('0');
  let salaryWithholdingTax = $state('0');
  let salaryLastPaymentBeforeDecember = $state(false);
  let publicPensionAmount = $state('0');
  let publicPensionMode = $state<'income' | 'revenue'>('income');
  let publicPensionRevenue = $state('0');
  let publicPensionAge65 = $state(false);
  let otherMiscIncomeAmount = $state('0');
  let otherMiscExpenses = $state('0');
  let otherWithholdingTaxPaid = $state('0');
  let homeWorker = $state(false);
  let priorPriorBusinessRevenue = $state('0');
  let priorPriorRealEstateRevenue = $state('0');
  let interestAmount = $state('0');
  let interestWithholding = $state('0');
  let dividendRevenue = $state('0');
  let dividendDebtInterest = $state('0');
  let dividendWithholding = $state('0');
  let transferItems = $state<
    Array<{
      id: string;
      term: GeneralTransferItem['term'];
      revenue: string;
      acquisitionCost: string;
      expenses: string;
      nonEssential: boolean;
    }>
  >([]);
  let occasionalRevenue = $state('0');
  let occasionalExpenses = $state('0');
  let occasionalWithholding = $state('0');
  let occasionalCategory = $state('');
  let occasionalPayerName = $state('');
  let occasionalPayerAddress = $state('');

  let realEstateBusinessScale = $state(false);
  let realEstateLandLoanInterest = $state('0');
  let realEstateRentPaid = $state<Array<RealEstateRentPaidDetail & { id: string }>>([]);
  let realEstateLoanInterestPaid = $state<Array<RealEstateLoanInterestPaidDetail & { id: string }>>(
    [],
  );
  let realEstateProfessionalFeesPaid = $state<
    Array<RealEstateProfessionalFeeDetail & { id: string }>
  >([]);

  function addRealEstateRentPaid() {
    realEstateRentPaid = [...realEstateRentPaid, { id: newId(), amount: '0' }];
  }
  function removeRealEstateRentPaid(id: string) {
    realEstateRentPaid = realEstateRentPaid.filter((r) => r.id !== id);
  }
  function addRealEstateLoanInterestPaid() {
    realEstateLoanInterestPaid = [...realEstateLoanInterestPaid, { id: newId(), amount: '0' }];
  }
  function removeRealEstateLoanInterestPaid(id: string) {
    realEstateLoanInterestPaid = realEstateLoanInterestPaid.filter((r) => r.id !== id);
  }
  function addRealEstateProfessionalFeesPaid() {
    realEstateProfessionalFeesPaid = [
      ...realEstateProfessionalFeesPaid,
      { id: newId(), amount: '0' },
    ];
  }
  function removeRealEstateProfessionalFeesPaid(id: string) {
    realEstateProfessionalFeesPaid = realEstateProfessionalFeesPaid.filter((r) => r.id !== id);
  }

  type NoticeAppDraft = {
    id: string;
    kind: StoredMethodApplication['kind'];
    assetType: StoredMethodApplication['assetType'];
    businessOrAssetType: string;
    assetClass: string;
    newMethod: string;
    currentMethod: string;
    currentAdoptedYear: number | undefined;
    memo: string;
  };
  type NoticePartDraft = { closureChecked: boolean; closureDate: string; apps: NoticeAppDraft[] };
  type NoticePartKey = 'business' | 'realEstate';
  const FILING_NOTICES_FIRST_YEAR = 2026;
  const NOTICE_KINDS: StoredMethodApplication['kind'][] = ['notice', 'change'];
  const NOTICE_ASSET_TYPES: StoredMethodApplication['assetType'][] = [
    'inventory',
    'securities',
    'crypto',
    'depreciable',
  ];
  const NOTICE_TEXT_FIELDS = [
    ['businessOrAssetType', BUSINESS_OR_ASSET_TYPE_MAX],
    ['assetClass', ASSET_CLASS_MAX],
    ['newMethod', NEW_METHOD_MAX],
    ['currentMethod', CURRENT_METHOD_MAX],
    ['memo', MEMO_MAX],
  ] as const;
  const emptyNoticePart = (): NoticePartDraft => ({
    closureChecked: false,
    closureDate: '',
    apps: [],
  });
  let withdrawalChecked = $state(false);
  let withdrawalYear = $state<number | undefined>(undefined);
  let businessNotices = $state<NoticePartDraft>(emptyNoticePart());
  let realEstateNotices = $state<NoticePartDraft>(emptyNoticePart());
  let businessCloseDateSetting = $state('');

  function addNoticeApp(part: NoticePartDraft) {
    part.apps = [
      ...part.apps,
      {
        id: newId(),
        kind: 'notice',
        assetType: 'inventory',
        businessOrAssetType: '',
        assetClass: '',
        newMethod: '',
        currentMethod: '',
        currentAdoptedYear: undefined,
        memo: '',
      },
    ];
  }
  function removeNoticeApp(part: NoticePartDraft, id: string) {
    part.apps = part.apps.filter((a) => a.id !== id);
  }
  // 廃業日の既定値は設定の廃業日。本年分でないときは入れない
  function toggleClosure(part: NoticePartDraft, key: NoticePartKey, checked: boolean) {
    part.closureChecked = checked;
    if (
      checked &&
      key === 'business' &&
      part.closureDate === '' &&
      businessCloseDateSetting.startsWith(`${year}-`)
    ) {
      part.closureDate = businessCloseDateSetting;
    }
  }
  function toggleWithdrawal(checked: boolean) {
    withdrawalChecked = checked;
    if (checked && withdrawalYear === undefined) {
      withdrawalYear = withdrawalRange.min;
    }
  }

  let saved = $state(false);
  // 保存済みの値のうち読めない欄。.xtx は同じ判定で止まるため、ここでも名前を示す
  let storedIssues = $state<string[]>([]);
  let saveError = $state('');
  // 最後に保存した内容の署名。null の間は読み込み前なので未保存扱いにしない。
  let savedSnapshot = $state<string | null>(null);
  // 年度切替の非同期ロードが完了した年度。loadedYear !== year の間は旧年度の編集値を
  // 抱えたままなので保存を禁じる（新年度キーへの誤書き込み防止）。
  let loadedYear = $state<number | null>(null);
  // 年度欄が空・範囲外の間は year を直前の値のまま残し、保存だけを止める
  let yearInvalid = $state(false);
  // 年度の帳簿を読み込めなかったときの理由。この間は試算に前の年度の値を使わず、保存もしない
  let loadError = $state('');
  // 素早い年度往復で後着の旧 promise が新年度の表示を上書きしないための世代トークン。
  let loadToken = 0;
  // 年度ごとに DB/設定から読み込む値（利用者の入力欄とは独立、年度切替時のみ再取得）。
  let plCache = $state<Awaited<ReturnType<typeof buildPL>> | null>(null);
  let realEstatePlCache = $state<Awaited<ReturnType<typeof buildPL>> | undefined>(undefined);
  let filingTypeCache = $state<FilingType>('blue');
  let aoiroDeductionKindCache = $state<AoiroDeductionKind>('electronic');
  let cashBasisCache = $state(false);
  let fixedAssetTransferCache = $state.raw<FixedAssetTransfer>(NO_FIXED_ASSET_TRANSFER);

  function resetForm() {
    socialInsurancePaid = '0';
    smallBusinessMutualAidPaid = '0';
    lifeNewGeneral = '0';
    lifeOldGeneral = '0';
    lifeNewMedical = '0';
    lifeNewPension = '0';
    lifeOldPension = '0';
    earthquakeInsurancePaid = '0';
    oldLongTermInsurancePaid = '0';
    medicalExpensePaid = '0';
    medicalInsuranceReimbursement = '0';
    donationAmount = '0';
    casualtyLossDeduction = '0';
    isDisabled = false;
    isSpecialDisabled = false;
    isSingleParent = false;
    isWidow = false;
    isWorkingStudent = false;
    hasSpouse = false;
    spouseIncome = '0';
    spouseAge = 40;
    spouseDisability = 'none';
    dependents = [];
    familyEmployees = [];
    dividendDeductionAmount = '0';
    mortgageDeductionAmount = '0';
    politicalDonationCreditAmount = '0';
    housingRenovationCreditAmount = '0';
    foreignTaxCreditAmount = '0';
    otherTaxCreditAmount = '0';
    disasterExemptionAmount = '0';
    hasSalaryIncome = false;
    salaryPaidAmount = '0';
    salaryWithholdingTax = '0';
    salaryLastPaymentBeforeDecember = false;
    publicPensionAmount = '0';
    publicPensionMode = 'income';
    publicPensionRevenue = '0';
    publicPensionAge65 = false;
    otherMiscIncomeAmount = '0';
    otherMiscExpenses = '0';
    otherWithholdingTaxPaid = '0';
    homeWorker = false;
    priorPriorBusinessRevenue = '0';
    priorPriorRealEstateRevenue = '0';
    interestAmount = '0';
    interestWithholding = '0';
    dividendRevenue = '0';
    dividendDebtInterest = '0';
    dividendWithholding = '0';
    transferItems = [];
    occasionalRevenue = '0';
    occasionalExpenses = '0';
    occasionalWithholding = '0';
    occasionalCategory = '';
    occasionalPayerName = '';
    occasionalPayerAddress = '';
    realEstateBusinessScale = false;
    realEstateLandLoanInterest = '0';
    realEstateRentPaid = [];
    realEstateLoanInterestPaid = [];
    realEstateProfessionalFeesPaid = [];
    withdrawalChecked = false;
    withdrawalYear = undefined;
    businessNotices = emptyNoticePart();
    realEstateNotices = emptyNoticePart();
  }

  function noticePartFromStored(part: StoredFilingNotices | undefined): NoticePartDraft {
    if (!part) {
      return emptyNoticePart();
    }
    const text = (v: unknown): string => (typeof v === 'string' ? v : '');
    return {
      closureChecked: part.closureDate !== undefined,
      closureDate: text(part.closureDate),
      apps: part.methodApplications.map((a) => ({
        id: newId(),
        kind: NOTICE_KINDS.includes(a.kind) ? a.kind : 'notice',
        assetType: NOTICE_ASSET_TYPES.includes(a.assetType) ? a.assetType : 'inventory',
        businessOrAssetType: text(a.businessOrAssetType),
        assetClass: text(a.assetClass),
        newMethod: text(a.newMethod),
        currentMethod: text(a.currentMethod),
        currentAdoptedYear:
          typeof a.currentAdoptedYear === 'number' ? a.currentAdoptedYear : undefined,
        memo: text(a.memo),
      })),
    };
  }

  function isLoadableShape(stored: PersonalDeductionInput): boolean {
    const v = stored as unknown as Record<string, unknown>;
    const isObj = (x: unknown) => typeof x === 'object' && x !== null && !Array.isArray(x);
    const isObjArray = (x: unknown) => Array.isArray(x) && x.every(isObj);
    const re = v.realEstateIncome as Record<string, unknown> | null | undefined;
    const fn = v.filingNotices as Record<string, unknown> | null | undefined;
    const isNoticePart = (x: unknown) =>
      x == null || (isObj(x) && isObjArray((x as Record<string, unknown>).methodApplications));
    return (
      isObj(v.lifeInsurance) &&
      isObjArray(v.dependents) &&
      (v.familyEmployees == null || isObjArray(v.familyEmployees)) &&
      (!v.spouse || isObj(v.spouse)) &&
      (v.generalTransferIncome == null || isObjArray(v.generalTransferIncome)) &&
      ['interestIncome', 'dividendIncome', 'occasionalIncome'].every(
        (k) => v[k] == null || isObj(v[k]),
      ) &&
      (!re ||
        (isObj(re) &&
          ['rentPaid', 'loanInterestPaid', 'professionalFeesPaid'].every(
            (k) => !re[k] || isObjArray(re[k]),
          ))) &&
      (fn == null || (isObj(fn) && isNoticePart(fn.business) && isNoticePart(fn.realEstate)))
    );
  }

  function loadFromStored(stored: PersonalDeductionInput) {
    socialInsurancePaid = stored.socialInsurancePaid;
    smallBusinessMutualAidPaid = stored.smallBusinessMutualAidPaid;
    lifeNewGeneral = stored.lifeInsurance.newGeneral ?? '0';
    lifeOldGeneral = stored.lifeInsurance.oldGeneral ?? '0';
    lifeNewMedical = stored.lifeInsurance.newMedical ?? '0';
    lifeNewPension = stored.lifeInsurance.newPension ?? '0';
    lifeOldPension = stored.lifeInsurance.oldPension ?? '0';
    earthquakeInsurancePaid = stored.earthquakeInsurancePaid;
    oldLongTermInsurancePaid = stored.oldLongTermInsurancePaid;
    medicalExpensePaid = stored.medicalExpensePaid;
    medicalInsuranceReimbursement = stored.medicalInsuranceReimbursement;
    donationAmount = stored.donationAmount;
    casualtyLossDeduction = stored.casualtyLossDeduction;
    isDisabled = stored.isDisabled;
    isSpecialDisabled = stored.isSpecialDisabled;
    isSingleParent = stored.isSingleParent;
    isWidow = stored.isWidow;
    isWorkingStudent = stored.isWorkingStudent;
    hasSpouse = !!stored.spouse;
    spouseIncome = stored.spouse?.totalIncome ?? '0';
    spouseAge = stored.spouse?.age ?? 40;
    spouseDisability = stored.spouse?.disability ?? 'none';
    dependents = stored.dependents.map((d) => ({
      id: d.id,
      name: d.name,
      age: d.age,
      totalIncome: d.totalIncome,
      livesWithLinealAscendant: d.livesWithLinealAscendant ?? false,
      disability: d.disability ?? 'none',
      claimedByOther: d.claimedByOther ?? false,
    }));
    familyEmployees = (stored.familyEmployees ?? []).map((f) => ({
      id: f.id,
      name: f.name,
      relation: f.relation,
      age: f.age,
      monthsWorked: f.monthsWorked,
      incomeType: f.incomeType ?? 'business',
    }));
    dividendDeductionAmount = stored.dividendDeductionAmount ?? '0';
    mortgageDeductionAmount = stored.mortgageDeductionAmount ?? '0';
    politicalDonationCreditAmount = stored.politicalDonationCreditAmount ?? '0';
    housingRenovationCreditAmount = stored.housingRenovationCreditAmount ?? '0';
    foreignTaxCreditAmount = stored.foreignTaxCreditAmount ?? '0';
    otherTaxCreditAmount = stored.otherTaxCreditAmount ?? '0';
    disasterExemptionAmount = stored.disasterExemptionAmount ?? '0';
    hasSalaryIncome = !!stored.salaryIncome;
    salaryPaidAmount = stored.salaryIncome?.paidAmount ?? '0';
    salaryWithholdingTax = stored.salaryIncome?.withholdingTax ?? '0';
    salaryLastPaymentBeforeDecember = stored.salaryIncome?.lastPaymentBeforeDecember ?? false;
    publicPensionAmount = stored.miscIncome?.publicPensionAmount ?? '0';
    publicPensionMode = stored.miscIncome?.publicPensionInputMode ?? 'income';
    publicPensionRevenue = stored.miscIncome?.publicPensionRevenue ?? '0';
    publicPensionAge65 = stored.miscIncome?.publicPensionAge65OrOver ?? false;
    otherMiscIncomeAmount = stored.miscIncome?.otherIncome ?? '0';
    otherMiscExpenses = stored.miscIncome?.otherExpenses ?? '0';
    otherWithholdingTaxPaid = stored.otherWithholdingTax ?? '0';
    homeWorker = stored.homeWorker ?? false;
    priorPriorBusinessRevenue = stored.priorPriorBusinessRevenue ?? '0';
    priorPriorRealEstateRevenue = stored.priorPriorRealEstateRevenue ?? '0';
    interestAmount = stored.interestIncome?.amount ?? '0';
    interestWithholding = stored.interestIncome?.withholdingTax ?? '0';
    dividendRevenue = stored.dividendIncome?.revenue ?? '0';
    dividendDebtInterest = stored.dividendIncome?.debtInterest ?? '0';
    dividendWithholding = stored.dividendIncome?.withholdingTax ?? '0';
    transferItems = (stored.generalTransferIncome ?? []).map((i) => ({
      id: newId(),
      term: i.term,
      revenue: i.revenue,
      acquisitionCost: i.acquisitionCost ?? '0',
      expenses: i.expenses ?? '0',
      nonEssential: i.nonEssential ?? false,
    }));
    occasionalRevenue = stored.occasionalIncome?.revenue ?? '0';
    occasionalExpenses = stored.occasionalIncome?.expenses ?? '0';
    occasionalWithholding = stored.occasionalIncome?.withholdingTax ?? '0';
    occasionalCategory = stored.occasionalIncome?.category ?? '';
    occasionalPayerName = stored.occasionalIncome?.payerName ?? '';
    occasionalPayerAddress = stored.occasionalIncome?.payerAddress ?? '';
    realEstateBusinessScale = stored.realEstateIncome?.businessScale ?? false;
    realEstateLandLoanInterest = stored.realEstateIncome?.landLoanInterestAmount ?? '0';
    realEstateRentPaid = (stored.realEstateIncome?.rentPaid || []).map((r) => ({
      ...r,
      id: newId(),
    }));
    realEstateLoanInterestPaid = (stored.realEstateIncome?.loanInterestPaid || []).map((r) => ({
      ...r,
      id: newId(),
    }));
    realEstateProfessionalFeesPaid = (stored.realEstateIncome?.professionalFeesPaid || []).map(
      (r) => ({
        ...r,
        id: newId(),
      }),
    );
    const notices = stored.filingNotices;
    withdrawalChecked = notices?.blueReturnWithdrawalYear !== undefined;
    withdrawalYear =
      typeof notices?.blueReturnWithdrawalYear === 'number'
        ? notices.blueReturnWithdrawalYear
        : undefined;
    businessNotices = noticePartFromStored(notices?.business);
    realEstateNotices = noticePartFromStored(notices?.realEstate);
  }

  $effect(() => {
    const yr = year;
    const gen = ++loadToken;
    saved = false;
    loadedYear = null;
    loadError = '';
    (async () => {
      try {
        await loadYear(yr, gen);
      } catch (e) {
        if (gen !== loadToken) {
          return;
        }
        plCache = null;
        realEstatePlCache = undefined;
        loadError = describeStorageError(e);
      }
    })();
  });

  async function loadYear(yr: number, gen: number): Promise<void> {
    const stored = await db.personalDeductions.get(yr);
    if (gen !== loadToken) {
      return;
    }
    storedIssues = stored ? validatePersonalDeductions(stored) : [];
    // 形が壊れた記録（復元データ）は欄へ写すと例外になるため、写さずに空の入力から始める
    if (stored && isLoadableShape(stored)) {
      loadFromStored(stored);
    } else {
      resetForm();
    }
    const pl = await buildPL(yr);
    const filingType = ((await getSetting('filingType')) ?? 'blue') as FilingType;
    const aoiroDeductionKind = ((await getSetting('aoiroDeductionKind')) ??
      'electronic') as AoiroDeductionKind;
    const cashBasisElection = (await getSetting('cashBasisElection')) ?? false;
    const closeDate = (await getSetting('businessCloseDate')) ?? '';
    const realEstatePl = ledger.realEstateIncomeEnabled
      ? await buildPL(yr, undefined, 'realEstate')
      : undefined;
    const fixedAssetTransfer = await resolveFixedAssetTransfer(
      await db.fixedAssets.toArray(),
      yr,
      loadEffectiveBusinessDates,
    );
    if (gen !== loadToken) {
      return;
    }
    plCache = pl;
    fixedAssetTransferCache = fixedAssetTransfer;
    filingTypeCache = filingType;
    aoiroDeductionKindCache = aoiroDeductionKind;
    cashBasisCache = cashBasisElection;
    businessCloseDateSetting = closeDate;
    realEstatePlCache = realEstatePl;
    loadedYear = yr;
    // untrack しないと全入力欄がこの effect の依存になり、打鍵ごとに再ロードされる。
    savedSnapshot = untrack(() => draftSignature);
  }

  function addDependent() {
    dependents = [
      ...dependents,
      {
        id: newId(),
        name: '',
        age: 18,
        totalIncome: '0',
        livesWithLinealAscendant: false,
        disability: 'none',
        claimedByOther: false,
      },
    ];
  }

  function removeDependent(id: string) {
    dependents = dependents.filter((d) => d.id !== id);
  }

  function addTransferItem() {
    transferItems = [
      ...transferItems,
      {
        id: newId(),
        term: 'short',
        revenue: '0',
        acquisitionCost: '0',
        expenses: '0',
        nonEssential: false,
      },
    ];
  }

  function removeTransferItem(id: string) {
    transferItems = transferItems.filter((i) => i.id !== id);
  }

  function addFamilyEmployee() {
    familyEmployees = [
      ...familyEmployees,
      {
        id: newId(),
        name: '',
        relation: 'other',
        age: 18,
        monthsWorked: 12,
        incomeType: 'business',
      },
    ];
  }

  function removeFamilyEmployee(id: string) {
    familyEmployees = familyEmployees.filter((f) => f.id !== id);
  }
  function noticePartToStored(part: NoticePartDraft): StoredFilingNotices | undefined {
    const closure = part.closureChecked && part.closureDate !== '';
    if (!closure && part.apps.length === 0) {
      return undefined;
    }
    return {
      ...(closure ? { closureDate: part.closureDate } : {}),
      methodApplications: part.apps.map((a): StoredMethodApplication => ({
        kind: a.kind,
        assetType: a.assetType,
        businessOrAssetType: a.businessOrAssetType,
        assetClass: a.assetClass,
        newMethod: a.newMethod,
        ...(a.currentMethod !== '' ? { currentMethod: a.currentMethod } : {}),
        ...(a.currentAdoptedYear !== undefined ? { currentAdoptedYear: a.currentAdoptedYear } : {}),
        ...(a.memo !== '' ? { memo: a.memo } : {}),
      })),
    };
  }
  const noticesVisible = $derived(year >= FILING_NOTICES_FIRST_YEAR);
  const filingNoticesDraft = $derived.by((): PersonalDeductionInput['filingNotices'] => {
    if (!noticesVisible) {
      return undefined;
    }
    const withdrawal = withdrawalChecked ? withdrawalYear : undefined;
    const business = noticePartToStored(businessNotices);
    const realEstate = ledger.realEstateIncomeEnabled
      ? noticePartToStored(realEstateNotices)
      : undefined;
    if (withdrawal === undefined && !business && !realEstate) {
      return undefined;
    }
    return {
      ...(withdrawal !== undefined ? { blueReturnWithdrawalYear: withdrawal } : {}),
      ...(business ? { business } : {}),
      ...(realEstate ? { realEstate } : {}),
    };
  });
  // 保存用（文字列）と試算用（Decimal）の二重管理を避けるため、まずこの文字列形状を
  // 1箇所で組み立て、personalDeductionsToCtx() で試算用 Decimal 形状に変換する
  // （xtx.ts 側と同じ変換ロジックを共有し、保存内容と試算・.xtx 出力の食い違いを防ぐ）。
  // 何も入力していない欄は保存しない（保存済みの記録と .xtx は新しい欄を使わない利用者では変わらない）
  const isBlank = (...values: string[]) => values.every((v) => v === '0' || v === '');
  const recordDraft = $derived<Omit<PersonalDeductionInput, 'year' | 'updatedAt'>>({
    socialInsurancePaid,
    smallBusinessMutualAidPaid,
    lifeInsurance: {
      newGeneral: lifeNewGeneral,
      oldGeneral: lifeOldGeneral,
      newMedical: lifeNewMedical,
      newPension: lifeNewPension,
      oldPension: lifeOldPension,
    },
    earthquakeInsurancePaid,
    oldLongTermInsurancePaid,
    medicalExpensePaid,
    medicalInsuranceReimbursement,
    donationAmount,
    casualtyLossDeduction,
    isDisabled,
    isSpecialDisabled,
    isSingleParent,
    isWidow,
    isWorkingStudent,
    ...(hasSpouse
      ? {
          spouse: {
            totalIncome: spouseIncome,
            age: spouseAge ?? 0,
            disability: spouseDisability,
          },
        }
      : {}),
    dependents: dependents.map((d): PersonalDeductionDependent => ({
      id: d.id,
      name: d.name,
      age: d.age ?? 0,
      totalIncome: d.totalIncome,
      livesWithLinealAscendant: d.livesWithLinealAscendant,
      disability: d.disability,
      ...(d.claimedByOther ? { claimedByOther: true } : {}),
    })),
    ...(familyEmployees.length > 0
      ? {
          familyEmployees: familyEmployees.map((f): PersonalDeductionFamilyEmployee => ({
            id: f.id,
            name: f.name,
            relation: f.relation,
            age: f.age ?? 0,
            monthsWorked: f.monthsWorked ?? 0,
            incomeType: f.incomeType,
          })),
        }
      : {}),
    dividendDeductionAmount,
    mortgageDeductionAmount,
    politicalDonationCreditAmount,
    housingRenovationCreditAmount,
    foreignTaxCreditAmount,
    otherTaxCreditAmount,
    disasterExemptionAmount,
    ...(hasSalaryIncome
      ? {
          salaryIncome: {
            paidAmount: salaryPaidAmount,
            withholdingTax: salaryWithholdingTax,
            lastPaymentBeforeDecember: salaryLastPaymentBeforeDecember,
          },
        }
      : {}),
    miscIncome: {
      ...(publicPensionMode === 'revenue'
        ? {
            publicPensionInputMode: 'revenue' as const,
            publicPensionRevenue,
            publicPensionAge65OrOver: publicPensionAge65,
          }
        : isAmountInputInvalid(publicPensionAmount) ||
            parseAmountInput(publicPensionAmount)?.greaterThan(0)
          ? { publicPensionAmount }
          : {}),
      otherIncome: otherMiscIncomeAmount,
      otherExpenses: otherMiscExpenses,
    },
    otherWithholdingTax: otherWithholdingTaxPaid,
    homeWorker,
    priorPriorBusinessRevenue,
    priorPriorRealEstateRevenue,
    ...(isBlank(interestAmount, interestWithholding)
      ? {}
      : { interestIncome: { amount: interestAmount, withholdingTax: interestWithholding } }),
    ...(isBlank(dividendRevenue, dividendDebtInterest, dividendWithholding)
      ? {}
      : {
          dividendIncome: {
            revenue: dividendRevenue,
            debtInterest: dividendDebtInterest,
            withholdingTax: dividendWithholding,
          },
        }),
    ...(transferItems.length > 0
      ? {
          generalTransferIncome: transferItems.map((i): GeneralTransferItem => ({
            term: i.term,
            revenue: i.revenue,
            acquisitionCost: i.acquisitionCost,
            expenses: i.expenses,
            nonEssential: i.nonEssential,
          })),
        }
      : {}),
    ...(isBlank(occasionalRevenue, occasionalExpenses, occasionalWithholding) &&
    occasionalCategory === '' &&
    occasionalPayerName === '' &&
    occasionalPayerAddress === ''
      ? {}
      : {
          occasionalIncome: {
            revenue: occasionalRevenue,
            expenses: occasionalExpenses,
            withholdingTax: occasionalWithholding,
            category: occasionalCategory,
            payerName: occasionalPayerName,
            payerAddress: occasionalPayerAddress,
          },
        }),
    ...(filingNoticesDraft ? { filingNotices: filingNoticesDraft } : {}),
    ...(ledger.realEstateIncomeEnabled
      ? {
          realEstateIncome: {
            businessScale: realEstateBusinessScale,
            landLoanInterestAmount: realEstateLandLoanInterest,
            rentPaid: realEstateRentPaid.map(({ id: _id, ...r }) => r),
            loanInterestPaid: realEstateLoanInterestPaid.map(({ id: _id, ...r }) => r),
            professionalFeesPaid: realEstateProfessionalFeesPaid.map(({ id: _id, ...r }) => r),
          },
        }
      : {}),
  });

  const draftSignature = $derived(JSON.stringify(recordDraft));
  // 取りやめの年分は申告方式で決まる。白色は本年分、青色は本年分の翌年以後
  const withdrawalRange = $derived(
    filingTypeCache === 'white'
      ? { min: year, max: year }
      : { min: year + 1, max: FILING_NOTICE_YEAR_MAX },
  );
  const withdrawalYearInvalid = $derived(
    withdrawalChecked &&
      (typeof withdrawalYear !== 'number' ||
        !Number.isInteger(withdrawalYear) ||
        withdrawalYear < withdrawalRange.min ||
        withdrawalYear > withdrawalRange.max),
  );
  const closureDateInvalid = (part: NoticePartDraft): boolean =>
    part.closureChecked &&
    !(isFilingNoticeDate(part.closureDate) && part.closureDate.startsWith(`${year}-`));
  const adoptedYearInvalid = (v: number | undefined): boolean =>
    v !== undefined && (!Number.isInteger(v) || v < ADOPTED_YEAR_MIN || v > year);
  const noticePartErrorCount = (part: NoticePartDraft): number =>
    Number(closureDateInvalid(part)) +
    part.apps.reduce(
      (n, a) =>
        n +
        NOTICE_TEXT_FIELDS.filter(([k, max]) => isFilingNoticeTextTooLong(a[k], max)).length +
        missingFilingNoticeFields(a).length +
        Number(adoptedYearInvalid(a.currentAdoptedYear)),
      0,
    );
  const filingNoticeErrorCount = $derived(
    noticesVisible
      ? Number(withdrawalYearInvalid) +
          noticePartErrorCount(businessNotices) +
          (ledger.realEstateIncomeEnabled ? noticePartErrorCount(realEstateNotices) : 0)
      : 0,
  );
  const AGE_RANGE = { min: 0, max: 120 };
  const MONTHS_RANGE = { min: 0, max: 12 };
  // 復元された記録では年齢が文字列のこともあるため、数値以外は誤りとして数える
  const intInvalid = (v: unknown, range: { min: number; max: number }): boolean =>
    typeof v !== 'number' || parseIntegerInput(String(v), range) === undefined;
  // 画面に出ている欄だけを数える。保存は 1 件でも誤りがあれば行わない
  const invalidFieldCount = $derived.by(() => {
    const d = recordDraft;
    const raws: Array<string | undefined> = [
      d.socialInsurancePaid,
      d.smallBusinessMutualAidPaid,
      ...Object.values(d.lifeInsurance),
      d.earthquakeInsurancePaid,
      d.oldLongTermInsurancePaid,
      d.medicalExpensePaid,
      d.medicalInsuranceReimbursement,
      d.donationAmount,
      d.casualtyLossDeduction,
      d.spouse?.totalIncome,
      ...d.dependents.map((x) => x.totalIncome),
      d.dividendDeductionAmount,
      d.mortgageDeductionAmount,
      d.politicalDonationCreditAmount,
      d.housingRenovationCreditAmount,
      d.foreignTaxCreditAmount,
      d.otherTaxCreditAmount,
      d.disasterExemptionAmount,
      d.salaryIncome?.paidAmount,
      d.salaryIncome?.withholdingTax,
      d.miscIncome?.publicPensionAmount,
      d.miscIncome?.publicPensionRevenue,
      d.miscIncome?.otherIncome,
      d.miscIncome?.otherExpenses,
      d.otherWithholdingTax,
      d.priorPriorBusinessRevenue,
      d.priorPriorRealEstateRevenue,
      d.interestIncome?.amount,
      d.interestIncome?.withholdingTax,
      d.dividendIncome?.revenue,
      d.dividendIncome?.debtInterest,
      d.dividendIncome?.withholdingTax,
      ...(d.generalTransferIncome ?? []).flatMap((i) => [i.revenue, i.acquisitionCost, i.expenses]),
      d.occasionalIncome?.revenue,
      d.occasionalIncome?.expenses,
      d.occasionalIncome?.withholdingTax,
      d.realEstateIncome?.landLoanInterestAmount,
      ...(d.realEstateIncome?.rentPaid ?? []).flatMap((r) => [r.amount, r.deductibleAmount]),
      ...(d.realEstateIncome?.loanInterestPaid ?? []).flatMap((r) => [
        r.amount,
        r.deductibleAmount,
        r.yearEndBalance,
      ]),
      ...(d.realEstateIncome?.professionalFeesPaid ?? []).flatMap((r) => [
        r.amount,
        r.deductibleAmount,
        r.withholdingTax,
      ]),
    ];
    let count = raws.filter((v) => v !== undefined && isAmountInputInvalid(v)).length;
    if (hasSpouse && intInvalid(spouseAge, AGE_RANGE)) {
      count += 1;
    }
    count += dependents.filter((x) => intInvalid(x.age, AGE_RANGE)).length;
    for (const f of familyEmployees) {
      count +=
        Number(intInvalid(f.age, AGE_RANGE)) + Number(intInvalid(f.monthsWorked, MONTHS_RANGE));
    }
    return count + filingNoticeErrorCount;
  });
  // 保存済みの内容と一致しなくなったら未保存。約40項目あり、失うと打ち直しになる。
  const isDirty = $derived(savedSnapshot !== null && draftSignature !== savedSnapshot);
  // タブを閉じる操作も App 内の画面遷移も router 側の 1 つの判定でカバーされる。
  const unsavedToken = {};
  $effect(() => {
    setUnsavedGuard(unsavedToken, isDirty);
    return () => clearUnsavedGuard(unsavedToken);
  });
  // 年齢や従事月数に誤りがある人は、直すまで試算に含めない。
  const estimateFamilyEmployees = $derived(
    (recordDraft.familyEmployees ?? []).filter((_, i) => {
      const f = familyEmployees[i];
      return !intInvalid(f?.age, AGE_RANGE) && !intInvalid(f?.monthsWorked, MONTHS_RANGE);
    }),
  );
  const ctx = $derived.by(() => {
    const { spouse, ...rest } = recordDraft;
    return personalDeductionsToCtx({
      ...rest,
      ...(spouse && !intInvalid(spouseAge, AGE_RANGE) ? { spouse } : {}),
      dependents: rest.dependents.filter((_, i) => !intInvalid(dependents[i]?.age, AGE_RANGE)),
      familyEmployees: estimateFamilyEmployees,
    });
  });
  // 所得の計算に使う入力。ledger 由来の pl・当年の固定資産はキャッシュから、
  // businessScale・土地利子額・他の所得は現在編集中の ctx から読むため、両方の変更に反応する。
  const incomeCtx = $derived(
    plCache
      ? {
          year,
          pl: plCache,
          filingType: filingTypeCache,
          aoiroDeductionKind: aoiroDeductionKindCache,
          cashBasis: cashBasisCache,
          fixedAssetTransfer: fixedAssetTransferCache,
          ...(realEstatePlCache ? { realEstatePl: realEstatePlCache } : {}),
          personalDeductions: ctx,
        }
      : null,
  );
  // 事業所得（青色控除は不動産所得との共有枠配分後）。
  const businessTotalIncome = $derived(incomeCtx ? totalIncomeAmount(incomeCtx) : D(0));
  // 不動産所得のPL（青色控除前）。試算欄の内訳表示にのみ使う。
  const realEstateTotalIncome = $derived(realEstatePlCache ? D(realEstatePlCache.netIncome) : D(0));
  // 総合課税の譲渡・一時所得を含む損益通算の結果。固定資産の売却を計算できないとき、
  // 生活に通常必要でない資産の損失が配分できないときは、部分的な金額を出さない。
  const generalIncome = $derived(incomeCtx ? generalIncomeOf(incomeCtx) : null);
  const incomeUnavailable = $derived(
    !fixedAssetTransferCache.ok || (generalIncome?.unconfirmed ?? false),
  );
  const legalTotalIncome = $derived(
    generalIncome && !incomeUnavailable ? legalTotalIncomeAmount(generalIncome) : D(0),
  );
  const totalIncomeEtc = $derived(
    generalIncome && !incomeUnavailable ? totalIncomeAmountEtc(generalIncome) : D(0),
  );
  const aggregateIncome = $derived(
    generalIncome && !incomeUnavailable ? aggregateIncomeAmount(generalIncome) : D(0),
  );
  // 総合譲渡・一時所得として総所得金額に算入する額（1/2 の後）。
  const transferAndOccasionalIncluded = $derived(
    generalIncome ? generalIncome.aggregate.minus(generalIncome.nettedOrdinary) : D(0),
  );
  const separateTransferNames = $derived(
    fixedAssetTransferCache.ok ? fixedAssetTransferCache.totals.separateNames : [],
  );
  // 計算方式の公的年金等に係る雑所得（令和9年分以降は所法35条5項の調整後）。
  const publicPension = $derived(incomeCtx ? publicPensionIncomeOf(incomeCtx) : null);
  // 事業専従者控除（白色申告のみ、続柄で決まる定額）。事業所得側・不動産所得側の合計を表示する。
  const familyEmployeeDeductionTotal = $derived.by(() => {
    if (!incomeCtx) {
      return D(0);
    }
    return businessFamilyEmployeeDeductionResultForOutput(incomeCtx).total.plus(
      realEstateFamilyEmployeeDeductionResult(incomeCtx).total,
    );
  });
  // 事業専従者との相互排他（issue #307）。ctx 側は既に personalDeductionsToCtx で
  // 除外済みだが、UI 上で「なぜ配偶者控除・扶養控除が消えたか」を示すため、同じ判定を
  // ローカルの入力値（配偶者チェック・扶養親族一覧）に対して再度行う。
  const familyEmployeeExclusionResult = $derived(
    familyEmployeeExclusion(
      estimateFamilyEmployees,
      dependents.map((d) => ({ id: d.id, name: d.name })),
    ),
  );
  const spouseExcludedByFamilyEmployee = $derived(
    hasSpouse && familyEmployeeExclusionResult.spouseExcluded,
  );
  const result = $derived(
    computeIncomeDeductions(year, { ...ctx, legalTotalIncome, totalIncomeEtc }),
  );
  const taxableIncome = $derived.by(() => {
    const v = aggregateIncome.minus(result.total);
    return v.greaterThan(0) ? v : D(0);
  });
  const withholding = $derived(totalWithholdingTax(ctx));
  const tax = $derived(computeIncomeTax(year, taxableIncome, ctx, withholding));
  const foreignTaxCredit = $derived(ctx.foreignTaxCreditAmount ?? D(0));

  async function save() {
    if (loadedYear !== year || yearInvalid || loadError !== '' || invalidFieldCount > 0) {
      return;
    }
    // 書けなかったのに「保存しました」を出すと、未保存の警告も止まってしまう。
    try {
      await db.personalDeductions.put({ ...recordDraft, year, updatedAt: Date.now() });
    } catch (e) {
      saveError = describeStorageError(e);
      saved = false;
      return;
    }
    saveError = '';
    savedSnapshot = draftSignature;
    saved = true;
  }
</script>

{#snippet intError(value: number | undefined, min: number, max: number)}
  {#if intInvalid(value, { min, max })}
    <span class="block mt-1 text-xs text-destructive">
      {m.common_integer_invalid({ min, max })}
    </span>
  {/if}
{/snippet}

{#snippet amountError(value: string | undefined)}
  {#if typeof value === 'string' && isAmountInputInvalid(value)}
    <span class="block mt-1 text-xs text-destructive">{amountInputError(value)}</span>
  {/if}
{/snippet}

{#snippet disabilityOptions()}
  <option value="none">{m.income_deductions_relative_disability_none()}</option>
  <option value="disabled">{m.income_deductions_relative_disability_disabled()}</option>
  <option value="special">{m.income_deductions_relative_disability_special()}</option>
  <option value="specialCohabiting">
    {m.income_deductions_relative_disability_special_cohabiting()}
  </option>
{/snippet}

{#snippet noticeTextError(
  value: string,
  max: number,
  app: NoticeAppDraft,
  field: FilingNoticeRequiredField | undefined,
)}
  {#if isFilingNoticeTextTooLong(value, max)}
    <span class="block mt-1 text-xs text-destructive">
      {m.income_filing_notices_text_too_long({ max })}
    </span>
  {:else if field !== undefined && missingFilingNoticeFields(app).includes(field)}
    <span class="block mt-1 text-xs text-destructive">{m.income_filing_notices_required()}</span>
  {/if}
{/snippet}

{#snippet noticePartFields(part: NoticePartDraft, key: NoticePartKey)}
  <label class="flex items-center gap-2 py-2">
    <input
      type="checkbox"
      name="filingNotice-{key}-closureChecked"
      checked={part.closureChecked}
      onchange={(e) => toggleClosure(part, key, e.currentTarget.checked)}
    />
    <span class="text-sm">{m.income_filing_notices_closure_checkbox()}</span>
  </label>
  {#if part.closureChecked}
    <label class="block pl-6 sm:max-w-xs">
      <span class="text-xs text-muted-foreground">{m.income_filing_notices_closure_date()}</span>
      <input
        type="date"
        name="filingNotice-{key}-closureDate"
        autocomplete="off"
        bind:value={part.closureDate}
        class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
      />
      {#if closureDateInvalid(part)}
        <span class="block mt-1 text-xs text-destructive">
          {m.income_filing_notices_closure_date_invalid({ year })}
        </span>
      {:else if key === 'business' && businessCloseDateSetting !== '' && part.closureDate !== businessCloseDateSetting}
        <span class="block mt-1 text-xs text-warning">
          {m.income_filing_notices_closure_differs({ date: businessCloseDateSetting })}
        </span>
      {/if}
    </label>
  {/if}
  <div class="flex items-center justify-between pt-2 border-t">
    <h5 class="text-sm font-semibold">{m.income_filing_notices_methods_title()}</h5>
    <button
      type="button"
      onclick={() => addNoticeApp(part)}
      class="px-3 py-1 text-sm bg-secondary text-secondary-foreground rounded hover:opacity-90"
    >
      {m.income_deductions_dependent_add()}
    </button>
  </div>
  {#each part.apps as app, i (app.id)}
    <div class="grid grid-cols-1 md:grid-cols-3 gap-2 items-end border-t pt-2">
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_filing_notices_app_kind()}</span>
        <select
          bind:value={app.kind}
          name="filingNotice-{key}-app-{i}-kind"
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        >
          <option value="notice">{m.income_filing_notices_app_kind_notice()}</option>
          <option value="change">{m.income_filing_notices_app_kind_change()}</option>
        </select>
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_filing_notices_app_asset_type()}
        </span>
        <select
          bind:value={app.assetType}
          name="filingNotice-{key}-app-{i}-assetType"
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        >
          <option value="inventory">{m.income_filing_notices_app_asset_type_inventory()}</option>
          <option value="securities">{m.income_filing_notices_app_asset_type_securities()}</option>
          <option value="crypto">{m.income_filing_notices_app_asset_type_crypto()}</option>
          <option value="depreciable">
            {m.income_filing_notices_app_asset_type_depreciable()}
          </option>
        </select>
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_filing_notices_app_business_or_asset_type()}
        </span>
        <input
          type="text"
          name="filingNotice-{key}-app-{i}-businessOrAssetType"
          autocomplete="off"
          bind:value={app.businessOrAssetType}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        />
        {@render noticeTextError(
          app.businessOrAssetType,
          BUSINESS_OR_ASSET_TYPE_MAX,
          app,
          'businessOrAssetType',
        )}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_filing_notices_app_asset_class()}
        </span>
        <input
          type="text"
          name="filingNotice-{key}-app-{i}-assetClass"
          autocomplete="off"
          bind:value={app.assetClass}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        />
        {@render noticeTextError(app.assetClass, ASSET_CLASS_MAX, app, 'assetClass')}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_filing_notices_app_new_method()}
        </span>
        <input
          type="text"
          name="filingNotice-{key}-app-{i}-newMethod"
          autocomplete="off"
          bind:value={app.newMethod}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        />
        {@render noticeTextError(app.newMethod, NEW_METHOD_MAX, app, 'newMethod')}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_filing_notices_app_current_method()}
        </span>
        <input
          type="text"
          name="filingNotice-{key}-app-{i}-currentMethod"
          autocomplete="off"
          bind:value={app.currentMethod}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        />
        {@render noticeTextError(app.currentMethod, CURRENT_METHOD_MAX, app, undefined)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_filing_notices_app_current_adopted_year()}
        </span>
        <input
          type="number"
          name="filingNotice-{key}-app-{i}-currentAdoptedYear"
          autocomplete="off"
          value={app.currentAdoptedYear}
          oninput={assignInputNumberOrEmpty((v) => (app.currentAdoptedYear = v))}
          min={ADOPTED_YEAR_MIN}
          max={year}
          step="1"
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        />
        {#if adoptedYearInvalid(app.currentAdoptedYear)}
          <span class="block mt-1 text-xs text-destructive">
            {m.common_integer_invalid({ min: ADOPTED_YEAR_MIN, max: year })}
          </span>
        {/if}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_filing_notices_app_memo()}</span>
        <input
          type="text"
          name="filingNotice-{key}-app-{i}-memo"
          autocomplete="off"
          bind:value={app.memo}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        />
        {@render noticeTextError(app.memo, MEMO_MAX, app, undefined)}
      </label>
      <button
        type="button"
        onclick={() => removeNoticeApp(part, app.id)}
        class="px-3 py-2 text-sm text-destructive hover:underline"
      >
        {m.income_deductions_dependent_remove()}
      </button>
    </div>
  {/each}
{/snippet}

<div class="space-y-8">
  <h2 class="text-2xl font-bold">{m.income_deductions_title()}</h2>
  <p class="text-xs text-muted-foreground">{m.income_deductions_intro()}</p>
  {#if storedIssues.length > 0}
    <p
      class="text-sm text-destructive border border-destructive bg-destructive/10 rounded px-3 py-2"
      role="alert"
    >
      {m.income_deductions_stored_invalid({ fields: storedIssues.join('、') })}
    </p>
  {/if}

  <section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
    <label class="block sm:max-w-xs">
      <span class="text-xs text-muted-foreground">{m.income_deductions_year_label()}</span>
      <input
        type="number"
        name="deductionNen"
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
        class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
      />
      {#if yearInvalid}
        <span class="block mt-1 text-xs text-destructive">
          {m.common_integer_invalid({ min: PROCESSING_YEAR_MIN, max: PROCESSING_YEAR_MAX })}
        </span>
      {/if}
    </label>
    {#if loadError}
      <p class="text-sm text-destructive" role="alert">
        {m.income_deductions_load_failed({ message: loadError })}
      </p>
    {/if}
    <p class="text-sm">
      {m.income_deductions_total_income_label()}：<span class="font-mono">
        {formatJPY(businessTotalIncome)}
      </span>
    </p>
    <p class="text-sm">
      {m.income_deductions_combined_total_income_label()}：<span
        class="font-mono"
        data-testid="legal-total-income"
      >
        {incomeUnavailable ? m.common_dash() : formatJPY(legalTotalIncome)}
      </span>
    </p>
    <p class="text-xs text-muted-foreground">{m.income_deductions_combined_total_income_note()}</p>
    {#if filingTypeCache === 'white' && familyEmployeeDeductionTotal.greaterThan(0)}
      <p class="text-sm">
        {m.income_deductions_result_family_employee()}：<span class="font-mono">
          {formatJPY(familyEmployeeDeductionTotal)}
        </span>
      </p>
    {/if}
  </section>

  <section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
    <h3 class="text-lg font-semibold">{m.income_deductions_other_income_title()}</h3>
    <p class="text-xs text-muted-foreground">{m.income_deductions_other_income_intro()}</p>
    <label class="flex items-center gap-2 py-2">
      <input type="checkbox" bind:checked={hasSalaryIncome} />
      <span class="text-sm">{m.income_deductions_salary_checkbox()}</span>
    </label>
    {#if hasSalaryIncome}
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 pl-6">
        <label class="block">
          <span class="text-xs text-muted-foreground">
            {m.income_deductions_salary_paid_amount()}
          </span>
          <input
            type="text"
            name="salaryPaidAmount"
            autocomplete="off"
            inputmode="numeric"
            bind:value={salaryPaidAmount}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
          />
          {@render amountError(salaryPaidAmount)}
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">
            {m.income_deductions_salary_withholding_tax()}
          </span>
          <input
            type="text"
            name="salaryWithholdingTax"
            autocomplete="off"
            inputmode="numeric"
            bind:value={salaryWithholdingTax}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
          />
          {@render amountError(salaryWithholdingTax)}
        </label>
        {#if year === 2026}
          <label class="flex items-center gap-2 py-2 sm:col-span-2">
            <input type="checkbox" bind:checked={salaryLastPaymentBeforeDecember} />
            <span class="text-sm">{m.income_salary_last_payment_before_december()}</span>
          </label>
        {/if}
      </div>
    {/if}
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div class="space-y-2 sm:col-span-2">
        <div class="flex flex-wrap gap-x-6 gap-y-2">
          <label class="flex items-center gap-2">
            <input
              type="radio"
              name="publicPensionMode"
              bind:group={publicPensionMode}
              value="income"
            />
            <span class="text-sm">{m.income_deductions_public_pension_mode_income()}</span>
          </label>
          <label class="flex items-center gap-2">
            <input
              type="radio"
              name="publicPensionMode"
              bind:group={publicPensionMode}
              value="revenue"
            />
            <span class="text-sm">{m.income_deductions_public_pension_mode_revenue()}</span>
          </label>
        </div>
        {#if publicPensionMode === 'income'}
          <label class="block sm:max-w-sm">
            <span class="text-xs text-muted-foreground">
              {m.income_deductions_public_pension_amount()}
            </span>
            <input
              type="text"
              name="publicPensionAmount"
              autocomplete="off"
              inputmode="numeric"
              bind:value={publicPensionAmount}
              class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
            />
            {@render amountError(publicPensionAmount)}
            <span class="block mt-1 text-xs text-muted-foreground">
              {m.income_deductions_public_pension_hint()}
            </span>
          </label>
          {#if year >= PENSION_SALARY_CAP_FIRST_YEAR && hasSalaryIncome}
            <p class="text-xs text-muted-foreground" data-testid="public-pension-salary-cap-hint">
              {m.income_deductions_public_pension_salary_cap_hint()}
            </p>
          {/if}
        {:else}
          <label class="block sm:max-w-sm">
            <span class="text-xs text-muted-foreground">
              {m.income_deductions_public_pension_revenue()}
            </span>
            <input
              type="text"
              name="publicPensionRevenue"
              autocomplete="off"
              inputmode="numeric"
              bind:value={publicPensionRevenue}
              class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
            />
            {@render amountError(publicPensionRevenue)}
          </label>
          <label class="flex items-center gap-2 py-2">
            <input type="checkbox" name="publicPensionAge65" bind:checked={publicPensionAge65} />
            <span class="text-sm">
              {m.income_deductions_public_pension_age65({ birthYear: year - 64 })}
            </span>
          </label>
          {#if publicPension}
            <p class="text-sm">
              {m.income_deductions_public_pension_computed()}：<span
                class="font-mono"
                data-testid="public-pension-computed"
              >
                {formatJPY(publicPension.amount)}
              </span>
            </p>
          {/if}
        {/if}
      </div>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_deductions_other_misc_income()}</span>
        <input
          type="text"
          name="otherMiscIncomeAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={otherMiscIncomeAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(otherMiscIncomeAmount)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_other_misc_expenses()}
        </span>
        <input
          type="text"
          name="otherMiscKeihi"
          autocomplete="off"
          inputmode="numeric"
          bind:value={otherMiscExpenses}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(otherMiscExpenses)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_other_withholding_tax()}
        </span>
        <input
          type="text"
          name="otherWithholdingTaxPaid"
          autocomplete="off"
          inputmode="numeric"
          bind:value={otherWithholdingTaxPaid}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(otherWithholdingTaxPaid)}
      </label>
    </div>
    <h4 class="text-sm font-semibold pt-2 border-t">{m.income_general_title()}</h4>
    <p class="text-xs text-muted-foreground">{m.income_general_intro()}</p>
    {#if !fixedAssetTransferCache.ok}
      <p
        class="text-sm text-destructive border border-destructive bg-destructive/10 rounded px-3 py-2"
        role="alert"
      >
        {m.income_general_asset_transfer_unavailable({
          names: fixedAssetTransferCache.names.join('、'),
        })}
      </p>
    {:else if fixedAssetTransferCache.totals.shortCount + fixedAssetTransferCache.totals.longCount > 0}
      <p class="text-sm" data-testid="asset-transfer-income">
        {m.income_general_asset_transfer({
          shortTerm: formatJPY(fixedAssetTransferCache.totals.shortTerm),
          longTerm: formatJPY(fixedAssetTransferCache.totals.longTerm),
        })}
      </p>
    {/if}
    {#if separateTransferNames.length > 0}
      <p class="text-xs text-warning" data-testid="separate-transfer-notice">
        {m.income_general_separate_excluded({ names: separateTransferNames.join('、') })}
      </p>
    {/if}
    {#if generalIncome?.unconfirmed}
      <p
        class="text-sm text-destructive border border-destructive bg-destructive/10 rounded px-3 py-2"
        role="alert"
      >
        {m.income_general_unconfirmed()}
      </p>
    {/if}
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_general_interest_amount()}</span>
        <input
          type="text"
          name="interestAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={interestAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(interestAmount)}
        <span class="block mt-1 text-xs text-muted-foreground">
          {m.income_general_interest_hint()}
        </span>
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_general_interest_withholding()}</span>
        <input
          type="text"
          name="interestWithholding"
          autocomplete="off"
          inputmode="numeric"
          bind:value={interestWithholding}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(interestWithholding)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_general_dividend_revenue()}</span>
        <input
          type="text"
          name="dividendRevenue"
          autocomplete="off"
          inputmode="numeric"
          bind:value={dividendRevenue}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(dividendRevenue)}
        <span class="block mt-1 text-xs text-muted-foreground">
          {m.income_general_dividend_hint()}
        </span>
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_general_dividend_debt_interest()}
        </span>
        <input
          type="text"
          name="dividendDebtInterest"
          autocomplete="off"
          inputmode="numeric"
          bind:value={dividendDebtInterest}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(dividendDebtInterest)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_general_dividend_withholding()}</span>
        <input
          type="text"
          name="dividendWithholding"
          autocomplete="off"
          inputmode="numeric"
          bind:value={dividendWithholding}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(dividendWithholding)}
      </label>
    </div>
    <div class="flex items-center justify-between pt-2 border-t">
      <h4 class="text-sm font-semibold">{m.income_general_transfer_title()}</h4>
      <button
        type="button"
        onclick={addTransferItem}
        class="px-3 py-1 text-sm bg-secondary text-secondary-foreground rounded hover:opacity-90"
      >
        {m.income_general_transfer_add()}
      </button>
    </div>
    <p class="text-xs text-muted-foreground">{m.income_general_transfer_intro()}</p>
    {#each transferItems as item (item.id)}
      <div class="grid grid-cols-1 md:grid-cols-5 gap-3 items-end border-t pt-3">
        <label class="block">
          <span class="text-xs text-muted-foreground">{m.income_general_transfer_term()}</span>
          <select
            value={item.term}
            onchange={(e) => (item.term = e.currentTarget.value as GeneralTransferItem['term'])}
            name="transfer-{item.id}-term"
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          >
            <option value="short">{m.income_general_transfer_term_short()}</option>
            <option value="long">{m.income_general_transfer_term_long()}</option>
          </select>
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">{m.income_general_transfer_revenue()}</span>
          <input
            type="text"
            name="transfer-{item.id}-revenue"
            autocomplete="off"
            inputmode="numeric"
            bind:value={item.revenue}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
          />
          {@render amountError(item.revenue)}
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">
            {m.income_general_transfer_acquisition_cost()}
          </span>
          <input
            type="text"
            name="transfer-{item.id}-acquisitionCost"
            autocomplete="off"
            inputmode="numeric"
            bind:value={item.acquisitionCost}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
          />
          {@render amountError(item.acquisitionCost)}
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">{m.income_general_transfer_expenses()}</span>
          <input
            type="text"
            name="transfer-{item.id}-expenses"
            autocomplete="off"
            inputmode="numeric"
            bind:value={item.expenses}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
          />
          {@render amountError(item.expenses)}
        </label>
        <div class="flex items-center gap-3">
          <label class="flex items-center gap-1 text-xs py-2">
            <input
              type="checkbox"
              name="transfer-{item.id}-nonEssential"
              bind:checked={item.nonEssential}
            />
            {m.income_general_transfer_non_essential()}
          </label>
          <button
            type="button"
            onclick={() => removeTransferItem(item.id)}
            class="px-2 py-1 text-xs bg-destructive text-destructive-foreground rounded hover:opacity-90"
          >
            {m.income_general_transfer_remove()}
          </button>
        </div>
      </div>
    {/each}
    <h4 class="text-sm font-semibold pt-2 border-t">{m.income_general_occasional_title()}</h4>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_general_occasional_revenue()}</span>
        <input
          type="text"
          name="occasionalRevenue"
          autocomplete="off"
          inputmode="numeric"
          bind:value={occasionalRevenue}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(occasionalRevenue)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_general_occasional_expenses()}</span>
        <input
          type="text"
          name="occasionalExpenses"
          autocomplete="off"
          inputmode="numeric"
          bind:value={occasionalExpenses}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(occasionalExpenses)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_general_occasional_withholding()}
        </span>
        <input
          type="text"
          name="occasionalWithholding"
          autocomplete="off"
          inputmode="numeric"
          bind:value={occasionalWithholding}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(occasionalWithholding)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_general_occasional_category()}</span>
        <input
          type="text"
          name="occasionalCategory"
          autocomplete="off"
          maxlength="10"
          bind:value={occasionalCategory}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        />
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_general_occasional_payer_name()}
        </span>
        <input
          type="text"
          name="occasionalPayerName"
          autocomplete="off"
          bind:value={occasionalPayerName}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        />
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_general_occasional_payer_address()}
        </span>
        <input
          type="text"
          name="occasionalPayerAddress"
          autocomplete="off"
          maxlength="100"
          bind:value={occasionalPayerAddress}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
        />
      </label>
    </div>
    {#if generalIncome && generalIncome.hasOccasional && !incomeUnavailable}
      <p class="text-sm" data-testid="occasional-result">
        {m.income_general_occasional_result({
          income: formatJPY(generalIncome.occasional),
          included: formatJPY(transferAndOccasionalIncluded),
        })}
      </p>
    {/if}
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_prior_prior_business_revenue()}</span>
        <input
          type="text"
          name="priorPriorJigyoRevenue"
          autocomplete="off"
          inputmode="numeric"
          bind:value={priorPriorBusinessRevenue}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(priorPriorBusinessRevenue)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_prior_prior_real_estate_revenue()}
        </span>
        <input
          type="text"
          name="priorPriorFudosanRevenue"
          autocomplete="off"
          inputmode="numeric"
          bind:value={priorPriorRealEstateRevenue}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(priorPriorRealEstateRevenue)}
      </label>
    </div>
    <label class="flex items-center gap-2 py-2">
      <input type="checkbox" bind:checked={homeWorker} />
      <span class="text-sm">{m.income_home_worker()}</span>
    </label>
  </section>

  {#if ledger.realEstateIncomeEnabled}
    <section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
      <h3 class="text-lg font-semibold">{m.income_deductions_real_estate_title()}</h3>
      <p class="text-xs text-muted-foreground">{m.income_deductions_real_estate_intro()}</p>
      <p class="text-sm">
        {m.income_deductions_real_estate_pl_label()}：<span class="font-mono">
          {formatJPY(realEstateTotalIncome)}
        </span>
      </p>
      <label class="flex items-center gap-2 py-2">
        <input type="checkbox" bind:checked={realEstateBusinessScale} />
        <span class="text-sm">{m.income_deductions_real_estate_business_scale()}</span>
      </label>
      <label class="block sm:max-w-xs">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_real_estate_land_loan_interest()}
        </span>
        <input
          type="text"
          name="landLoanInterest"
          autocomplete="off"
          inputmode="numeric"
          bind:value={realEstateLandLoanInterest}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(realEstateLandLoanInterest)}
        <span class="block mt-1 text-xs text-muted-foreground">
          {m.income_deductions_real_estate_land_loan_interest_hint()}
        </span>
      </label>

      <div class="flex items-center justify-between pt-2 border-t">
        <h4 class="text-sm font-semibold">{m.income_deductions_real_estate_rent_paid_title()}</h4>
        <button
          type="button"
          onclick={addRealEstateRentPaid}
          class="px-3 py-1 text-sm bg-secondary text-secondary-foreground rounded hover:opacity-90"
        >
          {m.income_deductions_dependent_add()}
        </button>
      </div>
      {#each realEstateRentPaid as r (r.id)}
        <div class="grid grid-cols-1 md:grid-cols-5 gap-2 items-end border-t pt-2">
          <input
            type="text"
            name="fudosanRent-{r.id}-payeeShimei"
            aria-label={m.income_deductions_real_estate_payee_name()}
            autocomplete="off"
            bind:value={r.payeeName}
            placeholder={m.income_deductions_real_estate_payee_name()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm"
          />
          <input
            type="text"
            name="fudosanRent-{r.id}-payeeJusho"
            aria-label={m.income_deductions_real_estate_payee_address()}
            autocomplete="off"
            bind:value={r.payeeAddress}
            placeholder={m.income_deductions_real_estate_payee_address()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm"
          />
          <input
            type="text"
            name="fudosanRent-{r.id}-property"
            autocomplete="off"
            aria-label={m.income_deductions_real_estate_rent_property()}
            bind:value={r.property}
            placeholder={m.income_deductions_real_estate_rent_property()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm"
          />
          <div>
            <input
              type="text"
              name="fudosanRent-{r.id}-amount"
              autocomplete="off"
              aria-label={m.income_deductions_real_estate_amount()}
              inputmode="numeric"
              bind:value={r.amount}
              placeholder={m.income_deductions_real_estate_amount()}
              class="w-full px-3 py-2 bg-background border rounded text-foreground text-sm font-mono text-right"
            />
            {@render amountError(r.amount)}
          </div>
          <div class="flex gap-2 items-center">
            <div class="flex-1">
              <input
                type="text"
                name="fudosanRent-{r.id}-deductibleAmount"
                autocomplete="off"
                aria-label={m.income_deductions_real_estate_deductible_amount()}
                inputmode="numeric"
                bind:value={r.deductibleAmount}
                placeholder={m.income_deductions_real_estate_deductible_amount()}
                class="w-full px-3 py-2 bg-background border rounded text-foreground text-sm font-mono text-right"
              />
              {@render amountError(r.deductibleAmount)}
            </div>
            <button
              type="button"
              onclick={() => removeRealEstateRentPaid(r.id)}
              class="px-2 py-1 text-xs bg-destructive text-destructive-foreground rounded hover:opacity-90"
            >
              {m.income_deductions_dependent_remove()}
            </button>
          </div>
        </div>
      {/each}

      <div class="flex items-center justify-between pt-2 border-t">
        <h4 class="text-sm font-semibold">
          {m.income_deductions_real_estate_loan_interest_paid_title()}
        </h4>
        <button
          type="button"
          onclick={addRealEstateLoanInterestPaid}
          class="px-3 py-1 text-sm bg-secondary text-secondary-foreground rounded hover:opacity-90"
        >
          {m.income_deductions_dependent_add()}
        </button>
      </div>
      {#each realEstateLoanInterestPaid as r (r.id)}
        <div class="grid grid-cols-1 md:grid-cols-5 gap-2 items-end border-t pt-2">
          <input
            type="text"
            name="fudosanInterestPaid-{r.id}-payeeShimei"
            aria-label={m.income_deductions_real_estate_payee_name()}
            autocomplete="off"
            bind:value={r.payeeName}
            placeholder={m.income_deductions_real_estate_payee_name()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm"
          />
          <input
            type="text"
            name="fudosanInterestPaid-{r.id}-payeeJusho"
            aria-label={m.income_deductions_real_estate_payee_address()}
            autocomplete="off"
            bind:value={r.payeeAddress}
            placeholder={m.income_deductions_real_estate_payee_address()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm"
          />
          <div>
            <input
              type="text"
              name="fudosanInterestPaid-{r.id}-nenEndBalance"
              autocomplete="off"
              aria-label={m.income_deductions_real_estate_year_end_balance()}
              inputmode="numeric"
              bind:value={r.yearEndBalance}
              placeholder={m.income_deductions_real_estate_year_end_balance()}
              class="w-full px-3 py-2 bg-background border rounded text-foreground text-sm font-mono text-right"
            />
            {@render amountError(r.yearEndBalance)}
          </div>
          <div>
            <input
              type="text"
              name="fudosanInterestPaid-{r.id}-amount"
              autocomplete="off"
              aria-label={m.income_deductions_real_estate_amount()}
              inputmode="numeric"
              bind:value={r.amount}
              placeholder={m.income_deductions_real_estate_amount()}
              class="w-full px-3 py-2 bg-background border rounded text-foreground text-sm font-mono text-right"
            />
            {@render amountError(r.amount)}
          </div>
          <div class="flex gap-2 items-center">
            <div class="flex-1">
              <input
                type="text"
                name="fudosanInterestPaid-{r.id}-deductibleAmount"
                autocomplete="off"
                aria-label={m.income_deductions_real_estate_deductible_amount()}
                inputmode="numeric"
                bind:value={r.deductibleAmount}
                placeholder={m.income_deductions_real_estate_deductible_amount()}
                class="w-full px-3 py-2 bg-background border rounded text-foreground text-sm font-mono text-right"
              />
              {@render amountError(r.deductibleAmount)}
            </div>
            <button
              type="button"
              onclick={() => removeRealEstateLoanInterestPaid(r.id)}
              class="px-2 py-1 text-xs bg-destructive text-destructive-foreground rounded hover:opacity-90"
            >
              {m.income_deductions_dependent_remove()}
            </button>
          </div>
        </div>
      {/each}

      <div class="flex items-center justify-between pt-2 border-t">
        <h4 class="text-sm font-semibold">
          {m.income_deductions_real_estate_professional_fees_title()}
        </h4>
        <button
          type="button"
          onclick={addRealEstateProfessionalFeesPaid}
          class="px-3 py-1 text-sm bg-secondary text-secondary-foreground rounded hover:opacity-90"
        >
          {m.income_deductions_dependent_add()}
        </button>
      </div>
      {#each realEstateProfessionalFeesPaid as r (r.id)}
        <div class="grid grid-cols-1 md:grid-cols-5 gap-2 items-end border-t pt-2">
          <input
            type="text"
            name="fudosanFee-{r.id}-payeeShimei"
            aria-label={m.income_deductions_real_estate_payee_name()}
            autocomplete="off"
            bind:value={r.payeeName}
            placeholder={m.income_deductions_real_estate_payee_name()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm"
          />
          <input
            type="text"
            name="fudosanFee-{r.id}-payeeJusho"
            aria-label={m.income_deductions_real_estate_payee_address()}
            autocomplete="off"
            bind:value={r.payeeAddress}
            placeholder={m.income_deductions_real_estate_payee_address()}
            class="px-3 py-2 bg-background border rounded text-foreground text-sm"
          />
          <div>
            <input
              type="text"
              name="fudosanFee-{r.id}-amount"
              autocomplete="off"
              aria-label={m.income_deductions_real_estate_amount()}
              inputmode="numeric"
              bind:value={r.amount}
              placeholder={m.income_deductions_real_estate_amount()}
              class="w-full px-3 py-2 bg-background border rounded text-foreground text-sm font-mono text-right"
            />
            {@render amountError(r.amount)}
          </div>
          <div>
            <input
              type="text"
              name="fudosanFee-{r.id}-withholdingTax"
              autocomplete="off"
              aria-label={m.income_deductions_real_estate_withholding_tax()}
              inputmode="numeric"
              bind:value={r.withholdingTax}
              placeholder={m.income_deductions_real_estate_withholding_tax()}
              class="w-full px-3 py-2 bg-background border rounded text-foreground text-sm font-mono text-right"
            />
            {@render amountError(r.withholdingTax)}
          </div>
          <div class="flex gap-2 items-center">
            <div class="flex-1">
              <input
                type="text"
                name="fudosanFee-{r.id}-deductibleAmount"
                autocomplete="off"
                aria-label={m.income_deductions_real_estate_deductible_amount()}
                inputmode="numeric"
                bind:value={r.deductibleAmount}
                placeholder={m.income_deductions_real_estate_deductible_amount()}
                class="w-full px-3 py-2 bg-background border rounded text-foreground text-sm font-mono text-right"
              />
              {@render amountError(r.deductibleAmount)}
            </div>
            <button
              type="button"
              onclick={() => removeRealEstateProfessionalFeesPaid(r.id)}
              class="px-2 py-1 text-xs bg-destructive text-destructive-foreground rounded hover:opacity-90"
            >
              {m.income_deductions_dependent_remove()}
            </button>
          </div>
        </div>
      {/each}
    </section>
  {/if}

  <section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
    <h3 class="text-lg font-semibold">{m.income_deductions_family_title()}</h3>
    <label class="flex items-center gap-2 py-2">
      <input type="checkbox" bind:checked={hasSpouse} />
      <span class="text-sm">{m.income_deductions_spouse_checkbox()}</span>
    </label>
    {#if hasSpouse}
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 pl-6">
        <label class="block">
          <span class="text-xs text-muted-foreground">{m.income_deductions_spouse_income()}</span>
          <input
            type="text"
            name="spouseIncome"
            autocomplete="off"
            inputmode="numeric"
            bind:value={spouseIncome}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
          />
          {@render amountError(spouseIncome)}
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">{m.income_deductions_spouse_age()}</span>
          <input
            type="number"
            name="spouseAge"
            autocomplete="off"
            value={spouseAge}
            oninput={assignInputNumberOrEmpty((v) => (spouseAge = v))}
            min="0"
            max="120"
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          />
          {@render intError(spouseAge, 0, 120)}
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">
            {m.income_deductions_relative_disability()}
          </span>
          <select
            value={spouseDisability}
            onchange={(e) => (spouseDisability = e.currentTarget.value as RelativeDisability)}
            name="spouseDisability"
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          >
            {@render disabilityOptions()}
          </select>
        </label>
      </div>
    {/if}
    {#if spouseExcludedByFamilyEmployee}
      <p class="pl-6 text-xs text-warning">
        {m.income_deductions_family_employee_spouse_excluded_note()}
      </p>
    {/if}

    <div class="flex items-center justify-between">
      <h4 class="text-sm font-semibold">{m.income_deductions_dependents_title()}</h4>
      <button
        type="button"
        onclick={addDependent}
        class="px-3 py-1 text-sm bg-secondary text-secondary-foreground rounded hover:opacity-90"
      >
        {m.income_deductions_dependent_add()}
      </button>
    </div>
    {#each dependents as dep (dep.id)}
      <div class="grid grid-cols-1 md:grid-cols-6 gap-3 items-end border-t pt-3">
        <label class="block sm:col-span-2">
          <span class="text-xs text-muted-foreground">{m.income_deductions_dependent_name()}</span>
          <input
            type="text"
            name="dependent-{dep.id}-shimei"
            autocomplete="off"
            bind:value={dep.name}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          />
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">{m.income_deductions_dependent_age()}</span>
          <input
            type="number"
            name="dependent-{dep.id}-age"
            autocomplete="off"
            value={dep.age}
            oninput={assignInputNumberOrEmpty((v) => (dep.age = v))}
            min="0"
            max="120"
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          />
          {@render intError(dep.age, 0, 120)}
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">
            {m.income_deductions_dependent_income()}
          </span>
          <input
            type="text"
            name="dependent-{dep.id}-totalIncome"
            autocomplete="off"
            inputmode="numeric"
            bind:value={dep.totalIncome}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
          />
          {@render amountError(dep.totalIncome)}
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">
            {m.income_deductions_relative_disability()}
          </span>
          <select
            value={dep.disability}
            onchange={(e) => (dep.disability = e.currentTarget.value as RelativeDisability)}
            name="dependent-{dep.id}-disability"
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          >
            {@render disabilityOptions()}
          </select>
        </label>
        <div>
          <button
            type="button"
            onclick={() => removeDependent(dep.id)}
            class="px-2 py-1 text-xs bg-destructive text-destructive-foreground rounded hover:opacity-90"
          >
            {m.income_deductions_dependent_remove()}
          </button>
        </div>
        <div class="md:col-span-6">
          <div class="flex flex-wrap gap-x-4 gap-y-1">
            <label class="inline-flex items-center gap-1 text-xs">
              <input type="checkbox" bind:checked={dep.livesWithLinealAscendant} />
              {m.income_deductions_dependent_lives_with_lineal_ascendant()}
            </label>
            <label class="inline-flex items-center gap-1 text-xs">
              <input
                type="checkbox"
                name="dependent-{dep.id}-claimedByOther"
                bind:checked={dep.claimedByOther}
              />
              {m.income_deductions_dependent_claimed_by_other()}
            </label>
          </div>
          {#if dep.claimedByOther}
            <p class="mt-1 text-xs text-muted-foreground">
              {m.income_deductions_dependent_claimed_by_other_note()}
            </p>
          {/if}
        </div>
        {#if familyEmployeeExclusionResult.excludedDependentIds.has(dep.id)}
          <p class="md:col-span-6 text-xs text-warning">
            {m.income_deductions_family_employee_dependent_excluded_note()}
          </p>
        {/if}
      </div>
    {/each}

    <div class="flex items-center justify-between pt-2 border-t">
      <h4 class="text-sm font-semibold">{m.income_deductions_family_employees_title()}</h4>
      <button
        type="button"
        onclick={addFamilyEmployee}
        class="px-3 py-1 text-sm bg-secondary text-secondary-foreground rounded hover:opacity-90"
      >
        {m.income_deductions_family_employee_add()}
      </button>
    </div>
    {#each familyEmployees as employee (employee.id)}
      <div class="grid grid-cols-1 md:grid-cols-6 gap-3 items-end border-t pt-3">
        <label class="block sm:col-span-2">
          <span class="text-xs text-muted-foreground">
            {m.income_deductions_family_employee_name()}
          </span>
          <input
            type="text"
            name="familyEmployee-{employee.id}-shimei"
            autocomplete="off"
            bind:value={employee.name}
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          />
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">
            {m.income_deductions_family_employee_relation()}
          </span>
          <select
            bind:value={employee.relation}
            name="familyEmployee-{employee.id}-relation"
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          >
            <option value="spouse">{m.income_deductions_family_employee_relation_spouse()}</option>
            <option value="other">{m.income_deductions_family_employee_relation_other()}</option>
          </select>
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">
            {m.income_deductions_family_employee_age()}
          </span>
          <input
            type="number"
            name="familyEmployee-{employee.id}-age"
            autocomplete="off"
            value={employee.age}
            oninput={assignInputNumberOrEmpty((v) => (employee.age = v))}
            min="0"
            max="120"
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          />
          {@render intError(employee.age, 0, 120)}
        </label>
        <label class="block">
          <span class="text-xs text-muted-foreground">
            {m.income_deductions_family_employee_months_worked()}
          </span>
          <input
            type="number"
            name="familyEmployee-{employee.id}-monthsWorked"
            autocomplete="off"
            value={employee.monthsWorked}
            oninput={assignInputNumberOrEmpty((v) => (employee.monthsWorked = v))}
            min="0"
            max="12"
            class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
          />
          {@render intError(employee.monthsWorked, 0, 12)}
        </label>
        {#if ledger.realEstateIncomeEnabled}
          <label class="block">
            <span class="text-xs text-muted-foreground">
              {m.income_deductions_family_employee_income_type()}
            </span>
            <select
              bind:value={employee.incomeType}
              name="familyEmployee-{employee.id}-incomeType"
              class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
            >
              <option value="business">
                {m.income_deductions_family_employee_income_type_business()}
              </option>
              <option value="realEstate">
                {m.income_deductions_family_employee_income_type_real_estate()}
              </option>
            </select>
          </label>
        {/if}
        <button
          type="button"
          onclick={() => removeFamilyEmployee(employee.id)}
          class="px-2 py-1 text-xs bg-destructive text-destructive-foreground rounded hover:opacity-90"
        >
          {m.income_deductions_family_employee_remove()}
        </button>
      </div>
    {/each}
  </section>

  <section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
    <h3 class="text-lg font-semibold">{m.income_deductions_insurance_title()}</h3>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_social_insurance_paid()}
        </span>
        <input
          type="text"
          name="socialInsurancePaid"
          autocomplete="off"
          inputmode="numeric"
          bind:value={socialInsurancePaid}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(socialInsurancePaid)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_small_business_mutual_aid_paid()}
        </span>
        <input
          type="text"
          name="smallJigyoMutualAidPaid"
          autocomplete="off"
          inputmode="numeric"
          bind:value={smallBusinessMutualAidPaid}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(smallBusinessMutualAidPaid)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_life_insurance_new_general()}
        </span>
        <input
          type="text"
          name="lifeNewGeneral"
          autocomplete="off"
          inputmode="numeric"
          bind:value={lifeNewGeneral}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(lifeNewGeneral)}
        {#if isRaisedLifeInsuranceEligible(year, ctx.dependents)}
          <span class="block mt-1 text-xs text-muted-foreground">
            {m.income_deductions_life_insurance_raised_note()}
          </span>
        {/if}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_life_insurance_old_general()}
        </span>
        <input
          type="text"
          name="lifeOldGeneral"
          autocomplete="off"
          inputmode="numeric"
          bind:value={lifeOldGeneral}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(lifeOldGeneral)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_life_insurance_new_medical()}
        </span>
        <input
          type="text"
          name="lifeNewMedical"
          autocomplete="off"
          inputmode="numeric"
          bind:value={lifeNewMedical}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(lifeNewMedical)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_life_insurance_new_pension()}
        </span>
        <input
          type="text"
          name="lifeNewPension"
          autocomplete="off"
          inputmode="numeric"
          bind:value={lifeNewPension}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(lifeNewPension)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_life_insurance_old_pension()}
        </span>
        <input
          type="text"
          name="lifeOldPension"
          autocomplete="off"
          inputmode="numeric"
          bind:value={lifeOldPension}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(lifeOldPension)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_earthquake_insurance_paid()}
        </span>
        <input
          type="text"
          name="earthquakeInsurancePaid"
          autocomplete="off"
          inputmode="numeric"
          bind:value={earthquakeInsurancePaid}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(earthquakeInsurancePaid)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_old_long_term_insurance_paid()}
        </span>
        <input
          type="text"
          name="oldLongTermInsurancePaid"
          autocomplete="off"
          inputmode="numeric"
          bind:value={oldLongTermInsurancePaid}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(oldLongTermInsurancePaid)}
      </label>
    </div>
  </section>

  <section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
    <h3 class="text-lg font-semibold">{m.income_deductions_medical_title()}</h3>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_medical_expense_paid()}
        </span>
        <input
          type="text"
          name="medicalKeihiPaid"
          autocomplete="off"
          inputmode="numeric"
          bind:value={medicalExpensePaid}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(medicalExpensePaid)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_medical_insurance_reimbursement()}
        </span>
        <input
          type="text"
          name="medicalInsuranceReimbursement"
          autocomplete="off"
          inputmode="numeric"
          bind:value={medicalInsuranceReimbursement}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(medicalInsuranceReimbursement)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_deductions_donation_amount()}</span>
        <input
          type="text"
          name="donationAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={donationAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(donationAmount)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_casualty_loss_deduction()}
        </span>
        <input
          type="text"
          name="casualtyLossDeduction"
          autocomplete="off"
          inputmode="numeric"
          bind:value={casualtyLossDeduction}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(casualtyLossDeduction)}
        <span class="block mt-1 text-xs text-muted-foreground">
          {m.income_deductions_casualty_loss_hint()}
        </span>
      </label>
    </div>
  </section>

  <section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
    <h3 class="text-lg font-semibold">{m.income_deductions_status_title()}</h3>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <label class="flex items-center gap-2 text-sm py-2">
        <input type="checkbox" bind:checked={isDisabled} />
        {m.income_deductions_is_disabled()}
      </label>
      <label class="flex items-center gap-2 text-sm py-2">
        <input type="checkbox" bind:checked={isSpecialDisabled} />
        {m.income_deductions_is_special_disabled()}
      </label>
      <label class="flex items-center gap-2 text-sm py-2">
        <input type="checkbox" bind:checked={isSingleParent} />
        {m.income_deductions_is_single_parent()}
      </label>
      <label class="flex items-center gap-2 text-sm py-2">
        <input type="checkbox" bind:checked={isWidow} />
        {m.income_deductions_is_widow()}
      </label>
      <div class="sm:col-span-2 space-y-1">
        <p class="pl-6 text-xs text-muted-foreground">
          {m.income_deductions_single_parent_widow_hint()}
        </p>
        {#if (isSingleParent || isWidow) && result.singleParentOrWidowDeduction.isZero()}
          <p class="pl-6 text-xs text-warning">
            {m.income_deductions_single_parent_widow_over_limit({
              limit: formatJPY(singleParentOrWidowIncomeLimit()),
            })}
          </p>
        {/if}
      </div>
      <div class="sm:col-span-2 space-y-1">
        <label class="flex items-center gap-2 text-sm py-2">
          <input type="checkbox" bind:checked={isWorkingStudent} />
          {m.income_deductions_is_working_student()}
        </label>
        <p class="pl-6 text-xs text-muted-foreground">
          {m.income_deductions_working_student_hint()}
        </p>
        {#if isWorkingStudent && result.workingStudentDeduction.isZero()}
          <p class="pl-6 text-xs text-warning">
            {m.income_deductions_working_student_over_limit({
              limit: formatJPY(workingStudentIncomeLimit(year)),
            })}
          </p>
        {/if}
      </div>
    </div>
  </section>

  <section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
    <h3 class="text-lg font-semibold">{m.income_deductions_credits_title()}</h3>
    <p class="text-xs text-muted-foreground">{m.income_deductions_credits_hint()}</p>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_deductions_dividend_credit()}</span>
        <input
          type="text"
          name="dividendDeductionAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={dividendDeductionAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(dividendDeductionAmount)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_deductions_mortgage_credit()}</span>
        <input
          type="text"
          name="mortgageDeductionAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={mortgageDeductionAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(mortgageDeductionAmount)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_political_donation_credit()}
        </span>
        <input
          type="text"
          name="politicalDonationCreditAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={politicalDonationCreditAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(politicalDonationCreditAmount)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_housing_renovation_credit()}
        </span>
        <input
          type="text"
          name="housingRenovationCreditAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={housingRenovationCreditAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(housingRenovationCreditAmount)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_foreign_tax_credit()}
        </span>
        <input
          type="text"
          name="foreignTaxCreditAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={foreignTaxCreditAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(foreignTaxCreditAmount)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">{m.income_deductions_other_tax_credit()}</span>
        <input
          type="text"
          name="otherTaxCreditAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={otherTaxCreditAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(otherTaxCreditAmount)}
      </label>
      <label class="block">
        <span class="text-xs text-muted-foreground">
          {m.income_deductions_disaster_exemption()}
        </span>
        <input
          type="text"
          name="disasterExemptionAmount"
          autocomplete="off"
          inputmode="numeric"
          bind:value={disasterExemptionAmount}
          class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground font-mono"
        />
        {@render amountError(disasterExemptionAmount)}
      </label>
    </div>
  </section>

  {#if noticesVisible}
    <section
      data-section="filing-notices"
      class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground"
    >
      <h3 class="text-lg font-semibold">{m.income_filing_notices_title()}</h3>
      <p class="text-xs text-muted-foreground">{m.income_filing_notices_intro()}</p>
      <p class="text-xs text-muted-foreground">{m.income_filing_notices_in_xtx()}</p>
      <p class="text-xs text-muted-foreground">{m.income_filing_notices_deadline_note()}</p>
      <div class="space-y-2 pt-2 border-t">
        <h4 class="text-sm font-semibold">{m.income_filing_notices_withdrawal_title()}</h4>
        <p class="text-xs text-muted-foreground">{m.income_filing_notices_withdrawal_hint()}</p>
        <label class="flex items-center gap-2 py-2">
          <input
            type="checkbox"
            name="filingNoticeWithdrawalChecked"
            checked={withdrawalChecked}
            onchange={(e) => toggleWithdrawal(e.currentTarget.checked)}
          />
          <span class="text-sm">{m.income_filing_notices_withdrawal_checkbox()}</span>
        </label>
        {#if withdrawalChecked}
          <label class="block pl-6 sm:max-w-xs">
            <span class="text-xs text-muted-foreground">
              {m.income_filing_notices_withdrawal_year()}
            </span>
            <input
              type="number"
              name="filingNoticeWithdrawalYear"
              autocomplete="off"
              value={withdrawalYear}
              oninput={assignInputNumberOrEmpty((v) => (withdrawalYear = v))}
              min={withdrawalRange.min}
              max={withdrawalRange.max}
              step="1"
              class="mt-1 w-full px-3 py-2 bg-background border rounded text-foreground"
            />
            {#if withdrawalYearInvalid}
              <span class="block mt-1 text-xs text-destructive">
                {filingTypeCache === 'white'
                  ? m.income_filing_notices_withdrawal_year_white({ year })
                  : m.income_filing_notices_withdrawal_year_blue(withdrawalRange)}
              </span>
            {/if}
          </label>
        {/if}
      </div>
      <div data-filing-notices-part="business" class="space-y-2 pt-2 border-t">
        <h4 class="text-sm font-semibold">{m.income_filing_notices_business_title()}</h4>
        {@render noticePartFields(businessNotices, 'business')}
      </div>
      {#if ledger.realEstateIncomeEnabled}
        <div data-filing-notices-part="realEstate" class="space-y-2 pt-2 border-t">
          <h4 class="text-sm font-semibold">{m.income_filing_notices_real_estate_title()}</h4>
          {@render noticePartFields(realEstateNotices, 'realEstate')}
        </div>
      {/if}
    </section>
  {/if}

  {#if loadError === '' && !incomeUnavailable}
    <section class="space-y-2 border rounded-lg p-6 bg-card text-card-foreground">
      <h3 class="text-lg font-semibold">{m.income_deductions_result_title()}</h3>
      <div class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <span class="text-muted-foreground">{m.income_deductions_result_basic()}</span><span
          class="font-mono text-right"
        >
          {formatJPY(result.basicDeduction)}
        </span>
        <span class="text-muted-foreground">
          {m.income_deductions_result_social_insurance()}
        </span><span class="font-mono text-right">
          {formatJPY(result.socialInsuranceDeduction)}
        </span>
        <span class="text-muted-foreground">
          {m.income_deductions_result_small_business_mutual_aid()}
        </span><span class="font-mono text-right">
          {formatJPY(result.smallBusinessMutualAidDeduction)}
        </span>
        <span class="text-muted-foreground">
          {m.income_deductions_result_life_insurance()}
        </span><span class="font-mono text-right">{formatJPY(result.lifeInsuranceDeduction)}</span>
        <span class="text-muted-foreground">
          {m.income_deductions_result_earthquake_insurance()}
        </span><span class="font-mono text-right">
          {formatJPY(result.earthquakeInsuranceDeduction)}
        </span>
        <span class="text-muted-foreground">
          {m.income_deductions_result_medical_expense()}
        </span><span class="font-mono text-right">{formatJPY(result.medicalExpenseDeduction)}</span>
        <span class="text-muted-foreground">{m.income_deductions_result_donation()}</span><span
          class="font-mono text-right"
        >
          {formatJPY(result.donationDeduction)}
        </span>
        <span class="text-muted-foreground">{m.income_deductions_result_casualty_loss()}</span><span
          class="font-mono text-right"
        >
          {formatJPY(result.casualtyLossDeduction)}
        </span>
        <span class="text-muted-foreground">{m.income_deductions_result_disability()}</span><span
          class="font-mono text-right"
        >
          {formatJPY(result.disabilityDeduction)}
        </span>
        <span class="text-muted-foreground">
          {m.income_deductions_result_single_parent_or_widow()}
        </span><span class="font-mono text-right">
          {formatJPY(result.singleParentOrWidowDeduction)}
        </span>
        <span class="text-muted-foreground">
          {m.income_deductions_result_working_student()}
        </span><span class="font-mono text-right">{formatJPY(result.workingStudentDeduction)}</span>
        <span class="text-muted-foreground">{m.income_deductions_result_spouse()}</span><span
          class="font-mono text-right"
        >
          {formatJPY(result.spouseDeduction)}
        </span>
        <span class="text-muted-foreground">{m.income_deductions_result_dependent()}</span><span
          class="font-mono text-right"
        >
          {formatJPY(result.dependentDeduction)}
        </span>
        <span class="text-muted-foreground">
          {m.income_deductions_result_specific_relative_special()}
        </span><span class="font-mono text-right">
          {formatJPY(result.specificRelativeSpecialDeduction)}
        </span>
        <span class="font-semibold border-t pt-1">{m.income_deductions_result_total()}</span><span
          class="font-mono text-right font-semibold border-t pt-1"
        >
          {formatJPY(result.total)}
        </span>
        <span class="text-muted-foreground">
          {m.income_deductions_result_taxable_income()}
        </span><span class="font-mono text-right">{formatJPY(taxableIncome)}</span>
        <span class="text-muted-foreground">{m.income_deductions_result_income_tax()}</span><span
          class="font-mono text-right"
        >
          {formatJPY(tax.baseIncomeTax)}
        </span>
        <span class="text-muted-foreground">{m.income_deductions_result_surtax()}</span><span
          class="font-mono text-right"
        >
          {formatJPY(tax.reconstructionSurtax)}
        </span>
        {#if year >= 2027}
          <span class="text-muted-foreground">
            {m.income_deductions_result_defense_surtax()}
          </span><span class="font-mono text-right">{formatJPY(tax.defenseSurtax)}</span>
        {/if}
        <span class="font-semibold border-t pt-1">
          {year >= 2027
            ? m.income_deductions_result_tax_total_with_defense()
            : m.income_deductions_result_final_tax()}
        </span><span class="font-mono text-right font-semibold border-t pt-1">
          {formatJPY(tax.taxTotal)}
        </span>
        {#if foreignTaxCredit.greaterThan(0)}
          <span class="text-muted-foreground">{m.income_deductions_foreign_tax_credit()}</span><span
            class="font-mono text-right"
          >
            {formatJPY(foreignTaxCredit)}
          </span>
        {/if}
        <span class="text-muted-foreground">{m.income_deductions_result_withholding()}</span><span
          class="font-mono text-right"
        >
          {formatJPY(withholding)}
        </span>
        <span class="font-semibold border-t pt-1">
          {m.income_deductions_result_net_tax_due()}
        </span><span class="font-mono text-right font-semibold border-t pt-1">
          {formatJPY(tax.filingTaxDue)}
        </span>
      </div>
    </section>
  {/if}

  <div class="flex items-center gap-3 justify-end">
    {#if yearInvalid}
      <span class="text-xs text-destructive">
        {m.common_integer_invalid({ min: PROCESSING_YEAR_MIN, max: PROCESSING_YEAR_MAX })}
      </span>
    {:else if loadError}
      <span class="text-xs text-destructive">{m.income_deductions_load_failed_short()}</span>
    {:else if invalidFieldCount > 0}
      <span class="text-xs text-destructive">
        {m.income_deductions_invalid_count({ count: invalidFieldCount })}
      </span>
    {:else if saveError}
      <span class="text-xs text-destructive">{saveError}</span>
    {:else if saved && !isDirty}
      <span class="text-xs text-success">{m.income_deductions_saved()}</span>
    {/if}
    <button
      type="button"
      onclick={save}
      disabled={loadedYear !== year || yearInvalid || loadError !== '' || invalidFieldCount > 0}
      class="px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {m.income_deductions_save()}
    </button>
  </div>
</div>
