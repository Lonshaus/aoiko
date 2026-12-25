// 所得控除・税額控除・累進課税の計算（令和8年分/2026年度）。
//
// aoiko は本来「事業の損益のみ」を扱うが、利用者の申し出により、確定申告書の
// 「所得から差し引かれる金額」「税金の計算」（KOA020 第一表 ABB00420〜ABB01040）まで
// 計算対象に含める。雑損控除・住宅ローン控除・外国税額控除・その他の税額控除・
// 政党等寄附金等特別控除・住宅耐震改修特別控除等・災害減免額は、罹災状況・借入金
// 年末残高の年次推移・外国納税証明等、本人の個別事情に強く依存し制度も複雑なため、
// 利用者が国税庁の計算結果（確定額）をそのまま入力する方式とする
// （e-Tax・税理士による計算を前提、aoiko は転記のみ）。
// セルフメディケーション税制は医療費控除との選択制のため対象外（通常の医療費控除のみ）。

import { D, Decimal } from '../../lib/decimal';
import type { RelativeDisability } from '../../db/types';
import type { SalaryAdjustmentEligibility } from './other-income';

interface SpouseInput {
  totalIncome: Decimal;
  age: number;
  /** 未設定は障害なし */
  disability?: RelativeDisability;
}

interface DependentInput {
  id: string;
  /** 年末時点の満年齢 */
  age: number;
  totalIncome: Decimal;
  /** 老人扶養親族のうち、納税者又は配偶者と同居している直系尊属か */
  livesWithLinealAscendant?: boolean;
  /** 未設定は障害なし */
  disability?: RelativeDisability;
  /** ほかの納税者がこの人の控除を受ける */
  claimedByOther?: boolean;
}

interface LifeInsurancePayments {
  newGeneral?: Decimal;
  oldGeneral?: Decimal;
  newMedical?: Decimal;
  newPension?: Decimal;
  oldPension?: Decimal;
}

export interface IncomeDeductionInput {
  /** 合計所得金額（申告者本人）。基礎控除・配偶者控除・寡婦・ひとり親・勤労学生の判定に使う */
  legalTotalIncome: Decimal;
  /** 総所得金額等。医療費控除・寄附金控除の基準 */
  totalIncomeEtc: Decimal;
  socialInsurancePaid: Decimal;
  smallBusinessMutualAidPaid: Decimal;
  lifeInsurance: LifeInsurancePayments;
  earthquakeInsurancePaid: Decimal;
  /** 経過措置（平成18年以前契約の長期損害保険） */
  oldLongTermInsurancePaid: Decimal;
  medicalExpensePaid: Decimal;
  medicalInsuranceReimbursement: Decimal;
  donationAmount: Decimal;
  /** 雑損控除の確定額（利用者が別途算定した値をそのまま入力） */
  casualtyLossDeduction: Decimal;
  isDisabled: boolean;
  isSpecialDisabled: boolean;
  isSingleParent: boolean;
  isWidow: boolean;
  isWorkingStudent: boolean;
  spouse?: SpouseInput;
  dependents: DependentInput[];
}

interface IncomeDeductionResult {
  basicDeduction: Decimal;
  socialInsuranceDeduction: Decimal;
  smallBusinessMutualAidDeduction: Decimal;
  lifeInsuranceDeduction: Decimal;
  earthquakeInsuranceDeduction: Decimal;
  medicalExpenseDeduction: Decimal;
  donationDeduction: Decimal;
  casualtyLossDeduction: Decimal;
  disabilityDeduction: Decimal;
  singleParentOrWidowDeduction: Decimal;
  workingStudentDeduction: Decimal;
  spouseDeduction: Decimal;
  dependentDeduction: Decimal;
  specificRelativeSpecialDeduction: Decimal;
  total: Decimal;
}

export interface TaxCreditInput {
  dividendDeductionAmount?: Decimal;
  mortgageDeductionAmount?: Decimal;
  politicalDonationCreditAmount?: Decimal;
  housingRenovationCreditAmount?: Decimal;
  foreignTaxCreditAmount?: Decimal;
  otherTaxCreditAmount?: Decimal;
  disasterExemptionAmount?: Decimal;
}

function sum(...values: Decimal[]): Decimal {
  return values.reduce((acc, v) => acc.plus(v), D(0));
}
// 令和7年分限定の基礎控除の暫定加算（改正前の措法41条の16の2）。令和8年分以後は
// 加算額・区切りとも再編され別表となる（令和八年法律第十二号）。
const BASIC_DEDUCTION_TIERS_2025: Array<[number, number]> = [
  [1_320_000, 950_000],
  [3_360_000, 880_000],
  [4_890_000, 680_000],
  [6_550_000, 630_000],
  [23_500_000, 580_000],
];
// 令和8年分・令和9年分の基礎控除（所得税法86条62万円＋措法41条の16の2の加算42万円/5万円）。
const BASIC_DEDUCTION_TIERS_2026_2027: Array<[number, number]> = [
  [4_890_000, 1_040_000],
  [6_550_000, 670_000],
  [23_500_000, 620_000],
];
// 令和10年分以後の基礎控除。措法41条の16の2の加算は終了するが、132万円以下は所得税法86条の
// 加算（99万円）が残る。この額は2年ごとに全国消費者物価指数で見直されるため恒久値ではない。
const BASIC_DEDUCTION_TIERS_2028_ONWARD: Array<[number, number]> = [
  [1_320_000, 990_000],
  [23_500_000, 620_000],
];
// 2,350万円超の逓減・消失表（所得税法86条）は上記いずれの年分とも無関係で変更なし。
const BASIC_DEDUCTION_HIGH_INCOME_TIERS: Array<[number, number]> = [
  [24_000_000, 480_000],
  [24_500_000, 320_000],
  [25_000_000, 160_000],
];

export function basicDeduction(year: number, totalIncome: Decimal): Decimal {
  const tiers =
    year <= 2025
      ? BASIC_DEDUCTION_TIERS_2025
      : year <= 2027
        ? BASIC_DEDUCTION_TIERS_2026_2027
        : BASIC_DEDUCTION_TIERS_2028_ONWARD;
  for (const [ceiling, amount] of tiers) {
    if (totalIncome.lessThanOrEqualTo(ceiling)) {
      return D(amount);
    }
  }
  for (const [ceiling, amount] of BASIC_DEDUCTION_HIGH_INCOME_TIERS) {
    if (totalIncome.lessThanOrEqualTo(ceiling)) {
      return D(amount);
    }
  }
  return D(0);
}
// 生命保険料控除の1区分（新制度）の計算式（措法76条の2、上限4万円）。
function newLifeInsuranceRow(paid: Decimal): Decimal {
  if (paid.lessThanOrEqualTo(20_000)) {
    return paid;
  }
  if (paid.lessThanOrEqualTo(40_000)) {
    return paid.dividedBy(2).plus(10_000);
  }
  if (paid.lessThanOrEqualTo(80_000)) {
    return paid.dividedBy(4).plus(20_000);
  }
  return D(40_000);
}
// 生命保険料控除の1区分（旧制度）の計算式（上限5万円）。
function oldLifeInsuranceRow(paid: Decimal): Decimal {
  if (paid.lessThanOrEqualTo(25_000)) {
    return paid;
  }
  if (paid.lessThanOrEqualTo(50_000)) {
    return paid.dividedBy(2).plus(12_500);
  }
  if (paid.lessThanOrEqualTo(100_000)) {
    return paid.dividedBy(4).plus(25_000);
  }
  return D(50_000);
}
// 23歳未満の扶養親族がいる場合の新制度・一般の計算式（措法41条の15の5第1項、上限6万円）。
function raisedLifeInsuranceRow(paid: Decimal): Decimal {
  if (paid.lessThanOrEqualTo(30_000)) {
    return paid;
  }
  if (paid.lessThanOrEqualTo(60_000)) {
    return paid.dividedBy(2).plus(15_000);
  }
  if (paid.lessThanOrEqualTo(120_000)) {
    return paid.dividedBy(4).plus(30_000);
  }
  return D(60_000);
}
// 新旧両方の支払いがある区分は、新のみ・旧のみ・新旧合算（上限4万円、特例の一般は6万円）の
// うち最も有利な額を採る。
function lifeInsuranceCategoryAmount(
  newPaid: Decimal | undefined,
  oldPaid: Decimal | undefined,
  raised = false,
): Decimal {
  const newRow = raised ? raisedLifeInsuranceRow : newLifeInsuranceRow;
  const combinedCap = D(raised ? 60_000 : 40_000);
  const n = newPaid && newPaid.greaterThan(0) ? newRow(newPaid) : D(0);
  const o = oldPaid && oldPaid.greaterThan(0) ? oldLifeInsuranceRow(oldPaid) : D(0);
  if (n.greaterThan(0) && o.greaterThan(0)) {
    const combined = Decimal.min(n.plus(o), combinedCap);
    return Decimal.max(combined, o.greaterThan(50_000) ? D(50_000) : o);
  }
  return n.greaterThan(0) ? n : o;
}

export function lifeInsuranceDeduction(payments: LifeInsurancePayments, raised: boolean): Decimal {
  const general = lifeInsuranceCategoryAmount(payments.newGeneral, payments.oldGeneral, raised);
  const medical =
    payments.newMedical && payments.newMedical.greaterThan(0)
      ? newLifeInsuranceRow(payments.newMedical)
      : D(0);
  const pension = lifeInsuranceCategoryAmount(payments.newPension, payments.oldPension);
  const total = sum(general, medical, pension);
  return total.greaterThan(120_000) ? D(120_000) : total;
}
// 地震保険料控除（上限5万円）＋経過措置（旧長期損害保険、上限1.5万円）を合算し、合計5万円を上限とする。
export function earthquakeInsuranceDeduction(
  earthquakePaid: Decimal,
  oldLongTermPaid: Decimal,
): Decimal {
  const earthquake = earthquakePaid.greaterThan(50_000) ? D(50_000) : earthquakePaid;
  let oldLongTerm = D(0);
  if (oldLongTermPaid.greaterThan(0)) {
    if (oldLongTermPaid.lessThanOrEqualTo(10_000)) {
      oldLongTerm = oldLongTermPaid;
    } else if (oldLongTermPaid.lessThanOrEqualTo(20_000)) {
      oldLongTerm = oldLongTermPaid.dividedBy(2).plus(5_000);
    } else {
      oldLongTerm = D(15_000);
    }
  }
  const total = earthquake.plus(oldLongTerm);
  return total.greaterThan(50_000) ? D(50_000) : total;
}
// 医療費控除＝(支払医療費−保険金等補填額)−min(10万円, 総所得金額×5%)、下限0・上限200万円。
export function medicalExpenseDeduction(
  paid: Decimal,
  reimbursement: Decimal,
  totalIncome: Decimal,
): Decimal {
  const net = paid.minus(reimbursement);
  if (net.lessThanOrEqualTo(0)) {
    return D(0);
  }
  const floor = Decimal.min(D(100_000), totalIncome.times(0.05));
  const deduction = net.minus(floor);
  if (deduction.lessThanOrEqualTo(0)) {
    return D(0);
  }
  return deduction.greaterThan(2_000_000) ? D(2_000_000) : deduction;
}
// 寄附金控除＝min(寄附金合計, 総所得金額×40%)−2,000円、下限0。
export function donationDeduction(donationAmount: Decimal, totalIncome: Decimal): Decimal {
  if (donationAmount.lessThanOrEqualTo(0)) {
    return D(0);
  }
  const eligible = Decimal.min(donationAmount, totalIncome.times(0.4));
  const deduction = eligible.minus(2_000);
  return deduction.greaterThan(0) ? deduction : D(0);
}
// 障害者控除（27万円）・特別障害者控除（40万円）の本人分。同一生計配偶者・扶養親族の分は
// relativeDisabilityDeduction()。
export function disabilityDeduction(
  input: Pick<IncomeDeductionInput, 'isDisabled' | 'isSpecialDisabled'>,
): Decimal {
  if (input.isSpecialDisabled) {
    return D(400_000);
  }
  if (input.isDisabled) {
    return D(270_000);
  }
  return D(0);
}

const RELATIVE_DISABILITY_AMOUNTS: Record<RelativeDisability, number> = {
  none: 0,
  disabled: 270_000,
  special: 400_000,
  specialCohabiting: 750_000,
};
// 同一生計配偶者：合計所得金額が扶養親族等の所得要件以下の配偶者。納税者本人の所得が
// 1,000万円を超えて配偶者控除が受けられなくても、障害者控除と所得金額調整控除の対象にはなる。
// 事業専従者の除外は personalDeductionsToCtx() で済んでいる前提。
function livelihoodSpouse(year: number, spouse: SpouseInput | undefined): SpouseInput | undefined {
  if (spouse && spouse.totalIncome.lessThanOrEqualTo(dependentIncomeCeiling(year))) {
    return spouse;
  }
  return undefined;
}
// 扶養親族：合計所得金額が扶養親族等の所得要件以下の親族。年齢は問わない（16歳未満も含む）。
// 19〜22歳で所得要件を超える親族は特定親族特別控除の対象であり、扶養親族ではない。
function dependentRelatives(year: number, dependents: DependentInput[]): DependentInput[] {
  return dependents.filter((d) => d.totalIncome.lessThanOrEqualTo(dependentIncomeCeiling(year)));
}
// 同一生計配偶者・扶養親族の障害者控除（27万円／特別障害者40万円／同居特別障害者75万円）。
export function relativeDisabilityDeduction(
  year: number,
  spouse: SpouseInput | undefined,
  dependents: DependentInput[],
): Decimal {
  const levels = [
    livelihoodSpouse(year, spouse)?.disability,
    ...dependentRelatives(year, dependents)
      .filter((d) => !d.claimedByOther)
      .map((d) => d.disability),
  ];
  return sum(...levels.map((level) => D(RELATIVE_DISABILITY_AMOUNTS[level ?? 'none'])));
}
// 所得金額調整控除と生命保険料控除の特例は、ほかの納税者が控除を受ける親族も数える（所法85条6項の対象外）。
function hasDependentUnder23(year: number, dependents: DependentInput[]): boolean {
  return dependentRelatives(year, dependents).some((d) => d.age < 23);
}
// 生命保険料控除の特例（措法41条の15の5第1項）は令和8年分・令和9年分に限る。
export function isRaisedLifeInsuranceEligible(year: number, dependents: DependentInput[]): boolean {
  return (year === 2026 || year === 2027) && hasDependentUnder23(year, dependents);
}
// 所得金額調整控除①（措法41条の3の11第1項）の要件。
export function salaryAdjustmentEligibility(
  year: number,
  input: Pick<IncomeDeductionInput, 'isSpecialDisabled' | 'spouse' | 'dependents'>,
): SalaryAdjustmentEligibility {
  const relatives = dependentRelatives(year, input.dependents);
  const isSpecial = (level: RelativeDisability | undefined) =>
    level === 'special' || level === 'specialCohabiting';
  return {
    selfSpecialDisabled: input.isSpecialDisabled,
    hasDependentUnder23: hasDependentUnder23(year, input.dependents),
    hasSpecialDisabledRelative:
      isSpecial(livelihoodSpouse(year, input.spouse)?.disability) ||
      relatives.some((d) => isSpecial(d.disability)),
  };
}
// 寡婦控除（27万円）・ひとり親控除（35万円、令和8年分。令和9年分以後38万円）はいずれか一方のみ適用。
// ひとり親控除は令和9年分以後 35万円→38万円（令和8年度税制改正の大綱(3)、国税庁 Q&A Q3-2。
// 令和8年分には適用されない）。寡婦控除27万円は据え置き。
// 寡婦控除・ひとり親控除の合計所得金額500万円以下の要件（所得税法2条1項30号・31号）は自動で判定する。婚姻の状況や子・扶養親族の有無などは入力側に委ねる。
export function singleParentOrWidowIncomeLimit(): Decimal {
  return D(5_000_000);
}

function singleParentAmount(year: number): number {
  return year <= 2026 ? 350_000 : 380_000;
}

export function singleParentOrWidowDeduction(
  year: number,
  isSingleParent: boolean,
  isWidow: boolean,
  totalIncome: Decimal,
): Decimal {
  if (totalIncome.greaterThan(singleParentOrWidowIncomeLimit())) {
    return D(0);
  }
  if (isSingleParent) {
    return D(singleParentAmount(year));
  }
  if (isWidow) {
    return D(270_000);
  }
  return D(0);
}
// 所得税法2条1項32号・令和8年法律第12号附則2条により合計所得金額の上限は令和8年分から89万円（令和7年分は85万円）。
// 給与所得等以外の所得が10万円以下という要件は、雑所得が本人の勤労によるものか判別できないため入力側に委ねる。
export function workingStudentIncomeLimit(year: number): Decimal {
  return D(year <= 2025 ? 850_000 : 890_000);
}

export function workingStudentDeduction(
  year: number,
  isWorkingStudent: boolean,
  totalIncome: Decimal,
): Decimal {
  return isWorkingStudent && totalIncome.lessThanOrEqualTo(workingStudentIncomeLimit(year))
    ? D(270_000)
    : D(0);
}

function isElderly(age: number): boolean {
  return age >= 70;
}
// 配偶者の合計所得金額の上限（このラインを超えると配偶者控除・配偶者特別控除とも対象外）。
const SPOUSE_INCOME_CEILING = 1_330_000;
// 扶養親族等の所得要件（配偶者控除・配偶者特別控除の下限・扶養控除・特定親族特別控除の下限）。
// 令和8年分より58万円→62万円（所得税法86条の改正、令和八年法律第十二号）。
function dependentIncomeCeiling(year: number): number {
  return year <= 2025 ? 580_000 : 620_000;
}
// 配偶者特別控除：[配偶者所得の上限, 納税者900万以下, 900万超950万以下, 950万超1000万以下]
const SPOUSE_SPECIAL_TABLE: Array<[number, number, number, number]> = [
  [950_000, 380_000, 260_000, 130_000],
  [1_000_000, 360_000, 240_000, 120_000],
  [1_050_000, 310_000, 210_000, 110_000],
  [1_100_000, 260_000, 180_000, 90_000],
  [1_150_000, 210_000, 140_000, 70_000],
  [1_200_000, 160_000, 110_000, 60_000],
  [1_250_000, 110_000, 80_000, 40_000],
  [1_300_000, 60_000, 40_000, 20_000],
  [1_330_000, 30_000, 20_000, 10_000],
];

export function spouseDeduction(
  year: number,
  taxpayerIncome: Decimal,
  spouse: SpouseInput | undefined,
): Decimal {
  if (!spouse) {
    return D(0);
  }
  if (
    taxpayerIncome.greaterThan(10_000_000) ||
    spouse.totalIncome.greaterThan(SPOUSE_INCOME_CEILING)
  ) {
    return D(0);
  }
  const taxpayerTierIndex = taxpayerIncome.lessThanOrEqualTo(9_000_000)
    ? 1
    : taxpayerIncome.lessThanOrEqualTo(9_500_000)
      ? 2
      : 3;
  if (spouse.totalIncome.lessThanOrEqualTo(dependentIncomeCeiling(year))) {
    const elderly = isElderly(spouse.age);
    const amounts: Record<number, [number, number]> = {
      1: [380_000, 480_000],
      2: [260_000, 320_000],
      3: [130_000, 160_000],
    };
    const [general, elderlyAmount] = amounts[taxpayerTierIndex]!;
    return D(elderly ? elderlyAmount : general);
  }
  for (const row of SPOUSE_SPECIAL_TABLE) {
    if (spouse.totalIncome.lessThanOrEqualTo(row[0])) {
      return D(row[taxpayerTierIndex]);
    }
  }
  return D(0);
}
// 特定親族特別控除（19歳以上23歳未満、扶養親族等の所得要件超123万円以下）の控除額表。
// 各行の額は改正の影響を受けない（動いたのは入口の所得要件のみ）。
const SPECIFIC_RELATIVE_SPECIAL_TABLE: Array<[number, number]> = [
  [850_000, 630_000],
  [900_000, 610_000],
  [950_000, 510_000],
  [1_000_000, 410_000],
  [1_050_000, 310_000],
  [1_100_000, 210_000],
  [1_150_000, 110_000],
  [1_200_000, 60_000],
  [1_230_000, 30_000],
];

function specificRelativeSpecialDeductionAmount(year: number, totalIncome: Decimal): Decimal {
  if (
    totalIncome.lessThanOrEqualTo(dependentIncomeCeiling(year)) ||
    totalIncome.greaterThan(1_230_000)
  ) {
    return D(0);
  }
  for (const [ceiling, amount] of SPECIFIC_RELATIVE_SPECIAL_TABLE) {
    if (totalIncome.lessThanOrEqualTo(ceiling)) {
      return D(amount);
    }
  }
  return D(0);
}
// 扶養控除の対象となるのは扶養親族等の所得要件以下の親族のみ。19〜22歳で所得要件超123万円以下の
// 親族は扶養控除の対象外となる代わりに特定親族特別控除（別枠）の対象となる。
export function dependentDeductions(
  year: number,
  dependents: DependentInput[],
): {
  dependentDeduction: Decimal;
  specificRelativeSpecialDeduction: Decimal;
} {
  let dependentDeduction = D(0);
  let specificRelativeSpecialDeduction = D(0);
  const ceiling = dependentIncomeCeiling(year);
  for (const dep of dependents) {
    if (dep.claimedByOther) {
      continue;
    }
    if (dep.age >= 19 && dep.age <= 22 && dep.totalIncome.greaterThan(ceiling)) {
      specificRelativeSpecialDeduction = specificRelativeSpecialDeduction.plus(
        specificRelativeSpecialDeductionAmount(year, dep.totalIncome),
      );
      continue;
    }
    if (dep.totalIncome.greaterThan(ceiling) || dep.age < 16) {
      continue;
    }
    if (dep.age >= 19 && dep.age <= 22) {
      dependentDeduction = dependentDeduction.plus(630_000);
    } else if (isElderly(dep.age)) {
      dependentDeduction = dependentDeduction.plus(
        dep.livesWithLinealAscendant ? 580_000 : 480_000,
      );
    } else {
      dependentDeduction = dependentDeduction.plus(380_000);
    }
  }
  return { dependentDeduction, specificRelativeSpecialDeduction };
}

export function computeIncomeDeductions(
  year: number,
  input: IncomeDeductionInput,
): IncomeDeductionResult {
  const { dependentDeduction, specificRelativeSpecialDeduction } = dependentDeductions(
    year,
    input.dependents,
  );
  const result: IncomeDeductionResult = {
    basicDeduction: basicDeduction(year, input.legalTotalIncome),
    socialInsuranceDeduction: input.socialInsurancePaid,
    smallBusinessMutualAidDeduction: input.smallBusinessMutualAidPaid,
    lifeInsuranceDeduction: lifeInsuranceDeduction(
      input.lifeInsurance,
      isRaisedLifeInsuranceEligible(year, input.dependents),
    ),
    earthquakeInsuranceDeduction: earthquakeInsuranceDeduction(
      input.earthquakeInsurancePaid,
      input.oldLongTermInsurancePaid,
    ),
    medicalExpenseDeduction: medicalExpenseDeduction(
      input.medicalExpensePaid,
      input.medicalInsuranceReimbursement,
      input.totalIncomeEtc,
    ),
    donationDeduction: donationDeduction(input.donationAmount, input.totalIncomeEtc),
    casualtyLossDeduction: input.casualtyLossDeduction,
    disabilityDeduction: disabilityDeduction(input).plus(
      relativeDisabilityDeduction(year, input.spouse, input.dependents),
    ),
    singleParentOrWidowDeduction: singleParentOrWidowDeduction(
      year,
      input.isSingleParent,
      input.isWidow,
      input.legalTotalIncome,
    ),
    workingStudentDeduction: workingStudentDeduction(
      year,
      input.isWorkingStudent,
      input.legalTotalIncome,
    ),
    spouseDeduction: spouseDeduction(year, input.legalTotalIncome, input.spouse),
    dependentDeduction,
    specificRelativeSpecialDeduction,
    total: D(0),
  };
  result.total = sum(
    result.basicDeduction,
    result.socialInsuranceDeduction,
    result.smallBusinessMutualAidDeduction,
    result.lifeInsuranceDeduction,
    result.earthquakeInsuranceDeduction,
    result.medicalExpenseDeduction,
    result.donationDeduction,
    result.casualtyLossDeduction,
    result.disabilityDeduction,
    result.singleParentOrWidowDeduction,
    result.workingStudentDeduction,
    result.spouseDeduction,
    result.dependentDeduction,
    result.specificRelativeSpecialDeduction,
  );
  return result;
}

export function totalTaxCredits(input: TaxCreditInput): Decimal {
  return sum(
    input.dividendDeductionAmount ?? D(0),
    input.mortgageDeductionAmount ?? D(0),
    input.politicalDonationCreditAmount ?? D(0),
    input.housingRenovationCreditAmount ?? D(0),
    input.foreignTaxCreditAmount ?? D(0),
    input.otherTaxCreditAmount ?? D(0),
  );
}
// 課税される所得金額に対する所得税額（速算表、所得税法89条）。taxableIncome は
// 1,000円未満切捨て済みであることを前提とする。
const TAX_BRACKETS: Array<[number, number, number]> = [
  [1_949_000, 0.05, 0],
  [3_299_000, 0.1, 97_500],
  [6_949_000, 0.2, 427_500],
  [8_999_000, 0.23, 636_000],
  [17_999_000, 0.33, 1_536_000],
  [39_999_000, 0.4, 2_796_000],
  [Infinity, 0.45, 4_796_000],
];

export function progressiveIncomeTax(taxableIncome: Decimal): Decimal {
  if (taxableIncome.lessThanOrEqualTo(0)) {
    return D(0);
  }
  const truncated = taxableIncome
    .dividedBy(1_000)
    .toDecimalPlaces(0, Decimal.ROUND_DOWN)
    .times(1_000);
  for (const [ceiling, rate, deduction] of TAX_BRACKETS) {
    if (truncated.lessThanOrEqualTo(ceiling)) {
      const tax = truncated.times(rate).minus(deduction);
      return (tax.greaterThan(0) ? tax : D(0)).toDecimalPlaces(0, Decimal.ROUND_DOWN);
    }
  }
  return D(0);
}
// 復興特別所得税＝基準所得税額×率（1円未満切捨て）。令和9年分から1.1%（復興財確法附則88条）。
// 乗算後の端数処理は条文に定めがなく、令和9年分の申告書公表後に確認する。
export function reconstructionSurtax(year: number, baseIncomeTax: Decimal): Decimal {
  const rate = year >= 2027 ? 0.011 : 0.021;
  return baseIncomeTax.times(rate).toDecimalPlaces(0, Decimal.ROUND_DOWN);
}
// 防衛特別所得税＝基準所得税額×1%（防衛財確法5条の9）。令和9年分から課される。
// 端数処理は reconstructionSurtax と同じ扱いで、申告書公表後に確認する。
export function defenseSurtax(year: number, baseIncomeTax: Decimal): Decimal {
  if (year < 2027) {
    return D(0);
  }
  return baseIncomeTax.times(0.01).toDecimalPlaces(0, Decimal.ROUND_DOWN);
}
// 申告納税額（第一表 ABB00720）は納付になる場合のみ100円未満を切り捨てる
// （KOA020 項目仕様の計算説明「黒字の情況は百円未満切捨て」、通則法119条1項）。還付は切り捨てない。
export function filingTaxDue(amount: Decimal): Decimal {
  if (amount.lessThanOrEqualTo(0)) {
    return amount;
  }
  return amount.dividedBy(100).toDecimalPlaces(0, Decimal.ROUND_DOWN).times(100);
}

export interface IncomeTaxComputation {
  /** 課税される所得金額に対する所得税額（ABB00590） */
  incomeTax: Decimal;
  /** 差引所得税額（ABB00670）。外国税額控除と災害減免額を除く税額控除の後 */
  diffTax: Decimal;
  /** 再差引所得税額＝基準所得税額（ABB01010）。災害減免額の後 */
  baseIncomeTax: Decimal;
  reconstructionSurtax: Decimal;
  defenseSurtax: Decimal;
  /** 所得税及び復興特別所得税の額（ABB01030）。令和9年分以降は防衛特別所得税を含む */
  taxTotal: Decimal;
  /** 申告納税額（ABB00720）。マイナスは還付 */
  filingTaxDue: Decimal;
}
// 外国税額控除は復興特別所得税の算定後に控除する（第一表の欄順：再差引所得税額→
// 復興特別所得税→合計→外国税額控除等→源泉徴収税額）。KOA020 の出力と所得控除画面の
// 試算はどちらもこの関数を使い、値の食い違いを防ぐ。
// 令和9年分以降は三税の合計から控除する。外国税額控除を防衛特別所得税へ按分するか
// （防衛財確法5条の11）は、申告書の欄が公表されてから確認する。
export function computeIncomeTax(
  year: number,
  taxableIncome: Decimal,
  credits: TaxCreditInput,
  withholdingTax: Decimal,
): IncomeTaxComputation {
  const incomeTax = progressiveIncomeTax(taxableIncome);
  const foreignTaxCredit = credits.foreignTaxCreditAmount ?? D(0);
  const stage1Credits = totalTaxCredits(credits).minus(foreignTaxCredit);
  const diffTax = maxZero(incomeTax.minus(stage1Credits));
  const baseIncomeTax = maxZero(diffTax.minus(credits.disasterExemptionAmount ?? D(0)));
  const surtax = reconstructionSurtax(year, baseIncomeTax);
  const defense = defenseSurtax(year, baseIncomeTax);
  const taxTotal = baseIncomeTax.plus(surtax).plus(defense);
  return {
    incomeTax,
    diffTax,
    baseIncomeTax,
    reconstructionSurtax: surtax,
    defenseSurtax: defense,
    taxTotal,
    filingTaxDue: filingTaxDue(taxTotal.minus(foreignTaxCredit).minus(withholdingTax)),
  };
}

function maxZero(v: Decimal): Decimal {
  return v.greaterThan(0) ? v : D(0);
}
