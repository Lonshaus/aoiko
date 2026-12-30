import { db } from '../db/db';
import {
  isJournalAmountTooLarge,
  normalizeAmountInput,
  parseAmountInput,
  parseIntegerInput,
} from '../lib/amount-input';
import { getSetting } from '../lib/settings';
import { isDatabaseError } from '../lib/storage-error';
import { describeInvalidFixedAssets, findInvalidFixedAssets } from './fixed-asset-check';
import {
  buildDepreciationInputs,
  computeYearDepreciationAll,
  loadEffectiveBusinessDates,
} from './depreciation';
import {
  ASSET_CLASS_MAX,
  BUSINESS_OR_ASSET_TYPE_MAX,
  CURRENT_METHOD_MAX,
  MEMO_MAX,
  NEW_METHOD_MAX,
} from '../tax-schema/2026/xtx-filing-notices';
import { m } from '../paraglide/messages';

const AGE_RANGE = { min: 0, max: 120 };
const MONTHS_RANGE = { min: 0, max: 12 };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
// 読む側（toDec・toRowAmount・settings.ts）は parseAmountInput で読み、読めなければ 0 や未記入にしてしまう。
// 黙って別の値で出力しないよう、同じ読み方で読めない値を先に見つける。未指定は空欄と同じ扱い
function isStoredAmountInvalid(v: unknown): boolean {
  if (v === undefined) {
    return false;
  }
  if (typeof v !== 'string') {
    return true;
  }
  return normalizeAmountInput(v) !== '' && parseAmountInput(v) === undefined;
}

function isStoredIntegerInvalid(v: unknown, range: { min: number; max: number }): boolean {
  return typeof v !== 'number' || parseIntegerInput(String(v), range) === undefined;
}

const TOP_LEVEL_AMOUNTS: [string, () => string][] = [
  ['socialInsurancePaid', m.income_deductions_social_insurance_paid],
  ['smallBusinessMutualAidPaid', m.income_deductions_small_business_mutual_aid_paid],
  ['earthquakeInsurancePaid', m.income_deductions_earthquake_insurance_paid],
  ['oldLongTermInsurancePaid', m.income_deductions_old_long_term_insurance_paid],
  ['medicalExpensePaid', m.income_deductions_medical_expense_paid],
  ['medicalInsuranceReimbursement', m.income_deductions_medical_insurance_reimbursement],
  ['donationAmount', m.income_deductions_donation_amount],
  ['casualtyLossDeduction', m.income_deductions_casualty_loss_deduction],
  ['dividendDeductionAmount', m.income_deductions_dividend_credit],
  ['mortgageDeductionAmount', m.income_deductions_mortgage_credit],
  ['politicalDonationCreditAmount', m.income_deductions_political_donation_credit],
  ['housingRenovationCreditAmount', m.income_deductions_housing_renovation_credit],
  ['foreignTaxCreditAmount', m.income_deductions_foreign_tax_credit],
  ['otherTaxCreditAmount', m.income_deductions_other_tax_credit],
  ['disasterExemptionAmount', m.income_deductions_disaster_exemption],
  ['otherWithholdingTax', m.income_deductions_other_withholding_tax],
  ['priorPriorBusinessRevenue', m.income_prior_prior_business_revenue],
  ['priorPriorRealEstateRevenue', m.income_prior_prior_real_estate_revenue],
];

const LIFE_INSURANCE_AMOUNTS: [string, () => string][] = [
  ['newGeneral', m.income_deductions_life_insurance_new_general],
  ['oldGeneral', m.income_deductions_life_insurance_old_general],
  ['newMedical', m.income_deductions_life_insurance_new_medical],
  ['newPension', m.income_deductions_life_insurance_new_pension],
  ['oldPension', m.income_deductions_life_insurance_old_pension],
];

const PAYEE_TABLES: [string, () => string][] = [
  ['rentPaid', m.income_deductions_real_estate_rent_paid_title],
  ['loanInterestPaid', m.income_deductions_real_estate_loan_interest_paid_title],
  ['professionalFeesPaid', m.income_deductions_real_estate_professional_fees_title],
];
// 利子・配当・総合譲渡・一時所得の欄。金額は personalDeductionsToCtx が読めなければ 0 にし、
// 文字欄は .xtx の組み立てで文字列として扱うため、読めない値を欄の名前で返す
function pushGeneralIncomeIssues(stored: Record<string, unknown>, bad: string[]): void {
  const amountsOf = (
    value: unknown,
    fields: [string, () => string][],
    title: () => string,
  ): void => {
    if (!isRecord(value)) {
      bad.push(title());
      return;
    }
    for (const [key, label] of fields) {
      if (isStoredAmountInvalid(value[key])) {
        bad.push(label());
      }
    }
  };
  if (stored.interestIncome) {
    amountsOf(
      stored.interestIncome,
      [
        ['amount', m.income_general_interest_amount],
        ['withholdingTax', m.income_general_interest_withholding],
      ],
      m.income_general_interest_amount,
    );
  }
  if (stored.dividendIncome) {
    amountsOf(
      stored.dividendIncome,
      [
        ['revenue', m.income_general_dividend_revenue],
        ['debtInterest', m.income_general_dividend_debt_interest],
        ['withholdingTax', m.income_general_dividend_withholding],
      ],
      m.income_general_dividend_revenue,
    );
  }
  const items = stored.generalTransferIncome;
  if (items !== undefined) {
    if (!Array.isArray(items)) {
      bad.push(m.income_general_transfer_title());
    } else {
      for (const item of items as unknown[]) {
        amountsOf(
          item,
          [
            ['revenue', m.income_general_transfer_revenue],
            ['acquisitionCost', m.income_general_transfer_acquisition_cost],
            ['expenses', m.income_general_transfer_expenses],
          ],
          m.income_general_transfer_title,
        );
        if (isRecord(item) && item.term !== 'short' && item.term !== 'long') {
          bad.push(m.income_general_transfer_title());
        }
      }
    }
  }
  if (stored.occasionalIncome) {
    const occasional = stored.occasionalIncome;
    amountsOf(
      occasional,
      [
        ['revenue', m.income_general_occasional_revenue],
        ['expenses', m.income_general_occasional_expenses],
        ['withholdingTax', m.income_general_occasional_withholding],
      ],
      m.income_general_occasional_revenue,
    );
    if (isRecord(occasional)) {
      for (const [key, label] of [
        ['category', m.income_general_occasional_category],
        ['payerName', m.income_general_occasional_payer_name],
        ['payerAddress', m.income_general_occasional_payer_address],
      ] as const) {
        if (occasional[key] !== undefined && typeof occasional[key] !== 'string') {
          bad.push(label());
        }
      }
    }
  }
}
// .xtx では届出の年分と廃業日を令和（gen:yy は 1〜99）で書くため、2019〜2117 年だけを書ける。
// 採用した年は昭和（1926 年〜）まで書ける
export const FILING_NOTICE_YEAR_MIN = 2019;
export const FILING_NOTICE_YEAR_MAX = 2117;
export const ADOPTED_YEAR_MIN = 1926;
export const FILING_NOTICE_DATE_MIN = `${FILING_NOTICE_YEAR_MIN}-01-01`;
export const FILING_NOTICE_DATE_MAX = `${FILING_NOTICE_YEAR_MAX}-12-31`;

export function isFilingNoticeDate(v: unknown): boolean {
  if (typeof v !== 'string') {
    return false;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!match) {
    return false;
  }
  const [y, mo, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  const exists =
    date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
  return exists && v >= FILING_NOTICE_DATE_MIN && v <= FILING_NOTICE_DATE_MAX;
}

export function isFilingNoticeYearInvalid(v: unknown): boolean {
  return (
    typeof v !== 'number' ||
    !Number.isInteger(v) ||
    v < FILING_NOTICE_YEAR_MIN ||
    v > FILING_NOTICE_YEAR_MAX
  );
}

export function isAdoptedYearInvalid(v: unknown): boolean {
  return (
    typeof v !== 'number' ||
    !Number.isInteger(v) ||
    v < ADOPTED_YEAR_MIN ||
    v > FILING_NOTICE_YEAR_MAX
  );
}

export function isFilingNoticeTextTooLong(v: unknown, max: number): boolean {
  return typeof v !== 'string' || [...v].length > max;
}

export function isFilingNoticeTextMissing(v: unknown): boolean {
  return typeof v !== 'string' || v.trim() === '';
}

export type FilingNoticeRequiredField = 'businessOrAssetType' | 'assetClass' | 'newMethod';

// 資産の区分は有価証券・暗号資産の届出書に欄がないため、棚卸資産と減価償却資産でだけ必須にする
export function missingFilingNoticeFields(app: {
  assetType?: unknown;
  businessOrAssetType?: unknown;
  assetClass?: unknown;
  newMethod?: unknown;
}): FilingNoticeRequiredField[] {
  const missing: FilingNoticeRequiredField[] = [];
  if (isFilingNoticeTextMissing(app.businessOrAssetType)) {
    missing.push('businessOrAssetType');
  }
  if (
    (app.assetType === 'inventory' || app.assetType === 'depreciable') &&
    isFilingNoticeTextMissing(app.assetClass)
  ) {
    missing.push('assetClass');
  }
  if (isFilingNoticeTextMissing(app.newMethod)) {
    missing.push('newMethod');
  }
  return missing;
}

const METHOD_APPLICATION_KINDS: readonly unknown[] = ['notice', 'change'];
const METHOD_APPLICATION_ASSET_TYPES: readonly unknown[] = [
  'inventory',
  'securities',
  'crypto',
  'depreciable',
];

function isMethodApplicationInvalid(v: unknown): boolean {
  if (!isRecord(v)) {
    return true;
  }
  const optionalText = (x: unknown, max: number) =>
    x !== undefined && isFilingNoticeTextTooLong(x, max);
  return (
    !METHOD_APPLICATION_KINDS.includes(v.kind) ||
    !METHOD_APPLICATION_ASSET_TYPES.includes(v.assetType) ||
    isFilingNoticeTextTooLong(v.businessOrAssetType, BUSINESS_OR_ASSET_TYPE_MAX) ||
    isFilingNoticeTextTooLong(v.assetClass, ASSET_CLASS_MAX) ||
    isFilingNoticeTextTooLong(v.newMethod, NEW_METHOD_MAX) ||
    missingFilingNoticeFields(v).length > 0 ||
    optionalText(v.currentMethod, CURRENT_METHOD_MAX) ||
    optionalText(v.memo, MEMO_MAX) ||
    (v.currentAdoptedYear !== undefined && isAdoptedYearInvalid(v.currentAdoptedYear))
  );
}
// 読めない欄の名前を返す。事業用と不動産用は同じ欄名になるため、呼び出し側で重複を除く
function invalidFilingNoticePartLabels(part: unknown): string[] {
  if (part === undefined) {
    return [];
  }
  if (!isRecord(part)) {
    return [m.income_filing_notices_title()];
  }
  const bad: string[] = [];
  if (part.closureDate !== undefined && !isFilingNoticeDate(part.closureDate)) {
    bad.push(m.income_filing_notices_closure_date());
  }
  const apps = part.methodApplications;
  if (!Array.isArray(apps) || (apps as unknown[]).some(isMethodApplicationInvalid)) {
    bad.push(m.income_filing_notices_methods_title());
  }
  return bad;
}

function invalidFilingNoticeLabels(notices: unknown): string[] {
  if (notices === undefined) {
    return [];
  }
  if (!isRecord(notices)) {
    return [m.income_filing_notices_title()];
  }
  const bad: string[] = [];
  if (
    notices.blueReturnWithdrawalYear !== undefined &&
    isFilingNoticeYearInvalid(notices.blueReturnWithdrawalYear)
  ) {
    bad.push(m.income_filing_notices_withdrawal_year());
  }
  bad.push(...invalidFilingNoticePartLabels(notices.business));
  bad.push(...invalidFilingNoticePartLabels(notices.realEstate));
  return bad;
}
// 復元された所得控除は主キーしか検査していない。.xtx の変換（personalDeductionsToCtx）が例外にする形と、
// 0 や未記入に置き換えてしまう金額・年齢・月数を、読めない欄の名前の一覧として返す
export function validatePersonalDeductions(stored: unknown): string[] {
  if (!isRecord(stored)) {
    return [m.income_deductions_title()];
  }
  const bad: string[] = [];
  for (const [key, label] of TOP_LEVEL_AMOUNTS) {
    if (isStoredAmountInvalid(stored[key])) {
      bad.push(label());
    }
  }
  const life = stored.lifeInsurance;
  if (!isRecord(life)) {
    bad.push(m.income_deductions_insurance_title());
  } else {
    for (const [key, label] of LIFE_INSURANCE_AMOUNTS) {
      if (isStoredAmountInvalid(life[key])) {
        bad.push(label());
      }
    }
  }
  const spouse = stored.spouse;
  if (spouse !== undefined && spouse !== null && spouse !== false) {
    if (!isRecord(spouse) || isStoredAmountInvalid(spouse.totalIncome)) {
      bad.push(m.income_deductions_spouse_income());
    }
    if (!isRecord(spouse) || isStoredIntegerInvalid(spouse.age, AGE_RANGE)) {
      bad.push(m.income_deductions_spouse_age());
    }
  }
  const dependents = stored.dependents;
  if (!Array.isArray(dependents)) {
    bad.push(m.income_deductions_dependents_title());
  } else {
    for (const d of dependents as unknown[]) {
      if (!isRecord(d) || isStoredAmountInvalid(d.totalIncome)) {
        bad.push(m.income_deductions_dependent_income());
      }
      if (!isRecord(d) || isStoredIntegerInvalid(d.age, AGE_RANGE)) {
        bad.push(m.income_deductions_dependent_age());
      }
    }
  }
  const familyEmployees = stored.familyEmployees;
  if (familyEmployees !== undefined) {
    if (!Array.isArray(familyEmployees)) {
      bad.push(m.income_deductions_family_employees_title());
    } else {
      for (const f of familyEmployees as unknown[]) {
        if (!isRecord(f) || isStoredIntegerInvalid(f.age, AGE_RANGE)) {
          bad.push(m.income_deductions_family_employee_age());
        }
        if (!isRecord(f) || isStoredIntegerInvalid(f.monthsWorked, MONTHS_RANGE)) {
          bad.push(m.income_deductions_family_employee_months_worked());
        }
      }
    }
  }
  const salary = stored.salaryIncome;
  if (salary) {
    if (!isRecord(salary) || isStoredAmountInvalid(salary.paidAmount)) {
      bad.push(m.income_deductions_salary_paid_amount());
    }
    if (!isRecord(salary) || isStoredAmountInvalid(salary.withholdingTax)) {
      bad.push(m.income_deductions_salary_withholding_tax());
    }
  }
  const misc = stored.miscIncome;
  if (misc) {
    const r = isRecord(misc) ? misc : {};
    for (const [key, label] of [
      ['publicPensionAmount', m.income_deductions_public_pension_amount],
      ['otherIncome', m.income_deductions_other_misc_income],
      ['otherExpenses', m.income_deductions_other_misc_expenses],
    ] as const) {
      if (!isRecord(misc) || isStoredAmountInvalid(r[key])) {
        bad.push(label());
      }
    }
  }
  pushGeneralIncomeIssues(stored, bad);
  const realEstate = stored.realEstateIncome;
  if (realEstate) {
    if (!isRecord(realEstate)) {
      bad.push(m.income_deductions_real_estate_title());
    } else {
      if (isStoredAmountInvalid(realEstate.landLoanInterestAmount)) {
        bad.push(m.income_deductions_real_estate_land_loan_interest());
      }
      for (const [key, label] of PAYEE_TABLES) {
        const rows = realEstate[key];
        if (!rows) {
          continue;
        }
        const ok =
          Array.isArray(rows) &&
          (rows as unknown[]).every(
            (row) =>
              isRecord(row) &&
              typeof row.amount === 'string' &&
              !isStoredAmountInvalid(row.amount) &&
              !isStoredAmountInvalid(row.deductibleAmount) &&
              !isStoredAmountInvalid(row.yearEndBalance) &&
              !isStoredAmountInvalid(row.withholdingTax),
          );
        if (!ok) {
          bad.push(label());
        }
      }
    }
  }
  bad.push(...invalidFilingNoticeLabels(stored.filingNotices));
  return [...new Set(bad)];
}
// 消費税の判定・.xtx・弥生 CSV が settings.ts 経由で読む金額設定。欄の名前と、その欄が持つ保存値（行の欄は複数）を並べる
async function loadConsumptionTaxAmounts(
  year: number,
): Promise<{ label: string; values: unknown[] }[]> {
  const map: unknown = await getSetting('wariBaseAdjustments');
  const stored = isRecord(map) ? map[year] : undefined;
  const wari = isRecord(stored) ? stored : {};
  const rows: unknown = wari.specifiedSmallAssetTransfers;
  return [
    {
      label: m.settings_ct_base_period_sales(),
      values: [await getSetting('basePeriodTaxableSales')],
    },
    {
      label: m.settings_ct_specified_period_sales(),
      values: [await getSetting('specifiedPeriodTaxableSales')],
    },
    { label: m.reports_wari_sales_return_tax_78(), values: [wari.salesReturnTax78] },
    { label: m.reports_wari_sales_return_tax_624(), values: [wari.salesReturnTax624] },
    {
      label: m.reports_wari_specified_small_asset_transfers(),
      values: Array.isArray(rows) ? (rows as unknown[]).filter(isRecord).map((t) => t.netTax) : [],
    },
  ];
}
// 読めない値は「未設定」として扱われ、気づかないうちに判定が変わってしまう
export async function findInvalidConsumptionTaxSettings(year: number): Promise<string[]> {
  const amounts = await loadConsumptionTaxAmounts(year);
  return amounts.filter((a) => a.values.some(isStoredAmountInvalid)).map((a) => a.label);
}
// 読めても 100 兆円以上だと、.xtx の 15 桁や索引の 14 桁に収まらない値を気づかないうちに出力してしまう。読めない値は上の検査が受け持つ
export async function findOversizedConsumptionTaxSettings(year: number): Promise<string[]> {
  const amounts = await loadConsumptionTaxAmounts(year);
  return amounts.filter((a) => a.values.some(isJournalAmountTooLarge)).map((a) => a.label);
}
// .xtx を出す前に、保存済みの値のうち出力が黙って 0・未記入・例外になるものを並べる。
// income は所得税（所得控除・固定資産）、consumption は消費税の設定を見る
export async function findInvalidStoredAmounts(
  year: number,
  scope: 'income' | 'consumption',
): Promise<string[]> {
  if (scope === 'consumption') {
    return findInvalidConsumptionTaxSettings(year);
  }
  const found: string[] = [];
  const stored = await db.personalDeductions.get(year);
  if (stored !== undefined) {
    found.push(...validatePersonalDeductions(stored));
  }
  const assets = await db.fixedAssets.toArray();
  const invalidAssets = findInvalidFixedAssets(assets);
  if (invalidAssets.length > 0) {
    found.push(describeInvalidFixedAssets(invalidAssets));
    return found;
  }
  // 値が読めても計算できない資産（少額特例の落選で率表に無い耐用年数になる等）は .xtx の組み立て中に投げる。
  // 償却仕訳の生成と同じ計算を先に通し、資産の名前付きで示す
  try {
    const dates = await loadEffectiveBusinessDates();
    const inputs = buildDepreciationInputs(
      assets,
      dates.businessStartDates,
      dates.businessCloseDate,
    );
    computeYearDepreciationAll(assets, year, inputs);
  } catch (e) {
    // 読み取りの失敗は読めない値ではないため、上の 2 つの読み取りと同じく投げる。
    if (isDatabaseError(e)) {
      throw e;
    }
    found.push(e instanceof Error ? e.message : String(e));
  }
  return found;
}

export class OversizedStoredValuesError extends Error {
  constructor(items: readonly string[]) {
    super(m.stored_values_too_large({ items: items.join('、') }));
    this.name = 'OversizedStoredValuesError';
  }
}

export class InvalidStoredValuesError extends Error {
  constructor(items: readonly string[]) {
    super(m.stored_values_invalid({ items: items.join('、') }));
    this.name = 'InvalidStoredValuesError';
  }
}
