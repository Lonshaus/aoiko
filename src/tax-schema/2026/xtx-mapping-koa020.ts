// aoiko 業務データ → KOA020（確定申告書）の値マップ。
//
// ⚠ 申告者情報（氏名・納税地・税務署）は IT部（定義側）から第一表へ IDREF で反映される
// （buildItPart が出力）。本モジュールは第一表の「事業」部分の直接値 leaf を扱う：
// 営業等収入金額・事業所得（青色控除後）・青色申告特別控除額・所得金額（合計）。
// 各種所得控除・税額計算（ABB00420〜ABB01040）は、利用者が個人情報を入力した場合
// （ctx.personalDeductions）のみ出力する。未入力の場合は従来どおり利用者が e-Tax 上で
// 補完する。白色申告時は青色申告特別控除を出力せず、事業所得は white-return-income.ts で
// 専従者給与・貸倒引当金繰入額を補正した値から、さらに事業専従者控除
// （family-employee-deduction.ts、続柄で決まる定額）を差し引いた値を使う。

import koa020 from './xtx-schema-koa020.generated.json';
import { D, Decimal } from '../../lib/decimal';
import { whiteReturnAdjustedNetIncome } from './white-return-income';
import {
  businessFamilyEmployees,
  familyEmployeeDeduction,
  realEstateFamilyEmployees,
  type FamilyEmployeeDeductionResult,
} from './family-employee-deduction';
import {
  computeIncomeDeductions,
  computeIncomeTax,
  salaryAdjustmentEligibility,
} from './income-deductions';
import {
  adjustedSalaryIncomeAmount,
  nonPensionOtherIncomeAmount,
  otherIncomeAmount,
  otherMiscIncome,
  resolvePublicPensionIncome,
  totalWithholdingTax,
  type PublicPensionIncome,
} from './other-income';
import {
  computeCombinedBusinessRealEstateIncome,
  offsettableRealEstateLoss,
  realEstatePreDeductionIncome,
} from './real-estate-income';
import {
  NO_FIXED_ASSET_TRANSFER,
  aggregateIncomeAmount,
  computeGeneralIncome,
  dividendIncomeAmount,
  hasOccasionalIncome,
  interestIncomeAmount,
  legalTotalIncomeAmount,
  totalIncomeAmountEtc,
  transferAndOccasionalAmount,
  type FixedAssetTransferTotals,
  type GeneralIncomeInput,
  type GeneralIncomeResult,
} from './general-income';
import { homeWorkerNecessaryExpenses } from './home-worker-expense';
import type { AoiroDeductionOptions } from './aoiro-deduction';
import type { XtxSchema } from './xtx-schema';
import {
  filerDomicile,
  maxOccursOf,
  toKingaku,
  type XtxDetailOverflowRow,
} from './xtx-mapping-shared';
import type { XtxContext } from './xtx';
import type { XtxValues, XtxLeafValues, XtxRawValues, XtxRepeatedValues } from './xtx-document';
import type { PLReport } from '../../domain/reports';

const SCHEMA = koa020 as XtxSchema;
// 西暦 → 令和年（令和1年=2019）。NENBUN は gen:yy（非負整数）
function toReiwa(year: number): string {
  const r = year - 2018;
  return r >= 1 ? String(r) : '';
}
// KOA020 第一表（KOA020-1）内で、日本語名が完全一致する最初の直接値 leaf tag を返す。
function firstTableLeafTagByJa(ja: string): string | undefined {
  let inFirstTable = false;
  for (const e of SCHEMA.refTree) {
    if (e.level === 1) {
      inFirstTable = e.tag === 'KOA020-1';
    }
    if (inFirstTable && e.kind === 'leaf' && !e.idref && e.ja === ja) {
      return e.tag;
    }
  }
  return undefined;
}
// 改行・タブを除去（nametype/yagotype の pattern [^\n\r\t]* に適合させる）
function sanitizeLine(s: string): string {
  return s.replace(/[\n\r\t]+/g, ' ').trim();
}

export function mapKoa020Values(ctx: XtxContext): XtxValues {
  const values: XtxValues = {};
  const nenbun = toReiwa(ctx.year);
  if (nenbun) {
    values.NENBUN = nenbun;
  }
  const yago = sanitizeLine(ctx.businessName);
  if (yago) {
    values.NOZEISHA_YAGO = yago;
  }
  return values;
}
// KOA020 第一表（KOA020-1）の「事業」部分の直接値 leaf。
//  - 営業等収入金額(ア)＝売上(収入)合計
//  - 事業の営業等所得金額(①)＝控除前事業所得 − 青色申告特別控除額
//  - 青色申告特別控除額
// 合計所得金額(⑫) は e-Tax が自動計算するため載せない（ja「所得金額」は
// その他＞変動・臨時所得金額の子要素 ABB00870 で別物のため取り違えを避ける）。
// 各種所得控除・税額は本人情報が必要なため載せず、利用者が e-Tax 上で補完する。
function put(out: XtxLeafValues, ja: string, amount: string): void {
  const tag = firstTableLeafTagByJa(ja);
  if (!tag) {
    return;
  }
  putTag(out, tag, amount);
}
// tag を直接指定して書き込む。「合計」「控除額」等、KOA020-1 内に同名 leaf が複数存在し
// firstTableLeafTagByJa の文書順一致では取り違えうる項目に使う。
function putTag(out: XtxLeafValues, tag: string, amount: string): void {
  const v = toKingaku(amount, tag);
  if (v !== '') {
    out[tag] = v;
  }
}

type IncomeCtx = Pick<
  XtxContext,
  | 'year'
  | 'pl'
  | 'filingType'
  | 'aoiroDeductionKind'
  | 'cashBasis'
  | 'realEstatePl'
  | 'personalDeductions'
  | 'fixedAssetTransfer'
>;
// 措法25条の2第2項2号は事業所得を生ずべき事業を営む者に限るため、控除前所得の正負ではなく
// 事業帳への記帳の有無（総収入・総経費・純損益のいずれかが0でない）で判定する。
// toKingaku と同じ方式（カンマ・空白除去）で文字列をDecimal化する。
function parseAmount(s: string): Decimal {
  const t = s.replace(/,/g, '').trim();
  return t === '' ? D(0) : D(t);
}

export function isOperatingBusiness(pl: PLReport): boolean {
  return (
    parseAmount(pl.totalRevenue).greaterThan(0) ||
    parseAmount(pl.totalExpense).greaterThan(0) ||
    !parseAmount(pl.netIncome).isZero()
  );
}
// 前々年分収入は、その所得を生ずべき事業を営む者にのみ渡す（措法25条の2第2項1号・2号）。
// 不動産側は real-estate-income.ts の scopedAoiroOptions が事業的規模でなければ落とす。
export function buildAoiroOptions(
  ctx: IncomeCtx,
  operatingBusiness: boolean,
): AoiroDeductionOptions {
  const pd = ctx.personalDeductions;
  return {
    ...(ctx.cashBasis !== undefined ? { cashBasis: ctx.cashBasis } : {}),
    ...(operatingBusiness && pd?.priorPriorBusinessRevenue !== undefined
      ? { priorPriorBusinessRevenue: pd.priorPriorBusinessRevenue }
      : {}),
    ...(pd?.priorPriorRealEstateRevenue !== undefined
      ? { priorPriorRealEstateRevenue: pd.priorPriorRealEstateRevenue }
      : {}),
  };
}
// 事業側の特例適用前の必要経費（実額）。白色は専従者給与等の不算入項目を除いた実額に
// 事業専従者控除（所法57条3項でみなし必要経費）を加えたものが「必要経費に算入すべき金額」
// （措法27条・措令18条の2第2項）。青色は専従者給与が通常の経費のため pl.totalExpense のまま。
function businessActualExpenseBeforeHomeWorker(ctx: IncomeCtx): Decimal {
  if (ctx.filingType === 'white') {
    const revenue = parseAmount(ctx.pl.totalRevenue);
    const bookExpense = revenue.minus(whiteReturnAdjustedNetIncome(ctx.pl));
    return bookExpense.plus(businessFamilyEmployeeDeductionResult(ctx).total);
  }
  return parseAmount(ctx.pl.totalExpense);
}

export interface HomeWorkerAdjustment {
  applied: boolean;
  businessExpenses: Decimal;
  miscExpenses: Decimal;
}
// 措法27条・措令18条の2の家内労働者等の必要経費の特例。事業所得・雑所得を同時に持つ場合の
// 按分（同条2項2号）を反映するため一箇所で計算し、事業所得・雑所得・第一表雑所得欄・
// KOA210/220/110の各様式で共有する（xtx.ts の personalDeductionsToCtx と同じ「一箇所で計算」方針）。
export function homeWorkerAdjustment(ctx: IncomeCtx): HomeWorkerAdjustment {
  const pd = ctx.personalDeductions;
  const businessActual = businessActualExpenseBeforeHomeWorker(ctx);
  const miscActual = pd?.miscIncome?.otherExpenses ?? D(0);
  if (!pd?.homeWorker) {
    return { applied: false, businessExpenses: businessActual, miscExpenses: miscActual };
  }
  const hasBusiness = isOperatingBusiness(ctx.pl);
  const miscRevenue = pd.miscIncome?.otherIncome;
  const hasMisc = miscRevenue !== undefined && miscRevenue.greaterThan(0);
  const result = homeWorkerNecessaryExpenses({
    year: ctx.year,
    isHomeWorker: true,
    ...(pd.salaryIncome ? { salaryPaidAmount: pd.salaryIncome.paidAmount } : {}),
    ...(hasBusiness
      ? { business: { totalRevenue: parseAmount(ctx.pl.totalRevenue), expenses: businessActual } }
      : {}),
    ...(hasMisc ? { misc: { totalRevenue: miscRevenue, expenses: miscActual } } : {}),
  });
  return {
    applied: result.applied,
    businessExpenses: hasBusiness ? result.businessExpenses : businessActual,
    miscExpenses: hasMisc ? result.miscExpenses : miscActual,
  };
}
// 措法25条の2の控除算定に使う「特例後の控除前事業所得」（青色のみ）。特例が未適用なら
// pl.netIncome のまま（既存どおり）。所法27条2項の事業所得は既に措法27条を反映済みのため、
// 青色申告特別控除の基礎もこの値を使う。
export function businessPreDeductionIncomeForAoiro(ctx: IncomeCtx): Decimal {
  const adj = homeWorkerAdjustment(ctx);
  if (!adj.applied) {
    return D(ctx.pl.netIncome);
  }
  return parseAmount(ctx.pl.totalRevenue).minus(adj.businessExpenses);
}
// 白色申告の事業所得。特例適用時は専従者給与・専従者控除を経費計算から除外する
// （所法57条3項の「必要経費とみなされる」控除は特例適用時は所得計算に入らない）。
function whiteBusinessIncome(ctx: IncomeCtx): Decimal {
  const adj = homeWorkerAdjustment(ctx);
  if (adj.applied) {
    return parseAmount(ctx.pl.totalRevenue).minus(adj.businessExpenses);
  }
  return whiteReturnAdjustedNetIncome(ctx.pl).minus(
    businessFamilyEmployeeDeductionResult(ctx).total,
  );
}
// otherIncomeAmount/otherMiscIncome へ渡す雑所得側の特例後経費（特例未適用なら undefined）。
function homeWorkerMiscExpensesOverride(ctx: IncomeCtx): Decimal | undefined {
  const adj = homeWorkerAdjustment(ctx);
  return adj.applied ? adj.miscExpenses : undefined;
}
// 事業所得側の事業専従者控除の出力用（ABB00790・ABE00010）。特例適用時は所法57条3項の
// みなし必要経費が所得計算に入らないため、金額は0で出力する（氏名・続柄・従事月数は残す）。
export function businessFamilyEmployeeDeductionResultForOutput(
  ctx: IncomeCtx,
): FamilyEmployeeDeductionResult {
  const result = businessFamilyEmployeeDeductionResult(ctx);
  if (!homeWorkerAdjustment(ctx).applied) {
    return result;
  }
  return { total: D(0), entries: result.entries.map((e) => ({ ...e, amount: D(0) })) };
}
// 事業所得側の事業専従者控除（白色申告のみ）。ABB00790・ABE00010 明細ブロックとも
// この結果を共有する（totalIncomeAmount とは別々に算定して整合が崩れるのを防ぐ）。
// IncomeDeductions.svelte の試算プレビュー（事業専従者控除の表示）からも直接呼ぶため export する。
export function businessFamilyEmployeeDeductionResult(
  ctx: IncomeCtx,
): FamilyEmployeeDeductionResult {
  if (ctx.filingType !== 'white') {
    return { total: D(0), entries: [] };
  }
  const preDeductionIncome = whiteReturnAdjustedNetIncome(ctx.pl);
  const employees = businessFamilyEmployees(ctx.personalDeductions?.familyEmployees ?? []);
  return familyEmployeeDeduction(ctx.year, preDeductionIncome, employees);
}
// 不動産所得側の事業専従者控除（白色申告・事業的規模の場合のみ、国税庁タックスアンサー No.1373）。
// ここに来る時点で businessScale は必ず true（ガード済み）。専従者給与は白色では
// businessScale に関わらず加算し戻すが、貸倒引当金繰入額は businessScale が true
// なら（52条1項の要件を満たすため）加算し戻さない。実際の businessScale を渡す（issue#378）。
export function realEstateFamilyEmployeeDeductionResult(
  ctx: IncomeCtx,
): FamilyEmployeeDeductionResult {
  const realEstateInput = ctx.personalDeductions?.realEstateIncome;
  if (ctx.filingType !== 'white' || !ctx.realEstatePl || !realEstateInput?.businessScale) {
    return { total: D(0), entries: [] };
  }
  const preDeductionIncome = realEstatePreDeductionIncome(
    ctx.realEstatePl,
    realEstateInput.businessScale,
    'white',
  );
  const employees = realEstateFamilyEmployees(ctx.personalDeductions?.familyEmployees ?? []);
  return familyEmployeeDeduction(ctx.year, preDeductionIncome, employees);
}
// 事業所得（青色申告特別控除後）。不動産所得（B7 part2）があれば、共有枠での
// 配分後の実際の控除額を使う（単独計算だと不動産所得と共有する分を考慮せず過小控除になる）。
// 所得控除・税額控除の計算（income-deductions.ts）にもそのまま使う（IncomeDeductions.svelte 参照）。
export function totalIncomeAmount(ctx: IncomeCtx): Decimal {
  if (ctx.filingType === 'white') {
    // 専従者給与・貸倒引当金繰入額は白色申告では通常の経費として扱えないため、
    // pl.netIncome をそのまま使うと過小になる（詳細は white-return-income.ts）。
    // 白色申告に青色申告特別控除は無いため、不動産所得の有無はこの値に影響しない。
    return whiteBusinessIncome(ctx);
  }
  const preIncome = businessPreDeductionIncomeForAoiro(ctx);
  const hasBusinessIncome = isOperatingBusiness(ctx.pl);
  const combined = computeCombinedBusinessRealEstateIncome(
    ctx.year,
    ctx.aoiroDeductionKind,
    hasBusinessIncome,
    preIncome,
    ctx.realEstatePl,
    ctx.personalDeductions?.realEstateIncome,
    buildAoiroOptions(ctx, hasBusinessIncome),
  );
  return combined.businessIncome;
}
// 不動産所得のうち、他の所得と損益通算できる金額（土地等取得の負債利子額による制限後）。
// 不動産所得が無ければ 0。白色申告は青色申告特別控除が無いため共有枠配分は発生しないが、
// 専従者給与（不動産）の全額不算入（businessScale に関わらず）・貸倒引当金繰入額（不動産）
// の不算入（businessScale が false の場合のみ）・土地等負債利子額の制限は同様に適用する
// （実際の businessScale を渡す。issue#378）。
function realEstateOffsettableAmount(ctx: IncomeCtx): Decimal {
  const realEstateInput = ctx.personalDeductions?.realEstateIncome;
  if (!ctx.realEstatePl || !realEstateInput) {
    return D(0);
  }
  if (ctx.filingType === 'white') {
    const preDeductionIncome = realEstatePreDeductionIncome(
      ctx.realEstatePl,
      realEstateInput.businessScale,
      'white',
    );
    return offsettableRealEstateLoss(
      preDeductionIncome.minus(realEstateFamilyEmployeeDeductionResult(ctx).total),
      realEstateInput.landLoanInterestAmount ?? D(0),
    );
  }
  const preIncome = businessPreDeductionIncomeForAoiro(ctx);
  const hasBusinessIncome = isOperatingBusiness(ctx.pl);
  const combined = computeCombinedBusinessRealEstateIncome(
    ctx.year,
    ctx.aoiroDeductionKind,
    hasBusinessIncome,
    preIncome,
    ctx.realEstatePl,
    realEstateInput,
    buildAoiroOptions(ctx, hasBusinessIncome),
  );
  return combined.realEstateOffsettable;
}
function fixedAssetTotals(ctx: IncomeCtx): FixedAssetTransferTotals {
  const transfer = ctx.fixedAssetTransfer ?? NO_FIXED_ASSET_TRANSFER;
  return transfer.ok ? transfer.totals : NO_FIXED_ASSET_TRANSFER.totals;
}
// 手引きが『損益の通算の計算書』を求める事業・不動産の赤字の判定。損益通算前の所得で見る。
function hasBusinessLoss(ctx: IncomeCtx): boolean {
  return totalIncomeAmount(ctx).isNegative();
}

function hasRealEstateLoss(ctx: IncomeCtx): boolean {
  const input = ctx.personalDeductions?.realEstateIncome;
  return (
    ctx.realEstatePl !== undefined &&
    input !== undefined &&
    realEstatePreDeductionIncome(ctx.realEstatePl, input.businessScale, ctx.filingType).isNegative()
  );
}

function generalIncomeFor(ctx: IncomeCtx, ordinary: Decimal): GeneralIncomeResult {
  return computeGeneralIncome({
    ordinary,
    businessLoss: hasBusinessLoss(ctx),
    realEstateLoss: hasRealEstateLoss(ctx),
    input: ctx.personalDeductions ?? {},
    fixedAssetTransfer: fixedAssetTotals(ctx),
  });
}

function newOrdinaryIncomeAmount(ctx: IncomeCtx): Decimal {
  const input = ctx.personalDeductions ?? {};
  return interestIncomeAmount(input).plus(dividendIncomeAmount(input));
}
// 公的年金等に係る雑所得以外の経常所得（所基通35-8）。公的年金等控除額の区分を決める。
// 所得金額調整控除②は公的年金等の雑所得に依存するため、ここでは適用しない。
function nonPensionOrdinaryIncomeAmount(ctx: IncomeCtx): Decimal {
  const business = totalIncomeAmount(ctx);
  const realEstate = realEstateOffsettableAmount(ctx);
  const other = ctx.personalDeductions
    ? nonPensionOtherIncomeAmount(
        ctx.year,
        ctx.personalDeductions,
        homeWorkerMiscExpensesOverride(ctx),
        salaryAdjustmentEligibility(ctx.year, ctx.personalDeductions),
      )
    : D(0);
  return business.plus(realEstate).plus(other).plus(newOrdinaryIncomeAmount(ctx));
}
// 公的年金等に係る雑所得以外の合計所得金額（所基通35-8）。
export function nonPensionTotalIncomeAmount(ctx: IncomeCtx): Decimal {
  return legalTotalIncomeAmount(generalIncomeFor(ctx, nonPensionOrdinaryIncomeAmount(ctx)));
}

export function publicPensionIncomeOf(ctx: IncomeCtx): PublicPensionIncome {
  return ctx.personalDeductions
    ? resolvePublicPensionIncome(ctx.year, ctx.personalDeductions, nonPensionTotalIncomeAmount(ctx))
    : { amount: D(0), amountForAdjustment: D(0) };
}
// 損益通算前の経常所得（事業＋不動産所得（損益通算可能分）＋給与＋雑＋利子＋配当）。
export function ordinaryIncomeAmount(ctx: IncomeCtx): Decimal {
  const business = totalIncomeAmount(ctx);
  const realEstate = realEstateOffsettableAmount(ctx);
  const other = ctx.personalDeductions
    ? otherIncomeAmount(
        ctx.year,
        ctx.personalDeductions,
        homeWorkerMiscExpensesOverride(ctx),
        salaryAdjustmentEligibility(ctx.year, ctx.personalDeductions),
        publicPensionIncomeOf(ctx),
      )
    : D(0);
  return business.plus(realEstate).plus(other).plus(newOrdinaryIncomeAmount(ctx));
}
// 総合課税の譲渡・一時所得を含めた損益通算の結果。合計所得金額・総所得金額等・総所得金額は
// これに legalTotalIncomeAmount などを適用して得る。
export function generalIncomeOf(ctx: IncomeCtx): GeneralIncomeResult {
  return generalIncomeFor(ctx, ordinaryIncomeAmount(ctx));
}

export function mapKoa020LeafValues(ctx: XtxContext): XtxLeafValues {
  const out: XtxLeafValues = {};
  const isWhite = ctx.filingType === 'white';
  // ABA00090 の「納税地（上段）」は納税地を指すため、住所地以外が納税地のときだけ下段に住所を書く
  if ((ctx.filer.taxPlaceKind ?? 'domicile') !== 'domicile') {
    const domicile = filerDomicile(ctx.filer);
    if (domicile) {
      out.ABA00095 = domicile;
    }
  }
  put(out, '営業等　金額', ctx.pl.totalRevenue);
  const businessIncome = totalIncomeAmount(ctx);
  put(out, '営業等', businessIncome.toString());
  const realEstateInput = ctx.personalDeductions?.realEstateIncome;
  // 白色申告は青色申告特別控除が無いため ABB00800/ABI00170 は出さないが、不動産所得の
  // 収入・損益通算可能額と所得控除・税額（putIncomeDeductions）は青色と同様に出力する。
  if (isWhite) {
    if (ctx.realEstatePl && realEstateInput) {
      putTag(out, 'ABB00050', ctx.realEstatePl.totalRevenue);
      putTag(out, 'ABB00340', realEstateOffsettableAmount(ctx).toString());
    }
    putIncomeDeductions(out, ctx);
    return out;
  }
  const preIncome = businessPreDeductionIncomeForAoiro(ctx);
  // 実際に事業所得側へ配分された青色申告特別控除額（不動産所得が無ければ従来どおり）。
  const businessDeduction = preIncome.minus(businessIncome);
  if (ctx.realEstatePl && realEstateInput) {
    const hasBusinessIncome = isOperatingBusiness(ctx.pl);
    const combined = computeCombinedBusinessRealEstateIncome(
      ctx.year,
      ctx.aoiroDeductionKind,
      hasBusinessIncome,
      preIncome,
      ctx.realEstatePl,
      realEstateInput,
      buildAoiroOptions(ctx, hasBusinessIncome),
    );
    const realEstatePreIncome = realEstatePreDeductionIncome(
      ctx.realEstatePl,
      realEstateInput.businessScale,
    );
    const realEstateDeduction = realEstatePreIncome.minus(combined.realEstateIncomeAfterDeduction);
    // 第一表の青色申告特別控除額は2枚の決算書の控除額の合計を転記する（手引き p.49）
    putTag(out, 'ABB00800', businessDeduction.plus(realEstateDeduction).toString());
    // 収入金額等・不動産＝不動産所得の総収入金額
    putTag(out, 'ABB00050', ctx.realEstatePl.totalRevenue);
    // 所得金額等・不動産＝損益通算可能な不動産所得（赤字は土地等負債利子制限後）
    putTag(out, 'ABB00340', combined.realEstateOffsettable.toString());
    // 事業税は青色申告特別控除を認めないため、都道府県が加算に使う不動産充当分を第二表へ載せる（手引き p.56）
    putTag(out, 'ABI00170', realEstateDeduction.toString());
  } else {
    put(out, '青色申告特別控除額', businessDeduction.toString());
  }
  putIncomeDeductions(out, ctx);
  return out;
}
// 所得控除・税額控除・累進課税（KOA020 第一表「所得から差し引かれる金額」ABB00420〜
// 「税金の計算」ABB00570）と、給与所得・雑所得（B7、収入金額等 ABB00080/00110〜・
// 所得金額等 ABB00370/01060/01120）・源泉徴収税額/申告納税額（ABB00710/00720）。
// ctx.personalDeductions が未設定（利用者が入力していない）場合は何も出力しない
// （既存どおり e-Tax 上で利用者が補完する）。
// ⚠ 配偶者(特別)控除・扶養控除・寡婦ひとり親控除・特定親族特別控除・住借金等特別控除・
// 外国税額控除等の「区分」コード（ABB00495/515/517/535/544/645/647/676）、および
// 給与・業務・その他雑所得の「区分」コード（ABB00075/365/103/107）は本人の続柄・
// 住宅ローンの契約種別・所得の生じた事情等の追加情報が必要なため出力しない。
// 金額のみ載せるので、これらを使う場合は e-Tax 上で区分コードを利用者が補完すること。
// ⚠ 公的年金等（ABB00100/01060）は、収入金額から計算する方式では両方を出力し、確定額を
// 直接入力する方式では収入金額が無いため所得金額等側（ABB01060）にのみ載せる。
function putIncomeDeductions(out: XtxLeafValues, ctx: XtxContext): void {
  if (!ctx.personalDeductions) {
    return;
  }
  const pd = ctx.personalDeductions;
  const general = generalIncomeOf(ctx);
  const pension = publicPensionIncomeOf(ctx);
  const deductions = computeIncomeDeductions(ctx.year, {
    ...pd,
    legalTotalIncome: legalTotalIncomeAmount(general),
    totalIncomeEtc: totalIncomeAmountEtc(general),
  });
  putTag(
    out,
    'ABB00790',
    businessFamilyEmployeeDeductionResultForOutput(ctx)
      .total.plus(realEstateFamilyEmployeeDeductionResult(ctx).total)
      .toString(),
  );
  putTag(out, 'ABB00430', deductions.casualtyLossDeduction.toString());
  putTag(out, 'ABB00440', deductions.medicalExpenseDeduction.toString());
  putTag(out, 'ABB00450', deductions.socialInsuranceDeduction.toString());
  putTag(out, 'ABB00460', deductions.smallBusinessMutualAidDeduction.toString());
  putTag(out, 'ABB00470', deductions.lifeInsuranceDeduction.toString());
  putTag(out, 'ABB00480', deductions.earthquakeInsuranceDeduction.toString());
  putTag(out, 'ABB00490', deductions.donationDeduction.toString());
  putTag(out, 'ABB00500', deductions.singleParentOrWidowDeduction.toString());
  putTag(
    out,
    'ABB00510',
    deductions.workingStudentDeduction.plus(deductions.disabilityDeduction).toString(),
  );
  putTag(out, 'ABB00520', deductions.spouseDeduction.toString());
  putTag(out, 'ABB00540', deductions.dependentDeduction.toString());
  putTag(out, 'ABB00548', deductions.specificRelativeSpecialDeduction.toString());
  putTag(out, 'ABB00550', deductions.basicDeduction.toString());
  putTag(out, 'ABB00560', deductions.total.toString());
  // 課税される所得金額は千円未満切捨て（第一表(30)欄。progressiveIncomeTax の内部切捨てと同一基準）
  const taxableIncome = maxZero(aggregateIncomeAmount(general).minus(deductions.total))
    .dividedBy(1_000)
    .toDecimalPlaces(0, Decimal.ROUND_DOWN)
    .times(1_000);
  const tax = computeIncomeTax(ctx.year, taxableIncome, pd, totalWithholdingTax(pd));
  putTag(out, 'ABB00580', taxableIncome.toString());
  putTag(out, 'ABB00590', tax.incomeTax.toString());
  putTag(out, 'ABB00600', (pd.dividendDeductionAmount ?? D(0)).toString());
  putTag(out, 'ABB00650', (pd.mortgageDeductionAmount ?? D(0)).toString());
  putTag(out, 'ABB00660', (pd.politicalDonationCreditAmount ?? D(0)).toString());
  putTag(out, 'ABB00663', (pd.housingRenovationCreditAmount ?? D(0)).toString());
  putTag(out, 'ABB01040', (pd.foreignTaxCreditAmount ?? D(0)).toString());
  putTag(out, 'ABB00640', (pd.otherTaxCreditAmount ?? D(0)).toString());
  putTag(out, 'ABB00680', (pd.disasterExemptionAmount ?? D(0)).toString());
  putTag(out, 'ABB00670', tax.diffTax.toString());
  putTag(out, 'ABB01010', tax.baseIncomeTax.toString());
  putTag(out, 'ABB01020', tax.reconstructionSurtax.toString());
  putTag(out, 'ABB01030', tax.taxTotal.toString());
  // 給与所得（収入金額等 ABB00080＝税引前・所得金額等 ABB00370＝給与所得控除後・所得金額調整控除後）
  if (pd.salaryIncome) {
    putTag(out, 'ABB00080', pd.salaryIncome.paidAmount.toString());
    putTag(
      out,
      'ABB00370',
      adjustedSalaryIncomeAmount(
        ctx.year,
        pd,
        salaryAdjustmentEligibility(ctx.year, pd),
        pension,
      ).toString(),
    );
  }
  // 雑所得。公的年金等は関数冒頭の注記のとおり。
  // その他雑所得は収入金額等側（ABB00110＝収入）・所得金額等側（ABB01120＝収入−必要経費）両方に載せる。
  if (pd.miscIncome) {
    const pensionRevenue = pd.miscIncome.publicPensionRevenue;
    if (pensionRevenue !== undefined) {
      if (pensionRevenue.greaterThan(0)) {
        putTag(out, 'ABB00100', pensionRevenue.toString());
        putTag(out, 'ABB01060', pension.amount.toString());
      }
    } else if (pd.miscIncome.publicPensionAmount) {
      putTag(out, 'ABB01060', pension.amount.toString());
    }
    if (pd.miscIncome.otherIncome) {
      putTag(out, 'ABB00110', pd.miscIncome.otherIncome.toString());
      const miscExpenses =
        homeWorkerMiscExpensesOverride(ctx) ?? pd.miscIncome.otherExpenses ?? D(0);
      putTag(out, 'ABB01120', otherMiscIncome(pd.miscIncome.otherIncome, miscExpenses).toString());
    }
  }
  putGeneralIncome(out, pd, general);
  // 源泉徴収税額（給与・事業所得側の直接入力分・利子・配当・一時所得）・申告納税額（マイナス＝還付相当）。
  putTag(out, 'ABB00710', totalWithholdingTax(pd).toString());
  // 第一表60欄。手引きは「源泉徴収税額」欄のうち雑所得・一時所得・臨時所得・株式等の譲渡所得・退職所得の分の合計とする。
  // 源泉徴収税額を受け付けているのは、このうち一時所得だけ。
  const occasionalWithholding = pd.occasionalIncome?.withholdingTax ?? D(0);
  if (occasionalWithholding.greaterThan(0)) {
    putTag(out, 'ABB00810', occasionalWithholding.toString());
  }
  putTag(out, 'ABB00720', tax.filingTaxDue.toString());
  // 公的年金等以外の合計所得金額・配偶者の合計所得金額（既存収集データからの参考値）
  putTag(out, 'ABB00775', nonPensionTotalIncomeAmount(ctx).toString());
  if (pd.spouse) {
    putTag(out, 'ABB00780', pd.spouse.totalIncome.toString());
  }
}
// 利子・配当・総合譲渡・一時所得の第一表の欄。譲渡・一時は手引きの計算欄 A・B・G・I をそのまま転記する
// （損益通算が要る組み合わせは koa020InputBlocker が出力を止める）。ABB00410 の合計は e-Tax が計算する。
function putGeneralIncome(
  out: XtxLeafValues,
  pd: NonNullable<XtxContext['personalDeductions']>,
  general: GeneralIncomeResult,
): void {
  putNonZero(out, 'ABB00350', interestIncomeAmount(pd));
  if (pd.dividendIncome?.revenue.greaterThan(0)) {
    putTag(out, 'ABB00070', pd.dividendIncome.revenue.toString());
    putTag(out, 'ABB00360', dividendIncomeAmount(pd).toString());
  }
  putNonZero(out, 'ABB00130', general.short);
  putNonZero(out, 'ABB00180', general.long);
  putNonZero(out, 'ABB00230', general.occasional);
  putNonZero(out, 'ABB00400', transferAndOccasionalAmount(general));
}

function putNonZero(out: XtxLeafValues, tag: string, amount: Decimal): void {
  if (!amount.isZero()) {
    putTag(out, tag, amount.toString());
  }
}

function maxZero(v: Decimal): Decimal {
  return v.greaterThan(0) ? v : D(0);
}
// ABE00010 事業専従者の明細。個人番号（ABE00025）・生年月日
// （ABE00030）は aoiko が収集していないため出力しない。続柄は 'spouse'/'other' の
// 2区分しか持たないため「配偶者」「親族」の簡略表記にする。
const FAMILY_EMPLOYEE_ZOKUGARA_LABEL: Record<'spouse' | 'other', string> = {
  spouse: '配偶者',
  other: '親族',
};
// 事業側・不動産側の順に並べた明細の候補。mapKoa020RepeatedValues（先頭から上限まで）と
// koa020DetailOverflow（上限を超えた分）が同じ並びを共有する。
function familyEmployeeCandidates(ctx: XtxContext) {
  return [
    ...businessFamilyEmployeeDeductionResultForOutput(ctx).entries,
    ...realEstateFamilyEmployeeDeductionResult(ctx).entries,
  ];
}
// 第二表「総合課税の譲渡所得、一時所得に関する事項」の行。短期譲渡・長期譲渡・一時所得の順に、
// 該当する入力か当年の固定資産の売却がある種類だけ並べる。
interface TransferRow {
  kind: '譲渡（短期）' | '譲渡（長期）' | '一時';
  revenue: Decimal;
  expense: Decimal;
  difference: Decimal;
}

function transferIncomeRows(ctx: IncomeCtx): TransferRow[] {
  const pd: GeneralIncomeInput = ctx.personalDeductions ?? {};
  const fa = fixedAssetTotals(ctx);
  const items = pd.generalTransferIncome ?? [];
  const rows: TransferRow[] = [];
  for (const term of ['short', 'long'] as const) {
    const own = items.filter(
      (i) =>
        i.term === term &&
        (!i.revenue.isZero() || !i.acquisitionCost.isZero() || !i.expenses.isZero()),
    );
    const count = term === 'short' ? fa.shortCount : fa.longCount;
    if (count + own.length === 0) {
      continue;
    }
    const revenue = own.reduce(
      (acc, i) => acc.plus(i.revenue),
      term === 'short' ? fa.shortRevenue : fa.longRevenue,
    );
    const expense = own.reduce(
      (acc, i) => acc.plus(i.acquisitionCost).plus(i.expenses),
      term === 'short' ? fa.shortExpense : fa.longExpense,
    );
    rows.push({
      kind: term === 'short' ? '譲渡（短期）' : '譲渡（長期）',
      revenue,
      expense,
      difference: revenue.minus(expense),
    });
  }
  if (pd.occasionalIncome && hasOccasionalIncome(pd)) {
    const { revenue, expenses } = pd.occasionalIncome;
    rows.push({
      kind: '一時',
      revenue,
      expense: expenses,
      difference: maxZero(revenue.minus(expenses)),
    });
  }
  return rows;
}
// 第二表「所得の内訳」の一時所得の行。種目・支払者の欄は XSD の文字数上限と文字種に合わせる。
function occasionalBreakdownRow(ctx: IncomeCtx): XtxLeafValues | undefined {
  const occasional = ctx.personalDeductions?.occasionalIncome;
  if (!occasional || !hasOccasionalIncome(ctx.personalDeductions ?? {})) {
    return undefined;
  }
  const row: XtxLeafValues = { ABD00020: '一時' };
  const texts: [string, string][] = [
    ['ABD00025', sanitizeLine(occasional.category).slice(0, 10)],
    ['ABD00030', sanitizeLine(occasional.payerAddress).slice(0, 100)],
    ['ABD00040', sanitizeLine(occasional.payerName)],
  ];
  for (const [tag, text] of texts) {
    if (text) {
      row[tag] = text;
    }
  }
  putTag(row, 'ABD00050', occasional.revenue.toString());
  if (occasional.withholdingTax.greaterThan(0)) {
    putTag(row, 'ABD00060', occasional.withholdingTax.toString());
  }
  return row;
}
// ABA00070「納税地区分」は居所（5）・事業所等（6）のときだけ書く。住所地は書かない。
export function mapKoa020RawValues(ctx: XtxContext): XtxRawValues {
  switch (ctx.filer.taxPlaceKind) {
    case 'abode':
      return { ABA00070: '<kubun_CD>5</kubun_CD>' };
    case 'businessPlace':
      return { ABA00070: '<kubun_CD>6</kubun_CD>' };
    default:
      return {};
  }
}

export function mapKoa020RepeatedValues(ctx: XtxContext): XtxRepeatedValues {
  const out: XtxRepeatedValues = {};
  const entries = familyEmployeeCandidates(ctx).slice(0, maxOccursOf(SCHEMA, 'ABE00010'));
  if (entries.length > 0) {
    out.ABE00010 = entries.map((entry) => {
      const row: XtxLeafValues = {};
      const name = sanitizeLine(entry.name);
      if (name) {
        row.ABE00020 = name;
      }
      row.ABE00040 = FAMILY_EMPLOYEE_ZOKUGARA_LABEL[entry.relation];
      row.ABE00060 = sanitizeLine(`従事月数${entry.monthsWorked}か月`).slice(0, 40);
      putTag(row, 'ABE00070', entry.amount.toString());
      return row;
    });
  }
  const transferRows = transferIncomeRows(ctx).slice(0, maxOccursOf(SCHEMA, 'ABX00000'));
  if (transferRows.length > 0) {
    out.ABX00000 = transferRows.map((r) => {
      const row: XtxLeafValues = { ABX00250: r.kind };
      putTag(row, 'ABX00260', r.revenue.toString());
      putTag(row, 'ABX00290', r.expense.toString());
      putTag(row, 'ABX00310', r.difference.toString());
      return row;
    });
  }
  const breakdown = occasionalBreakdownRow(ctx);
  if (breakdown) {
    out.ABD00010 = [breakdown];
  }
  return out;
}
// 明細欄（事業専従者・総合譲渡一時）の上限を超えて .xtx へ出せなかった行。
// 出力側と同じ候補の並びの、上限より後ろを返す。
export function koa020DetailOverflow(ctx: XtxContext): XtxDetailOverflowRow[] {
  return [
    ...familyEmployeeCandidates(ctx)
      .slice(maxOccursOf(SCHEMA, 'ABE00010'))
      .map((entry) => ({
        section: 'familyEmployee' as const,
        label: sanitizeLine(entry.name),
        amount: entry.amount.toString(),
      })),
    ...transferIncomeRows(ctx)
      .slice(maxOccursOf(SCHEMA, 'ABX00000'))
      .map((row) => ({
        section: 'transferIncome' as const,
        label: row.kind,
        amount: row.revenue.toString(),
      })),
  ];
}

export type Koa020InputBlocker =
  | { reason: 'asset-transfer-failed'; names: string[] }
  | { reason: 'nonessential-unconfirmed' }
  | { reason: 'transfer-koc020' }
  | { reason: 'netting-statement' }
  | { reason: 'payer-name-missing' };
// 現時点で .xtx を出力できない所得の組み合わせ。最初に当てはまる理由だけを返す。
export function koa020InputBlocker(ctx: IncomeCtx): Koa020InputBlocker | undefined {
  if (ctx.fixedAssetTransfer && !ctx.fixedAssetTransfer.ok) {
    return { reason: 'asset-transfer-failed', names: ctx.fixedAssetTransfer.names };
  }
  const general = generalIncomeOf(ctx);
  if (general.unconfirmed) {
    return { reason: 'nonessential-unconfirmed' };
  }
  if (general.hasTransfer) {
    return { reason: 'transfer-koc020' };
  }
  if (general.nettingStatementRequired) {
    return { reason: 'netting-statement' };
  }
  const occasional = ctx.personalDeductions?.occasionalIncome;
  if (general.hasOccasional && occasional && sanitizeLine(occasional.payerName) === '') {
    return { reason: 'payer-name-missing' };
  }
  return undefined;
}
