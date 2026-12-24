// 令和 8 年分（2026 年度）.xtx XML 出力。
//
// 国税庁公式 W3C XSD（e-tax19）由来の schema を 2 段式 ID/IDREF 文書モデルで駆動し、
// 確定申告書（KOA020）+ 決算書・収支内訳書を 1 つの送信データ
// （手続 RKO0010 = 所得税及び復興特別所得税申告）に併載する。青色申告は
// 青色申告決算書一般用（KOA210）、白色申告は収支内訳書一般用（KOA110）を同梱する。
//
// ⚠ aoiko は事業の損益のみを扱う。確定申告書 KOA020 の「事業」部分
// （営業等収入・事業所得・（青色申告のみ）青色申告特別控除）と申告者情報（IT部で必須）は
// 必ず載る。所得控除・税額計算は、利用者が personalDeductions を入力した場合のみ載せ、
// 未入力の場合は従来どおり利用者が e-Tax 上で補完する。
// 決算書・収支内訳書側は PL/BS/月別を記載する。実申告可否は e-Taxソフト(DL版) での
// 実機取込検証を経て利用者が確認すること（docs/xtx-spec/README.md・DISCLAIMER.md 参照）。

import type { BSReport, MonthlyReport, PLReport } from '../../domain/reports';
import type {
  FixedAsset,
  PersonalDeductionFamilyEmployee,
  PersonalDeductionInput,
} from '../../db/types';
import { familyEmployeeExclusion } from './family-employee-deduction';
import { D, type Decimal } from '../../lib/decimal';
import {
  isAmountInputMalformed,
  normalizeAmountInput,
  parseAmountInput,
} from '../../lib/amount-input';
import koa020 from './xtx-schema-koa020.generated.json';
import koa210 from './xtx-schema-koa210.generated.json';
import koa110 from './xtx-schema-koa110.generated.json';
import koa220 from './xtx-schema-koa220.generated.json';
import koa130 from './xtx-schema-koa130.generated.json';
import type { XtxSchema } from './xtx-schema';
import { buildXtxBundle, type XtxFilerInfo, type XtxFormInput } from './xtx-document';
import { todayISO } from '../../lib/date';
import type { AoiroDeductionKind } from './aoiro-deduction';
import type { IncomeDeductionInput, TaxCreditInput } from './income-deductions';
import type { FixedAssetTransfer, GeneralIncomeInput } from './general-income';
import type { OtherIncomeInput } from './other-income';
import type { RealEstateIncomeCtx } from './real-estate-income';
import type { XtxDetailOverflowRow } from './xtx-mapping-shared';
import {
  buildFilingNoticeValues,
  filingNoticeRows,
  KOA110_FILING_NOTICE_TAGS,
  KOA130_FILING_NOTICE_TAGS,
  KOA210_FILING_NOTICE_TAGS,
  KOA220_FILING_NOTICE_TAGS,
  type XtxFilingNoticeOutput,
  type XtxFilingNotices,
} from './xtx-filing-notices';
import {
  koa020DetailOverflow,
  mapKoa020LeafValues,
  mapKoa020RawValues,
  mapKoa020RepeatedValues,
  mapKoa020Values,
} from './xtx-mapping-koa020';
import {
  koa210AdditionalExpenseOverflow,
  koa210DetailOverflow,
  mapKoa210RepeatedValues,
  mapKoa210Values,
} from './xtx-mapping-koa210';
import {
  koa110AdditionalExpenseOverflow,
  koa110DetailOverflow,
  mapKoa110Values,
  mapKoa110RepeatedValues,
} from './xtx-mapping-koa110';
import {
  koa220AdditionalExpenseOverflow,
  koa220DetailOverflow,
  mapKoa220RepeatedValues,
  mapKoa220Values,
} from './xtx-mapping-koa220';
import {
  koa130AdditionalExpenseOverflow,
  koa130DetailOverflow,
  mapKoa130RepeatedValues,
  mapKoa130Values,
} from './xtx-mapping-koa130';
// 不動産所得の損益（realEstatePl）はあるのに、青色申告特別控除の上限
// （10万/65万）を決める businessScale 等の入力（personalDeductions.realEstateIncome）が
// 無い状態。上限を推測すると誤った金額の申告書を作ってしまうため、出力を拒否する。
export class RealEstateIncomeInputMissingError extends Error {
  constructor() {
    super(
      '不動産所得の損益があるのに、所得控除画面の不動産所得欄が未入力です。所得控除画面で不動産所得のセクションを入力・保存してください。',
    );
    this.name = 'RealEstateIncomeInputMissingError';
  }
}
// 令和9年分の確定申告書と防衛特別所得税申告書の様式が未公表で、現行の様式には
// 防衛特別所得税の欄がない。税額が合わない申告書を作らないよう、これより後の年分は出力しない。
export const INCOME_TAX_XTX_LAST_YEAR = 2026;
export class IncomeTaxXtxYearUnsupportedError extends Error {
  readonly year: number;
  constructor(year: number) {
    super(`${year} 年分の所得税 .xtx 出力は未対応です（${INCOME_TAX_XTX_LAST_YEAR} 年分まで）。`);
    this.name = 'IncomeTaxXtxYearUnsupportedError';
    this.year = year;
  }
}
// 納税地の区分。住所地（所得税法15条）・居所（同15条2号）・事業所等（同16条2項）
export type TaxPlaceKind = 'domicile' | 'abode' | 'businessPlace';
// 申告者情報（e-Tax 提出用）。IT部の定義側の必須・任意項目に対応する。
export interface XtxFiler {
  riyoshaId: string; // 利用者識別番号（16桁）
  name: string; // 氏名・名称
  zip: string; // 郵便番号（7桁・ハイフン無し）
  address: string; // 納税地
  taxPlaceKind?: TaxPlaceKind; // 納税地の区分。未指定は住所地
  domicileAddress?: string; // 住所（納税地が住所地以外のとき）
  businessPlaceAddress?: string; // 事業所所在地
  zeimushoCode: string; // 提出先税務署コード（5桁）
  zeimushoName: string; // 提出先税務署名
}
// 確定申告方式。青色申告特別控除・決算書の様式（KOA210/KOA110）に影響する。
export type FilingType = 'blue' | 'white';

export interface XtxContext {
  year: number;
  /** 減価償却明細の計算に使う帳簿データの実年。未指定は year（testReiwa7 の年分ラベル差替時のみ相違） */
  dataYear?: number;
  businessName: string;
  invoiceNumber: string;
  monthly: MonthlyReport;
  pl: PLReport;
  bs: BSReport;
  filer: XtxFiler;
  filingType: FilingType;
  aoiroDeductionKind: AoiroDeductionKind;
  /** 所得税法67条1項（小規模事業者の現金主義）の適用を受けるか（措法25条の2の各項に影響） */
  cashBasis?: boolean;
  /** 白色申告の収支内訳書第2頁（減価償却資産の明細）用。青色申告時は未使用 */
  fixedAssets: FixedAsset[];
  /** 少額特例の年合計上限の月割に使う年ごとの開業日（loadEffectiveBusinessDates の値）。未指定は開業日なし（全年扱い） */
  businessStartDates?: readonly string[];
  /** 少額特例の年合計上限の月割に使う廃業日。未指定は廃業なし（全年扱い） */
  businessCloseDate?: string;
  /** 不動産所得のPL（incomeType: 'realEstate' の仕訳から buildPL で算出）。無ければ不動産所得なし */
  realEstatePl?: PLReport;
  /** 当年に処分した固定資産の総合譲渡所得（resolveFixedAssetTransfer の結果）。未指定は当年の処分なし */
  fixedAssetTransfer?: FixedAssetTransfer;
  /** 所得控除・税額控除・給与/雑所得の入力（合計所得金額・総所得金額等は ctx から導出するため含めない）。未入力なら KOA020 側は出力しない */
  personalDeductions?: Omit<IncomeDeductionInput, 'legalTotalIncome' | 'totalIncomeEtc'> &
    TaxCreditInput &
    OtherIncomeInput &
    GeneralIncomeInput & {
      realEstateIncome?: RealEstateIncomeCtx;
      familyEmployees?: PersonalDeductionFamilyEmployee[];
      /** 前々年分の事業所得に係る総収入金額（措法25条の2第2項、令和9年分以後） */
      priorPriorBusinessRevenue?: Decimal;
      /** 前々年分の不動産所得に係る総収入金額（同上） */
      priorPriorRealEstateRevenue?: Decimal;
      /** 家内労働者等の必要経費の特例（措法27条）の適用を受けるか */
      homeWorker?: boolean;
    };
  /** 届出事項の内容。business は KOA110／KOA210、realEstate は KOA130／KOA220 に対応する */
  filingNotices?: { business?: XtxFilingNotices; realEstate?: XtxFilingNotices };
}

const KOA020_SCHEMA = koa020 as XtxSchema;
const KOA210_SCHEMA = koa210 as XtxSchema;
const KOA110_SCHEMA = koa110 as XtxSchema;
const KOA220_SCHEMA = koa220 as XtxSchema;
const KOA130_SCHEMA = koa130 as XtxSchema;
function businessNoticeOutput(ctx: XtxContext): XtxFilingNoticeOutput {
  return ctx.filingType === 'white'
    ? buildFilingNoticeValues(ctx.filingNotices?.business, KOA110_SCHEMA, KOA110_FILING_NOTICE_TAGS)
    : buildFilingNoticeValues(
        ctx.filingNotices?.business,
        KOA210_SCHEMA,
        KOA210_FILING_NOTICE_TAGS,
      );
}

function realEstateNoticeOutput(ctx: XtxContext): XtxFilingNoticeOutput {
  return ctx.filingType === 'white'
    ? buildFilingNoticeValues(
        ctx.filingNotices?.realEstate,
        KOA130_SCHEMA,
        KOA130_FILING_NOTICE_TAGS,
      )
    : buildFilingNoticeValues(
        ctx.filingNotices?.realEstate,
        KOA220_SCHEMA,
        KOA220_FILING_NOTICE_TAGS,
      );
}
// フォーム入力の生文字列がそのまま保存されているため、読めない値・負の値は例外を投げず 0 扱いにする。
function toDec(s: string): Decimal {
  return parseAmountInput(s) ?? D(0);
}
// 収入金額から計算する方式の公的年金等。読めない収入と 0 円以下の収入は未入力として扱う。
function publicPensionRevenueToCtx(misc: NonNullable<PersonalDeductionInput['miscIncome']>): {
  publicPensionRevenue?: Decimal;
  publicPensionAge65OrOver?: boolean;
} {
  const revenue = parseAmountInput(misc.publicPensionRevenue);
  if (!revenue?.greaterThan(0)) {
    return {};
  }
  return {
    publicPensionRevenue: revenue,
    publicPensionAge65OrOver: misc.publicPensionAge65OrOver ?? false,
  };
}
// 支払先明細の金額は文字列のまま様式へ転記されるため、ここで toDec と同じ読み方にそろえる。
function toRowAmount(s: string): string {
  // 手編集されたバックアップに文字列以外が入っていても、画面の試算を落とさないためそのまま通す
  if (typeof s !== 'string') {
    return s;
  }
  const normalized = normalizeAmountInput(s);
  if (normalized === '') {
    return '';
  }
  return parseAmountInput(normalized) === undefined ? '0' : normalized;
}

function toRowAmounts<T extends { amount: string; deductibleAmount?: string }>(row: T): T {
  return {
    ...row,
    amount: toRowAmount(row.amount),
    ...(row.deductibleAmount !== undefined
      ? { deductibleAmount: toRowAmount(row.deductibleAmount) }
      : {}),
  };
}
// db.personalDeductions（年度ごとに保存された確定額、文字列）を XtxContext.personalDeductions
// （計算用の Decimal 形状）へ変換する。IncomeDeductions.svelte の試算プレビューと
// Reports.svelte の .xtx 出力の両方から、この1関数だけを共通で使う（値の食い違いを防ぐ）。
export function personalDeductionsToCtx(
  stored: Omit<PersonalDeductionInput, 'year' | 'updatedAt'>,
): NonNullable<XtxContext['personalDeductions']> {
  const familyEmployees = stored.familyEmployees ?? [];
  const exclusion = familyEmployeeExclusion(familyEmployees, stored.dependents);
  return {
    socialInsurancePaid: toDec(stored.socialInsurancePaid),
    smallBusinessMutualAidPaid: toDec(stored.smallBusinessMutualAidPaid),
    lifeInsurance: {
      ...(stored.lifeInsurance.newGeneral !== undefined
        ? { newGeneral: toDec(stored.lifeInsurance.newGeneral) }
        : {}),
      ...(stored.lifeInsurance.oldGeneral !== undefined
        ? { oldGeneral: toDec(stored.lifeInsurance.oldGeneral) }
        : {}),
      ...(stored.lifeInsurance.newMedical !== undefined
        ? { newMedical: toDec(stored.lifeInsurance.newMedical) }
        : {}),
      ...(stored.lifeInsurance.newPension !== undefined
        ? { newPension: toDec(stored.lifeInsurance.newPension) }
        : {}),
      ...(stored.lifeInsurance.oldPension !== undefined
        ? { oldPension: toDec(stored.lifeInsurance.oldPension) }
        : {}),
    },
    earthquakeInsurancePaid: toDec(stored.earthquakeInsurancePaid),
    oldLongTermInsurancePaid: toDec(stored.oldLongTermInsurancePaid),
    medicalExpensePaid: toDec(stored.medicalExpensePaid),
    medicalInsuranceReimbursement: toDec(stored.medicalInsuranceReimbursement),
    donationAmount: toDec(stored.donationAmount),
    casualtyLossDeduction: toDec(stored.casualtyLossDeduction),
    isDisabled: stored.isDisabled,
    isSpecialDisabled: stored.isSpecialDisabled,
    isSingleParent: stored.isSingleParent,
    isWidow: stored.isWidow,
    isWorkingStudent: stored.isWorkingStudent,
    ...(stored.spouse && !exclusion.spouseExcluded
      ? {
          spouse: {
            totalIncome: toDec(stored.spouse.totalIncome),
            age: stored.spouse.age,
            ...(stored.spouse.disability !== undefined
              ? { disability: stored.spouse.disability }
              : {}),
          },
        }
      : {}),
    dependents: stored.dependents
      .filter((d) => !exclusion.excludedDependentIds.has(d.id))
      .map((d) => ({
        id: d.id,
        age: d.age,
        totalIncome: toDec(d.totalIncome),
        ...(d.livesWithLinealAscendant !== undefined
          ? { livesWithLinealAscendant: d.livesWithLinealAscendant }
          : {}),
        ...(d.disability !== undefined ? { disability: d.disability } : {}),
        ...(d.claimedByOther !== undefined ? { claimedByOther: d.claimedByOther } : {}),
      })),
    ...(stored.dividendDeductionAmount !== undefined
      ? { dividendDeductionAmount: toDec(stored.dividendDeductionAmount) }
      : {}),
    ...(stored.mortgageDeductionAmount !== undefined
      ? { mortgageDeductionAmount: toDec(stored.mortgageDeductionAmount) }
      : {}),
    ...(stored.politicalDonationCreditAmount !== undefined
      ? { politicalDonationCreditAmount: toDec(stored.politicalDonationCreditAmount) }
      : {}),
    ...(stored.housingRenovationCreditAmount !== undefined
      ? { housingRenovationCreditAmount: toDec(stored.housingRenovationCreditAmount) }
      : {}),
    ...(stored.foreignTaxCreditAmount !== undefined
      ? { foreignTaxCreditAmount: toDec(stored.foreignTaxCreditAmount) }
      : {}),
    ...(stored.otherTaxCreditAmount !== undefined
      ? { otherTaxCreditAmount: toDec(stored.otherTaxCreditAmount) }
      : {}),
    ...(stored.disasterExemptionAmount !== undefined
      ? { disasterExemptionAmount: toDec(stored.disasterExemptionAmount) }
      : {}),
    ...(stored.salaryIncome
      ? {
          salaryIncome: {
            paidAmount: toDec(stored.salaryIncome.paidAmount),
            withholdingTax: toDec(stored.salaryIncome.withholdingTax),
            ...(stored.salaryIncome.lastPaymentBeforeDecember !== undefined
              ? { lastPaymentBeforeDecember: stored.salaryIncome.lastPaymentBeforeDecember }
              : {}),
          },
        }
      : {}),
    ...(stored.miscIncome
      ? {
          miscIncome: {
            // 読めない値も入力のまま保存しているため、ここで未記入に戻さないと ABB01060 に 0 が出る
            ...(stored.miscIncome.publicPensionInputMode === 'revenue'
              ? publicPensionRevenueToCtx(stored.miscIncome)
              : stored.miscIncome.publicPensionAmount !== undefined &&
                  !isAmountInputMalformed(stored.miscIncome.publicPensionAmount)
                ? { publicPensionAmount: toDec(stored.miscIncome.publicPensionAmount) }
                : {}),
            ...(stored.miscIncome.otherIncome !== undefined
              ? { otherIncome: toDec(stored.miscIncome.otherIncome) }
              : {}),
            ...(stored.miscIncome.otherExpenses !== undefined
              ? { otherExpenses: toDec(stored.miscIncome.otherExpenses) }
              : {}),
          },
        }
      : {}),
    ...(stored.otherWithholdingTax !== undefined
      ? { otherWithholdingTax: toDec(stored.otherWithholdingTax) }
      : {}),
    ...(stored.realEstateIncome
      ? {
          realEstateIncome: {
            businessScale: stored.realEstateIncome.businessScale,
            ...(stored.realEstateIncome.landLoanInterestAmount !== undefined
              ? { landLoanInterestAmount: toDec(stored.realEstateIncome.landLoanInterestAmount) }
              : {}),
            ...(stored.realEstateIncome.rentPaid
              ? { rentPaid: stored.realEstateIncome.rentPaid.map(toRowAmounts) }
              : {}),
            ...(stored.realEstateIncome.loanInterestPaid
              ? {
                  loanInterestPaid: stored.realEstateIncome.loanInterestPaid.map((r) => ({
                    ...toRowAmounts(r),
                    ...(r.yearEndBalance !== undefined
                      ? { yearEndBalance: toRowAmount(r.yearEndBalance) }
                      : {}),
                  })),
                }
              : {}),
            ...(stored.realEstateIncome.professionalFeesPaid
              ? {
                  professionalFeesPaid: stored.realEstateIncome.professionalFeesPaid.map((r) => ({
                    ...toRowAmounts(r),
                    ...(r.withholdingTax !== undefined
                      ? { withholdingTax: toRowAmount(r.withholdingTax) }
                      : {}),
                  })),
                }
              : {}),
          },
        }
      : {}),
    ...(familyEmployees.length > 0 ? { familyEmployees } : {}),
    ...(stored.priorPriorBusinessRevenue !== undefined
      ? { priorPriorBusinessRevenue: toDec(stored.priorPriorBusinessRevenue) }
      : {}),
    ...(stored.priorPriorRealEstateRevenue !== undefined
      ? { priorPriorRealEstateRevenue: toDec(stored.priorPriorRealEstateRevenue) }
      : {}),
    ...(stored.homeWorker !== undefined ? { homeWorker: stored.homeWorker } : {}),
    ...(stored.interestIncome
      ? {
          interestIncome: {
            amount: toDec(stored.interestIncome.amount),
            withholdingTax: toDec(stored.interestIncome.withholdingTax ?? ''),
          },
        }
      : {}),
    ...(stored.dividendIncome
      ? {
          dividendIncome: {
            revenue: toDec(stored.dividendIncome.revenue),
            debtInterest: toDec(stored.dividendIncome.debtInterest ?? ''),
            withholdingTax: toDec(stored.dividendIncome.withholdingTax ?? ''),
          },
        }
      : {}),
    ...(stored.generalTransferIncome
      ? {
          generalTransferIncome: stored.generalTransferIncome.map((i) => ({
            term: i.term,
            revenue: toDec(i.revenue),
            acquisitionCost: toDec(i.acquisitionCost ?? ''),
            expenses: toDec(i.expenses ?? ''),
            nonEssential: i.nonEssential ?? false,
          })),
        }
      : {}),
    ...(stored.occasionalIncome
      ? {
          occasionalIncome: {
            revenue: toDec(stored.occasionalIncome.revenue),
            expenses: toDec(stored.occasionalIncome.expenses ?? ''),
            withholdingTax: toDec(stored.occasionalIncome.withholdingTax ?? ''),
            category: stored.occasionalIncome.category ?? '',
            payerName: stored.occasionalIncome.payerName ?? '',
            payerAddress: stored.occasionalIncome.payerAddress ?? '',
          },
        }
      : {}),
  };
}

export function toFilerInfo(f: XtxFiler): XtxFilerInfo {
  return {
    zeimushoCode: f.zeimushoCode,
    zeimushoName: f.zeimushoName,
    riyoshaId: f.riyoshaId,
    name: f.name,
    zip: f.zip,
    address: f.address,
  };
}
// 収支内訳書・決算書の追加科目欄に入りきらなかった経費科目（issue#379）。
// buildXtx2026 と同じ ctx で呼び、書き出せていない金額を利用者へ提示する。
export interface XtxAdditionalExpenseOverflowItem {
  accountName: string;
  amount: string;
}

export function xtxAdditionalExpenseOverflow(ctx: XtxContext): XtxAdditionalExpenseOverflowItem[] {
  if (ctx.filingType === 'white') {
    return [
      ...koa110AdditionalExpenseOverflow(ctx),
      ...(ctx.realEstatePl ? koa130AdditionalExpenseOverflow(ctx) : []),
    ];
  }
  return [
    ...koa210AdditionalExpenseOverflow(ctx),
    ...(ctx.realEstatePl ? koa220AdditionalExpenseOverflow(ctx) : []),
  ];
}
// 明細欄（減価償却・貸家等の状況・支払先・事業専従者）は上限を超えた行を .xtx へ出さない。
// buildXtx2026 と同じ ctx で呼び、出せなかった行を利用者へ提示する。
export interface XtxDetailOverflowItem extends XtxDetailOverflowRow {
  formId: 'KOA020' | 'KOA110' | 'KOA130' | 'KOA210' | 'KOA220';
}

export function xtxDetailOverflow(ctx: XtxContext): XtxDetailOverflowItem[] {
  const withForm = (
    formId: XtxDetailOverflowItem['formId'],
    rows: XtxDetailOverflowRow[],
  ): XtxDetailOverflowItem[] => rows.map((row) => ({ formId, ...row }));
  const realEstateNotices = ctx.filingNotices?.realEstate;
  if (ctx.filingType === 'white') {
    return [
      ...withForm('KOA020', koa020DetailOverflow(ctx)),
      ...withForm('KOA110', koa110DetailOverflow(ctx)),
      ...withForm('KOA110', businessNoticeOutput(ctx).overflow),
      ...(ctx.realEstatePl ? withForm('KOA130', koa130DetailOverflow(ctx)) : []),
      ...(ctx.realEstatePl ? withForm('KOA130', realEstateNoticeOutput(ctx).overflow) : []),
      ...(realEstateNotices && !ctx.realEstatePl
        ? withForm('KOA130', filingNoticeRows(realEstateNotices))
        : []),
    ];
  }
  return [
    ...withForm('KOA020', koa020DetailOverflow(ctx)),
    ...withForm('KOA210', koa210DetailOverflow(ctx)),
    ...withForm('KOA210', businessNoticeOutput(ctx).overflow),
    ...(ctx.realEstatePl ? withForm('KOA220', koa220DetailOverflow(ctx)) : []),
    ...(ctx.realEstatePl ? withForm('KOA220', realEstateNoticeOutput(ctx).overflow) : []),
    ...(realEstateNotices && !ctx.realEstatePl
      ? withForm('KOA220', filingNoticeRows(realEstateNotices))
      : []),
  ];
}

export function buildXtx2026(ctx: XtxContext): string {
  if (ctx.year > INCOME_TAX_XTX_LAST_YEAR) {
    throw new IncomeTaxXtxYearUnsupportedError(ctx.year);
  }
  const creatorName = ctx.businessName.replace(/[\n\r\t]+/g, ' ').trim() || 'aoiko';
  // 事業用の決算書・収支内訳書は常に載る。不動産所得用（KOA220/KOA130）は
  // ctx.realEstatePl がある場合のみ追加で載せる（B7 part2、両方同時申告に対応）。
  const businessNotices = businessNoticeOutput(ctx);
  const businessStatementForm: XtxFormInput =
    ctx.filingType === 'white'
      ? {
          schema: KOA110_SCHEMA,
          values: {},
          leafValues: { ...mapKoa110Values(ctx), ...businessNotices.leafValues },
          repeats: { ...mapKoa110RepeatedValues(ctx), ...businessNotices.repeats },
          raw: businessNotices.raw,
          repeatsRaw: businessNotices.repeatsRaw,
        }
      : {
          schema: KOA210_SCHEMA,
          values: {},
          leafValues: { ...mapKoa210Values(ctx), ...businessNotices.leafValues },
          repeats: { ...mapKoa210RepeatedValues(ctx), ...businessNotices.repeats },
          raw: businessNotices.raw,
          repeatsRaw: businessNotices.repeatsRaw,
        };
  if (ctx.realEstatePl && !ctx.personalDeductions?.realEstateIncome) {
    throw new RealEstateIncomeInputMissingError();
  }
  const realEstateNotices = ctx.realEstatePl ? realEstateNoticeOutput(ctx) : undefined;
  const realEstateStatementForm: XtxFormInput | undefined = !realEstateNotices
    ? undefined
    : ctx.filingType === 'white'
      ? {
          schema: KOA130_SCHEMA,
          values: {},
          leafValues: { ...mapKoa130Values(ctx), ...realEstateNotices.leafValues },
          repeats: { ...mapKoa130RepeatedValues(ctx), ...realEstateNotices.repeats },
          raw: realEstateNotices.raw,
          repeatsRaw: realEstateNotices.repeatsRaw,
        }
      : {
          schema: KOA220_SCHEMA,
          values: {},
          leafValues: { ...mapKoa220Values(ctx), ...realEstateNotices.leafValues },
          repeats: { ...mapKoa220RepeatedValues(ctx), ...realEstateNotices.repeats },
          raw: realEstateNotices.raw,
          repeatsRaw: realEstateNotices.repeatsRaw,
        };
  return buildXtxBundle(
    [
      {
        schema: KOA020_SCHEMA,
        values: mapKoa020Values(ctx),
        leafValues: mapKoa020LeafValues(ctx),
        repeats: mapKoa020RepeatedValues(ctx),
        raw: mapKoa020RawValues(ctx),
      },
      businessStatementForm,
      ...(realEstateStatementForm ? [realEstateStatementForm] : []),
    ],
    {
      creatorName,
      creationDate: todayISO(),
      filer: toFilerInfo(ctx.filer),
    },
  );
}
