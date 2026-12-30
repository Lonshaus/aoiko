import type { PendingForm } from '../domain/simple-entry';
import type { ParserDefinition } from '../parsers/_declarative/types';

export type EntrySource =
  | 'manual'
  | 'csv'
  | 'extension'
  | 'ocr'
  | 'carryover'
  | 'paste'
  | 'opening'
  // 貸倒引当金の繰戻し（洗替、所得税法52条3項）。重複生成の判定に使う。
  | 'badDebtReversal';
type EntryStatus = 'confirmed' | 'reversed';
export type LineSide = 'debit' | 'credit';
export type AccountCategory = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
// 'exempt'＝非課税（住宅家賃・利子収入等、課税売上割合の分母のみに算入）
// 'nontaxable'＝課税対象外（給料賃金等、課税売上割合に算入しない）
// 'exportExempt'＝免税（輸出売上等、課税売上割合の分子・分母両方に算入）
// 'importTax10'/'importTax8'＝輸入消費税（税率別。金額はそのまま税額として扱う）
// 'reverseCharge'＝特定課税仕入れ（国外事業者からの電気通信利用役務の提供等）
// 'badDebt'＝貸倒れ（税込の貸倒金額から、その行の taxRate で税額を逆算し控除。仕入税額とは別枠）
// 'badDebtRecovery'＝貸倒回収（過去に貸倒控除した売掛金等の回収。税額を売上税額に加算し直す）
export type TaxCategory =
  | 'taxable10'
  | 'taxable8'
  | 'exempt'
  | 'nontaxable'
  | 'exportExempt'
  | 'importTax10'
  | 'importTax8'
  | 'reverseCharge'
  | 'badDebt'
  | 'badDebtRecovery';
// 個別対応方式の用途区分。未指定は 'taxableOnly' 扱い（課税売上のみ対応、既存データの既定挙動を維持）。
export type InputUsageCategory = 'taxableOnly' | 'common' | 'nonTaxableOnly';
// 'small-asset-special' は少額減価償却資産の特例（措法28の2、青色申告限定）。取得年度に全額損金算入し、以降の償却なし。
// 'lump-sum' は一括償却資産（施行令139条、青色/白色問わず）。取得価額を3年均等償却、除却後も償却継続。
// 'old-straight-line' / 'old-declining-balance' は平成19年3月31日以前取得分の旧定額法・旧定率法（所令134条1項1号）。
// 'lease-period-straight-line' はリース期間定額法（所令120条の2第1項6号、所有権移転外リース取引）。
export type DepreciationMethod =
  | 'straight-line'
  | 'declining-balance'
  | 'small-asset-special'
  | 'lump-sum'
  | 'old-straight-line'
  | 'old-declining-balance'
  | 'lease-period-straight-line';
// 所令6条の号（1 建物〜7 器具備品、8 無形固定資産、9 生物）。
export type AssetCategory = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
type ReportType = 'monthly-sales' | 'pl' | 'bs' | 'consumption-tax';
// 'superseded'：申告ロックを解除した（修正申告等）スナップショット。
// ロック判定（filed のみ）からは外れるが、修正申告差分の基準として残す。
type ReportStatus = 'draft' | 'filed' | 'superseded';
export type VendorEntityType = 'corporation' | 'individual' | 'public' | 'foreign' | 'unknown';
// 所得区分。未指定（undefined）は 'business' 扱い（既存データ互換）。
// freee/MF と同じく科目の単位で持つ（同じ費用性質でも所得区分ごとに科目を複製する）。
export type IncomeType = 'business' | 'realEstate';
// 消費税の納税義務区分。免税事業者は仕入税額控除の計算対象外。
export type TaxRegistration = 'taxable' | 'tax-free';
// 消費税の課税方式。
// - general：本則課税（売上税額 − 仕入税額）
// - simplified：簡易課税（売上税額 × (1 − みなし仕入率)）
// - two-wari：2 割特例（2023/10〜2026/9、売上税額 × 20%）
// - three-wari：3 割特例（令和 9・10 限定、売上税額 × 30%）
export type TaxFilingMethod = 'general' | 'simplified' | 'two-wari' | 'three-wari';

export interface JournalEntry {
  id: string;
  date: string;
  year: number;
  description: string;
  status: EntryStatus;
  originalEntryId?: string;
  reversedByEntryId?: string;
  source: EntrySource;
  sourceImportId?: string;
  createdAt: number;
  confirmedAt: number;
  // 部門タグ。複数事業体・複数拠点等の軽量な分類用の自由記述タグ。
  // 集計・絞込のみに使う表示用ラベルで、税額計算・.xtx 出力には一切関与しない。
  department?: string;
  // 請求書の入金の仕訳だけが持つ。訂正したときに、この額を売掛金の消込から戻す
  settlement?: { arApEntryId: string; amount: string };
}

export interface JournalLine {
  id: string;
  entryId: string;
  side: LineSide;
  accountCode: string;
  subAccountId?: string;
  vendorId?: string;
  amount: string;
  amountIndexed: string;
  taxRate: number;
  taxIncluded: boolean;
  invoiceCompliant: boolean;
  homeOfficeRatio?: string;
  memo?: string;
  // 科目の taxCategory 既定値を、この仕訳だけ上書きしたい場合に指定（輸出免税・輸入消費税・特定課税仕入れ等）
  taxCategory?: TaxCategory;
  // 個別対応方式の用途区分の上書き。未指定なら 'taxableOnly'
  inputUsageCategory?: InputUsageCategory;
  // 簡易在庫管理。仕入・売上科目の行でのみ意味を持つ（itemId とペアで指定）。
  itemId?: string;
  quantity?: string;
  // 課税資産の譲渡等の対価。amount と同じく taxRate・taxIncluded に従って解釈する。
  // 科目区分を問わずこの行を課税売上として集計する（固定資産の譲渡等）。
  // 未指定の行は従来どおり科目区分で判定する。
  taxableTransferConsideration?: string;
}

export interface Account {
  code: string;
  year: number;
  name: string;
  category: AccountCategory;
  taxCategory?: TaxCategory;
  parentCode?: string;
  displayOrder: number;
  isActive?: boolean;
  incomeType?: IncomeType;
}
// industries は業種の id。質問の欄は未回答なら持たない。
export interface AccountProfile {
  industries: string[];
  stock?: boolean;
  staff?: boolean;
  bills?: boolean;
  loans?: boolean;
}
// 利用者が登録する記帳のひな形。仕訳とは別で、選んでも保存するまで帳簿は変わらない。
export interface FrequentItem {
  id: string;
  name: string;
  accountCode: string;
  paymentAccountCode?: string;
  taxRate?: number;
  amount?: string;
  createdAt: number;
  updatedAt: number;
}
// 記帳していない保留中の項目。undecided は後で決める分、assetRegistration は記帳済みで台帳に未登録の資産。
// 復元した値は長さや中身を確かめていないので、仕訳へはそのまま写さない
export interface PendingItem {
  id: string;
  type: 'undecided' | 'assetRegistration';
  kind: 'expense' | 'income';
  description: string;
  date: string;
  amount: string;
  accountCode?: string;
  // undecided の行だけが持つ、簡易入力の残りの欄。読むときに値を確かめる
  form?: PendingForm;
  // assetRegistration の行が指す購入の仕訳
  entryId?: string;
  incomeType?: IncomeType;
  createdAt: number;
  updatedAt: number;
}

export interface SubAccount {
  id: string;
  accountCode: string;
  name: string;
  metadata?: Record<string, string>;
}

export interface Vendor {
  id: string;
  name: string;
  entityType?: VendorEntityType;
  invoiceNumber?: string;
  invoiceVerifiedAt?: number;
  invoiceValid?: boolean;
  defaultAccountCode?: string;
  defaultTaxRate?: number;
  aliases?: string[];
  // 請求書の送付先住所。既存の取引先（仕入先）には不要なので任意項目。
  address?: string;
}
// 簡易在庫管理の商品マスタ。数量・単価は保持しない（JournalLine の itemId/quantity から
// 都度導出する。仕訳が唯一の真実の情報源という原則に従い、別途可変状態を持たない）。
export interface InventoryItem {
  id: string;
  name: string;
}
// 証憑原本。仕訳と同一 transaction で書き込む（孤児画像・空参照を防ぐため）。
// entryId は 1:N（同じ仕訳に複数枚の添付可）。確定仕訳と同様、更新・削除の口は用意しない
// （改ざん不可。付け間違いは訂正仕訳＋別記録で対応、電子帳簿保存法の真実性確保要件）。
export interface Attachment {
  id: string;
  entryId: string;
  blob: Blob;
  mimeType: string;
  fileName: string;
  createdAt: number;
  // コンテンツアドレス方式バックアップ（#397）用。省略可なのは、旧形式のバックアップから復元した行に
  // 付いていないため。読む側は欠けていたらその場で計算する。
  sha256?: string;
}
// 予算管理。月次総額（収入予算・支出予算）のみ、科目別には分解しない。
// 個人事業主の規模では科目別に入力させる設定コストが見合わないため。
export interface Budget {
  year: number;
  month: number; // 1-12
  revenueBudget: string;
  expenseBudget: string;
}
// 資金繰り予測用の独立した売掛金/買掛金の補助簿。JournalLine に期日を持たせず
// 別テーブルにした理由：仕訳は確定後に変更できないが、入金/支払は分割・延滞等で状態が変化し続けるため
// （詳細は project memory 参照）。
export type ArApType = 'receivable' | 'payable';

export interface ArApEntry {
  id: string;
  type: ArApType;
  description: string;
  dueDate: string; // YYYY-MM-DD
  originalAmount: string;
  paidAmount: string; // 累計収受・支払済み額（originalAmount 到達で決済完了）
  createdAt: number;
}

export type ParserRuleMatchType = 'vendor-name' | 'description-includes' | 'regex';

export interface ParserRule {
  id: string;
  matchType: ParserRuleMatchType;
  pattern: string;
  vendorId?: string;
  accountCode?: string;
  priority: number;
  hitCount: number;
  lastHitAt?: number;
}
// 'scrap'＝除却（廃棄、対価なし）。帳簿価額全額を必要経費（固定資産除却損）に計上。
// 'sale'＝売却（対価あり）。個人事業主の事業用資産売却は譲渡所得（総合課税）に該当し
// 事業所得に含められないため、売却対価と帳簿価額の差額は事業主貸/事業主借で精算し
// 損益計算書には影響させない（freee 方式、詳細は asset-disposal.ts 冒頭コメント参照）。
export type DisposalType = 'scrap' | 'sale';
// KOA220（青色申告決算書・不動産所得用）第2頁「貸家等の状況」相当。
// 月額家賃の期中改定（上段/下段）は追跡せず、年額を確定額で直接入力する
// （雑損控除等と同じ「複雑な個別事情は確定額直接入力」の方針、real-estate-income.ts 冒頭コメント参照）。
export interface RealEstatePropertyDetail {
  /** 貸家貸地等の別 */
  propertyType: string;
  /** 用途（住宅用か住宅用以外か） */
  isResidential?: boolean;
  address: string;
  tenantName?: string;
  tenantAddress?: string;
  rentalPeriodStart?: string;
  rentalPeriodEnd?: string;
  /** 貸付面積（㎡） */
  areaSqm?: string;
  /** 賃貸料の年額 */
  annualRent: string;
  /** 礼金・権利金・更新料の合計 */
  keyMoneyEtc?: string;
  /** 名義書換料その他 */
  otherIncome?: string;
  /** 保証金・敷金（期末残高） */
  depositBalance?: string;
}

export interface FixedAsset {
  id: string;
  name: string;
  acquisitionDate: string;
  acquisitionCost: string;
  usefulLifeYears: number;
  depreciationMethod: DepreciationMethod;
  accountCode: string;
  disposedDate?: string;
  disposalType?: DisposalType;
  /** 売却対価（disposalType === 'sale' のときのみ使用） */
  salePrice?: string;
  /** 譲渡費用（仲介手数料等）。譲渡所得の参考試算にのみ使用、仕訳には影響しない */
  saleExpenses?: string;
  /** 未指定は 'business'（既存データ互換） */
  incomeType?: IncomeType;
  /**
   * 開業設定が登録した資産の印。やり直し（removeOpeningEntries）で取り除ける対象を
   * 判別するためだけに使う。手で登録した資産は未指定。
   */
  source?: 'opening';
  /** incomeType === 'realEstate' のときのみ使用 */
  realEstateDetail?: RealEstatePropertyDetail;
  /** 非業務用から転用した資産の業務供用日時点の未償却残高（所令135条）。未指定は acquisitionCost を償却の基礎とする */
  conversionBasis?: string;
  /** 業務の用に供した日。未指定は acquisitionDate（転用資産は取得日と供用日が異なる） */
  serviceStartDate?: string;
  /** 所令6条の号。未指定は所令134条1項2号イ（取得価額−1円） */
  assetCategory?: AssetCategory;
  /** 坑道（所令134条1項1号ロ・2号ロ）。未指定は false */
  isMineShaft?: boolean;
  /** 所有権移転外リース取引の契約締結日。残価保証額と揃ったときだけ所令134条1項2号ハを適用 */
  leaseContractDate?: string;
  /** 所有権移転外リース取引の残価保証額 */
  residualGuaranteeAmount?: string;
  /** 一括償却資産の同一グループ識別子（所令139条の一括償却対象額）。未指定は資産単位で 3 等分 */
  lumpSumPoolId?: string;
  /** 使用可能期間が 1 年未満（所令138条1項）。未指定は false */
  usableLifeUnderOneYear?: boolean;
  /** 取得時点の常時使用する従業員数（措令18条の5第1項）。未指定は人数要件を満たすものとして扱う */
  employeeCountAtAcquisition?: number;
  /** 貸付け（主要な業務として行われるものを除く）の用に供した資産。未指定は false */
  isLeasedOut?: boolean;
  /** 開業設定が登録した年度。未指定は acquisitionDate の年 */
  openingYear?: number;
  /** 業務の性質上基本的に重要な資産（所令81条2号・3号の除外要件）。未指定は false */
  essentialToBusiness?: boolean;
  /** リース期間定額法（所令120条の2第1項6号）のリース期間月数 */
  leaseTermMonths?: number;
  /** 定率法を選定（所令123条2項）またはみなし選定（同3項）している資産区分か。未指定は定額法 */
  decliningBalanceElected?: boolean;
  /** 台帳への登録を提案した購入の仕訳。提案から登録した資産だけが持つ */
  purchaseEntryId?: string;
}

export interface ImportBatch {
  id: string;
  parserName: string;
  fileName: string;
  fileHash: string;
  importedAt: number;
  rowCount: number;
}
// 利用者が作った CSV 形式、または編集した組み込み形式。id は 'builtin:<組み込みの名前>' か
// 'custom-<uuid>'。builtinName は 'builtin:' の行にだけ必ず付ける。
export interface CsvFormatRecord {
  id: string;
  builtinName?: string;
  definition: ParserDefinition;
  createdAt: number;
  updatedAt: number;
}

interface MonthlySalesData {
  months: Array<{ month: number; sales: string }>;
}

export interface PLData {
  rows: Array<{ accountCode: string; amount: string }>;
  totalRevenue: string;
  totalExpense: string;
  netIncome: string;
}

export interface BSData {
  assets: Array<{ accountCode: string; amount: string }>;
  liabilities: Array<{ accountCode: string; amount: string }>;
  equity: Array<{ accountCode: string; amount: string }>;
}
// 確定申告した消費税額のスナップショット。翌年の中間申告義務判定・予定納付額算出の
// 基準として使う（前年度確定消費税額、国税のみ）。taxFilingMethod はグローバル設定
// のため、ロック時点で実際に使った方式をここに固定して残す。
export interface ConsumptionTaxSnapshotData {
  method: TaxFilingMethod;
  /** 差引税額（国税分、確定申告書相当額） */
  netTaxNational: string;
}

export type ReportSnapshotData =
  | { type: 'monthly-sales'; data: MonthlySalesData }
  | { type: 'pl'; data: PLData }
  | { type: 'bs'; data: BSData }
  | { type: 'consumption-tax'; data: ConsumptionTaxSnapshotData };

export interface ReportSnapshot {
  id: string;
  year: number;
  type: ReportType;
  status: ReportStatus;
  filedAt?: number;
  payload: ReportSnapshotData;
  generatedAt: number;
  generatedFromEntriesUpTo: string;
  /** 現金・預金・金銭債権の借方を仕入から除く判定で申告した印。true のときだけ意味を持つ */
  excludesNonPurchaseAssets?: boolean;
}
// 同一生計配偶者・扶養親族の障害の区分。同居特別障害者は特別障害者のうち納税者等と同居している者
export type RelativeDisability = 'none' | 'disabled' | 'special' | 'specialCohabiting';

interface PersonalDeductionSpouse {
  totalIncome: string;
  age: number;
  /** 未設定は障害なし */
  disability?: RelativeDisability;
}

export interface PersonalDeductionDependent {
  id: string;
  name: string;
  /** 年末時点の満年齢 */
  age: number;
  totalIncome: string;
  /** 老人扶養親族のうち、納税者又は配偶者と同居している直系尊属か */
  livesWithLinealAscendant?: boolean;
  /** 未設定は障害なし */
  disability?: RelativeDisability;
  /** ほかの納税者がこの人の控除を受ける */
  claimedByOther?: boolean;
}

export type FamilyEmployeeRelation = 'spouse' | 'other';
// 白色申告の事業専従者控除（所法57条3項）の対象者。青色事業専従者給与（実額）とは
// 別制度のため、給与額は持たない（続柄で決まる定額を family-employee-deduction.ts で算定）。
export interface PersonalDeductionFamilyEmployee {
  id: string;
  name: string;
  /** 続柄。配偶者は86万円・その他の親族は50万円が定額の上限 */
  relation: FamilyEmployeeRelation;
  /** 年末時点の満年齢 */
  age: number;
  /** その年に専ら従事した月数 */
  monthsWorked: number;
  /** 従事している事業。未指定は事業所得 */
  incomeType?: 'business' | 'realEstate';
}

interface PersonalDeductionLifeInsurance {
  newGeneral?: string;
  oldGeneral?: string;
  newMedical?: string;
  newPension?: string;
  oldPension?: string;
}
// 給与所得（源泉徴収票の記載内容を転記）。給与所得控除は other-income.ts が計算する。
interface PersonalDeductionSalaryIncome {
  paidAmount: string;
  withholdingTax: string;
  /** 令和8年分のみ意味を持つ。最後の給与等の支払日が2026-12-01より前か（附則13条2項） */
  lastPaymentBeforeDecember?: boolean;
}
// 雑所得。公的年金等は雑所得の確定額を直接入力するか、収入金額から aoiko が計算するかを選ぶ
// （publicPensionInputMode、未設定は直接入力。other-income.ts 冒頭コメント参照）。
// その他雑所得（副業収入等）は収入−必要経費を aoiko が計算する。
interface PersonalDeductionMiscIncome {
  publicPensionAmount?: string;
  publicPensionInputMode?: 'income' | 'revenue';
  publicPensionRevenue?: string;
  /** 12月31日時点で65歳以上か（措法41条の15の3） */
  publicPensionAge65OrOver?: boolean;
  otherIncome?: string;
  otherExpenses?: string;
}
// KOA220/KOA130 の「支払先の住所・氏名」明細行に共通する形。
interface RealEstatePayeeDetail {
  payeeAddress?: string;
  payeeName?: string;
  amount: string;
  /** 左のうち必要経費算入額 */
  deductibleAmount?: string;
}

export interface RealEstateRentPaidDetail extends RealEstatePayeeDetail {
  /** 賃借物件 */
  property?: string;
  keyMoney?: string;
  renewalFee?: string;
}

export interface RealEstateLoanInterestPaidDetail extends RealEstatePayeeDetail {
  /** 期末現在の借入金等の金額 */
  yearEndBalance?: string;
}

export interface RealEstateProfessionalFeeDetail extends RealEstatePayeeDetail {
  withholdingTax?: string;
}
// 不動産所得の入力（年度ごと）。損益自体は incomeType: 'realEstate' の仕訳から導出するため
// ここには保存しない。事業的規模は「5棟10室」等の形式的な目安で機械判定できないため
// 利用者の自己申告とする（real-estate-income.ts 冒頭コメント参照）。
export interface RealEstateIncomeInput {
  /** 事業的規模か（自己申告）。青色申告特別控除65/55万・専従者給与の可否に影響 */
  businessScale: boolean;
  /** 土地等を取得するために要した負債の利子の額（確定額を直接入力、按分計算はしない） */
  landLoanInterestAmount?: string;
  rentPaid?: RealEstateRentPaidDetail[];
  loanInterestPaid?: RealEstateLoanInterestPaidDetail[];
  professionalFeesPaid?: RealEstateProfessionalFeeDetail[];
}
// 固定資産台帳にない総合課税の譲渡所得（金地金・ゴルフ会員権など）の 1 件。
export interface GeneralTransferItem {
  /** 取得日から譲渡日までの所有期間が 5 年以内なら短期（所法33条3項1号）、超えれば長期 */
  term: 'short' | 'long';
  revenue: string;
  acquisitionCost?: string;
  expenses?: string;
  /** 所令178条1項各号の生活に通常必要でない資産（所法69条2項） */
  nonEssential?: boolean;
}
export interface StoredMethodApplication {
  kind: 'notice' | 'change';
  assetType: 'inventory' | 'securities' | 'crypto' | 'depreciable';
  businessOrAssetType: string;
  assetClass: string;
  newMethod: string;
  currentMethod?: string;
  /** 現在の方法を採用した年（西暦） */
  currentAdoptedYear?: number;
  memo?: string;
}
export interface StoredFilingNotices {
  /** ISO 日付 */
  closureDate?: string;
  methodApplications: StoredMethodApplication[];
}
// 所得控除・税額控除の入力（年度ごと）。事業所得（合計所得金額）は決算書側の集計から
// 導出するため、ここには保存しない。雑損控除・住宅ローン控除・外国税額控除等、
// 制度が複雑で本人事情に強く依存する項目は確定額をそのまま入力する
// （詳細は income-deductions.ts 冒頭コメント参照）。
export interface PersonalDeductionInput {
  year: number;
  socialInsurancePaid: string;
  smallBusinessMutualAidPaid: string;
  lifeInsurance: PersonalDeductionLifeInsurance;
  earthquakeInsurancePaid: string;
  oldLongTermInsurancePaid: string;
  medicalExpensePaid: string;
  medicalInsuranceReimbursement: string;
  donationAmount: string;
  casualtyLossDeduction: string;
  isDisabled: boolean;
  isSpecialDisabled: boolean;
  isSingleParent: boolean;
  isWidow: boolean;
  isWorkingStudent: boolean;
  spouse?: PersonalDeductionSpouse;
  dependents: PersonalDeductionDependent[];
  dividendDeductionAmount?: string;
  mortgageDeductionAmount?: string;
  politicalDonationCreditAmount?: string;
  housingRenovationCreditAmount?: string;
  foreignTaxCreditAmount?: string;
  otherTaxCreditAmount?: string;
  disasterExemptionAmount?: string;
  salaryIncome?: PersonalDeductionSalaryIncome;
  miscIncome?: PersonalDeductionMiscIncome;
  /** 事業所得側の源泉徴収税額（確定額を直接入力、取引単位の追跡は対象外） */
  otherWithholdingTax?: string;
  realEstateIncome?: RealEstateIncomeInput;
  familyEmployees?: PersonalDeductionFamilyEmployee[];
  /** 前々年分の事業所得に係る総収入金額（措法25条の2第2項、令和9年分以後） */
  priorPriorBusinessRevenue?: string;
  /** 前々年分の不動産所得に係る総収入金額（同上） */
  priorPriorRealEstateRevenue?: string;
  /** 家内労働者等の必要経費の特例（措法27条）の適用を受けるか */
  homeWorker?: boolean;
  /** 総合課税の利子所得（源泉徴収だけで課税が終わる預金利子は入力しない） */
  interestIncome?: { amount: string; withholdingTax?: string };
  /** 総合課税を選択した配当所得（所得＝収入−負債利子） */
  dividendIncome?: { revenue: string; debtInterest?: string; withholdingTax?: string };
  /** 固定資産台帳にない総合課税の譲渡所得 */
  generalTransferIncome?: GeneralTransferItem[];
  /** 一時所得（特別控除 50 万円は計算で引く）。種目・支払者は第二表の所得の内訳へ転記する */
  occasionalIncome?: {
    revenue: string;
    expenses?: string;
    withholdingTax?: string;
    category?: string;
    payerName?: string;
    payerAddress?: string;
  };
  /** 決算書・収支内訳書の届出事項。青色申告の取りやめは人単位のためここに 1 つだけ持つ */
  filingNotices?: {
    blueReturnWithdrawalYear?: number;
    business?: StoredFilingNotices;
    realEstate?: StoredFilingNotices;
  };
  updatedAt: number;
}

export interface Setting<T = unknown> {
  key: string;
  value: T;
  updatedAt: number;
}
// 請求書・見積書の発行。
// 見積書は成立前の提案のため仕訳・ArApEntry を一切生成しない（documentType==='quote' は
// journalEntryId/arApEntryId を持たない）。請求書は発行時に仕訳＋ArApEntry を自動生成する。
// 発行済み文書の訂正は削除して作り直すのではなく、journal.ts と同じ打消し仕訳方式（voidInvoice）。
export type InvoiceDocumentType = 'invoice' | 'quote';
type InvoiceStatus = 'draft' | 'issued' | 'voided';

export interface InvoiceLineItem {
  id: string;
  name: string;
  quantity: string;
  // 税抜単価。インボイス制度の「税率ごとに 1 回だけ端数処理」の原則に合わせ、
  // 消費税額は明細行単位ではなく税率グループ単位で計算する（invoice.ts 参照）。
  unitPrice: string;
  taxRate: 0.1 | 0.08;
}

export interface Invoice {
  id: string;
  documentType: InvoiceDocumentType;
  status: InvoiceStatus;
  // 発行時に採番。下書きの間は空文字（採番すると欠番が発生するため発行時まで確定させない）。
  number: string;
  vendorId: string;
  date: string; // 取引年月日（YYYY-MM-DD）
  dueDate?: string; // 請求書のみ。ArApEntry.dueDate と同期
  lineItems: InvoiceLineItem[];
  memo?: string;
  // 発行時（請求書のみ）に生成した仕訳・ArApEntry への参照
  journalEntryId?: string;
  arApEntryId?: string;
  // 見積書 → 請求書のワンクリック変換で生成された請求書への参照（見積書側にのみ設定）
  convertedToInvoiceId?: string;
  createdAt: number;
  issuedAt?: number;
  voidedAt?: number;
}
