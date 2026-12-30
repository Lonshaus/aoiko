import { db } from '../db/db';
import type { SimplifiedTaxCategory } from '../tax-schema/2026/simplified-tax';
import type { AoiroDeductionKind } from '../tax-schema/2026/aoiro-deduction';
import type { FilingType, TaxPlaceKind } from '../tax-schema/2026/xtx';
import type { AccountProfile, TaxFilingMethod, TaxRegistration } from '../db/types';
import type { BackupRetentionCount, BlobRetentionDays } from '../backup/schedule';
import type { NativeBackupFolder } from '../backup/native';
import type { BackupPartId } from '../backup/parts';
import type {
  SmallAmountSpecialInputs,
  WariBaseAdjustments,
  WariEligibilityInputs,
} from '../domain/consumption-tax';
import type { InterimVoluntaryInputs } from '../domain/interim-filing';
import { D } from './decimal';
import { parseAmountInput } from './amount-input';
// 綴りは設定・ファクトリ・設定画面の 3 か所で要る。1 か所に置いて食い違いを防ぐ。
// apple-ai は OS 内蔵の AI（対応環境のみ・通信無し。構造化まで端末内で完結）。
// chrome-ai はブラウザ内蔵の AI（web 側のみ・推論時の通信無し）。
export type AiEngine = 'gemini' | 'openai-compatible' | 'apple-ai' | 'chrome-ai';
export type ReceiptMethod = 'ai' | 'rule';
// native は環境ごとに実装が違うが、web 側から見た振る舞い（端末外へ出さない・生テキストを
// 返す）は同じなので値を分けない。表示名だけ実行時に選ぶ。
export type ReceiptRuleEngine = 'native' | 'tesseract';
// __NATIVE__ はビルド時の define で、vitest 実行全体では true に畳まれる
// （vitest.config.ts）。false 側を試験できるよう、判定を引数で渡す形にしておく。
export function defaultRuleEngine(isNative: boolean): ReceiptRuleEngine {
  return isNative ? 'native' : 'tesseract';
}

export type SettingsMap = {
  currentYear: number;
  backupFolderHandle: FileSystemDirectoryHandle | null;
  // ラッパー版で選んだバックアップ先。token は端末固有の
  // 不透明文字列なので、バックアップには含めない（backup/parts.ts の DEVICE_ONLY_SETTING_KEYS）。
  nativeBackupFolder: NativeBackupFolder | null;
  // 支援者バッジを買った日（ローカル暦の YYYY-MM-DD）。null は未購入。
  // ストアから復元できるので、バックアップには含めない（backup/parts.ts の DEVICE_ONLY_SETTING_KEYS）。
  supporterBadgeAt: string | null;
  lastBackupAt: number | null;
  lastDownloadAt: number | null;
  // 日付入りバックアップの保持件数。0 = 削除しない（既定・従来動作）。
  backupRetentionCount: BackupRetentionCount;
  // どのスナップショットからも参照されなくなった証憑の実体を消すまでの日数。
  // 0 = 消さない（既定）。
  blobRetentionDays: BlobRetentionDays;
  // 上の掃除を最後に走らせた時刻。全スナップショットを読むので毎回は走らせない。
  lastBlobSweepAt: number | null;
  // 家事按分の科目別既定比率（accountCode → '0.30' 等の 0〜1 Decimal 文字列）。
  // 記帳フォームで該当科目を選ぶと自動入力される（行ごとに変更可）。
  homeOfficeAccountRatios: Record<string, string>;
  userBusinessName: string;
  userInvoiceNumber: string;
  geminiApiKey: string;
  // 使う Gemini のモデル ID。焼き込みだと提供終了時に画面から直せない。
  geminiModel: string;
  // OCR・分類・注文取込に使う AI ベンダー（既定 gemini）。
  aiEngine: AiEngine;
  // 領収書の読み取り方法。ai = 上の aiEngine、rule = 下の receiptRuleEngine（人手確認前提）。
  receiptMethod: ReceiptMethod;
  // receiptMethod = rule のときに使うルールベース抽出エンジン。
  // - tesseract：WASM の完全ローカル OCR（通信無し）
  // - native：OS 内蔵の文字認識（対応環境のみ・通信無し）
  receiptRuleEngine: ReceiptRuleEngine;
  // OpenAI 互換エンドポイント（例：http://localhost:11434/v1）
  openaiBaseUrl: string;
  // OCR 用モデル（vision 必須）／LLM 分類用モデル（テキストのみで可）
  openaiOcrModel: string;
  openaiClassifyModel: string;
  // OpenAI 互換 API キー（ローカル Ollama 等では通常不要）
  openaiApiKey: string;
  // OCR/LLM の外部送信前確認をスキップ（利用者が「次回から確認しない」を選択）
  skipExternalSendConfirm: boolean;
  // 簡易入力の「AI に候補を聞く」の送信前確認をスキップ。上の設定とは対象が違うため別に持つ。
  skipSuggestSendConfirm: boolean;
  // 自動バックアップに含める区分（backup/parts.ts）。読むときは normalizeAutoBackupParts を通す。
  backupParts: BackupPartId[];
  // 解析が終わったとき、画面を離れていれば通知する（既定 false）。通知の許可は端末ごとなので、
  // バックアップには含めない（backup/parts.ts の DEVICE_ONLY_SETTING_KEYS）。
  analysisNotifyEnabled: boolean;
  disclaimerAcceptedAt: number | null;
  disclaimerAcceptedVersion: number | null;
  // 保存データの点検で「確認した」を押したときの点検結果の指紋。結果が変わればまた知らせる。
  dataCheckAcknowledged: string;
  // 保存されていた処理年度が読めず起動時に置き換えたときの年。ホームで知らせ、閉じるか基本設定の保存で消す。
  processingYearResetTo: number;
  // 消費税関連設定
  taxRegistration: TaxRegistration;
  taxFilingMethod: TaxFilingMethod;
  simplifiedTaxCategory: SimplifiedTaxCategory;
  // 本則課税で課税売上高5億円超または課税売上割合95%未満の場合の控除計算方式
  consumptionTaxAttributionMethod: 'individual' | 'proportional';
  // 未設定は従来の判定のまま（除外事由なし・特例なし・届出なし）。日付は ISO、金額は Decimal 文字列
  invoiceRegistrationStartDate: string;
  taxableElectionPeriod: { fromYear: number; toYear?: number };
  inheritanceSpecialDate: string;
  adjustedFixedAssetDate: string;
  shortenedTaxPeriod: { from: string; to?: string };
  foreignWithoutDomesticPe: boolean;
  basePeriodTaxableSales: string;
  specifiedPeriodTaxableSales: string;
  simplifiedElectionFiledDate: string;
  interimVoluntaryFiled: boolean;
  interimVoluntaryLapsed: boolean;
  // 中間申告の直前課税期間月数（年分をキーに、届出済み値のみ保持）。未記録の年分は12（既定）
  interimPriorPeriodMonths: Record<number, number>;
  // 2割／3割特例の基礎調整（年分をキー）。金額は Decimal 文字列
  wariBaseAdjustments: Record<number, StoredWariBaseAdjustments>;
  // 申告者情報（e-Tax 提出用）。.xtx の IT部（定義側）必須項目に対応する。
  // 個人情報のため、バックアップには既定で含めない（backupParts の filer）。
  userRiyoshaId: string; // 利用者識別番号（16桁）
  userFilerName: string; // 氏名・名称（NOZEISHA_NM）
  userFilerZip: string; // 郵便番号（7桁・ハイフン無し、NOZEISHA_ZIP）
  userFilerAddress: string; // 納税地（NOZEISHA_ADR）
  userFilerTaxPlaceKind: TaxPlaceKind; // 納税地の区分。未設定は住所地
  userFilerDomicileAddress: string; // 住所。納税地が住所地以外のとき
  userFilerBusinessPlaceAddress: string; // 事業所所在地（任意）
  userZeimushoCode: string; // 提出先税務署コード（5桁、gen:zeimusho_CD）
  userZeimushoName: string; // 提出先税務署名（任意、gen:zeimusho_NM）
  // 確定申告方式（.xtx 出力の様式・青色申告特別控除の適用可否に影響）
  filingType: FilingType;
  // 青色申告特別控除の区分（事業所得・控除額の算定に使用。青色申告のみ）
  aoiroDeductionKind: AoiroDeductionKind;
  // 所得税法67条1項（小規模事業者の現金主義）の適用を受けるか（既定 false）
  cashBasisElection: boolean;
  // 不動産所得を使うか（既定 false）。freee/MF と同じくオプトイン。
  // true にすると初めて、記帳フォームの事業/不動産切替・不動産用固定資産欄・
  // 所得控除画面の不動産所得区分が表示される（切っている間は既存利用者の画面は変わらない）。
  realEstateIncomeEnabled: boolean;
  // 簡易在庫管理の期末棚卸高自動計算（最終仕入原価法）を使うか。
  // 未設定時は true 扱い（届出をしていない事業者は法定デフォルトの最終仕入原価法が
  // 適用されるため）。届出により他の評価方法（先入先出法等）を選んでいる利用者は
  // false にして、自動計算を無効化し従来通り手動で期末棚卸高を仕訳する。
  inventoryAutoValuationEnabled: boolean;
  // 証憑原本添付前の確認ダイアログをスキップ（利用者が「次回から確認しない」を選択）。
  // Settings でいつでも再度チェックを外して確認ダイアログを復活できる。
  skipAttachmentConfirm: boolean;
  // <a download> 経路（完了を観測できないブラウザ）で保存できたかの確認ダイアログをスキップ
  // （利用者が「次回から確認しない」を選択）。
  skipDownloadSavedConfirm: boolean;
  // 申告済み年度への書き込み前の警告をスキップ（過去分をまとめて補記する連続作業向け）。
  // 設定画面の「非表示にした確認を元に戻す」で戻せる（suppressed-confirms.ts）。
  skipFiledYearWarning: boolean;
  // 請求書・見積書の番号プレフィックス。未設定時は既定値（invoice.ts の
  // DEFAULT_INVOICE_PREFIX/DEFAULT_QUOTE_PREFIX）を使う。
  invoiceNumberPrefix: string;
  quoteNumberPrefix: string;
  // 少額特例（措法28の2）の年合計上限の月割に使う開業日・廃業日（開業設定と設定画面が書き込む）。
  // 開業日は開業仕訳の無い年にだけ使う（depreciation.ts の selectEffectiveBusinessDates）。
  businessStartDate: string;
  businessCloseDate: string;
  // 作り直しの途中で止まった年の案内を利用者が「表示しない」にした年
  dismissedInterruptedOpeningYears: number[];
  // 開業設定で登録し直す転用資産のうち「登録しない」にした明細（`${仕訳 id}:${明細 id}`）
  dismissedMissingOpeningAssets: string[];
  // 自作・編集した CSV 形式を使うか（未設定は false）。切っても csvFormats の行は消さない。
  customCsvFormatsEnabled: boolean;
  // 科目の表示を決める業種と質問の回答。読むときは readAccountProfile を通す。
  accountProfile: AccountProfile;
  // ホームの記帳欄の入力方法。未設定なら起動時に帳簿を見て決める。
  entryFormMode: 'simple' | 'detailed';
  // この帳簿の印。端末内の写しが、いまの帳簿の写しかを確かめる。
  rescueLedgerId: string;
};
// DISCLAIMER.md の内容が本質的に変わったらインクリメントする。
// バージョン mismatch で再同意を要求する。
// v2: .xtx を「仮実装・実申告利用禁止」→「事業部分まで記載・DL版で組み込み可」に改訂。
// v3: 白色申告対応（KOA110・専従者控除は利用者が e-Tax 上で補完）を追記。
// v4: 所得控除・税額の条件付き出力（所得控除画面入力時）と消費税申告書 .xtx 対応を反映。
// v5: ブラウザ自身による自動データ削除（容量逼迫時の退避・長期未訪問での消去）を追記。
// v6: OCR エンジンに OS 内蔵の文字認識を追加（このエンジンを持つ側だけ）。
// v6 で足したのは片方にしか無いエンジンの免責なので、もう片方の本文は 1 字も変わらない。
// 見えない内容のために同意を取り直させる理由が無く、そちらは 5 で据え置く。次に本文を
// 直すときは「どちらの本文が変わったか」で決める。両方に出る内容なら両方を上げる。
// v7: LLM/OCR エンジンにブラウザ内蔵 AI を追加（web 側だけにあるエンジンなので web 側のみ）。
// v6 は native 側だけの改訂なので、番号は続きの 7 ではなく双方独立の最終値。native は
// 本文が変わっていないのでそのまま 6 に据え置く。
// v8: 同意画面の送信先の一文と、同画面から開く 3 文書を実態へ修正。どちらの本文にも
// 出る内容なので両方を 8 に揃える。次に片側だけの改訂が来たらまた分岐へ戻す。
// v10: 送信内容（注文取込・CSV）・バックアップ・保存先などの記述を実態へ修正。どちらの本文にも出る内容なので両方を 10 に揃える。
// v12: 送信前確認を省く設定は端末ごとで復元しても変わらない旨と、バックアップの項目選択に合わせた PRIVACY・SECURITY の記述を反映。11 は別の配布形態で使ったため飛ばし、両方を 12 に揃える。
// v13: .xtx の XSD の出どころ、申告書・決算書に入る内容、同意画面の .xtx の説明、PRIVACY の申告者情報・所得控除の入力・スタンプと支援者バッジの記述、各文書の URL を実態へ修正。どの形態の本文にも関わるので、全形態を 13 に揃える。
// v14: 自作・編集した CSV 形式の保存、税率ごとの金額の抽出、生成 AI 分類で送る科目、扶養親族の控除をほかの人が受けるかどうかの入力などを反映。どの形態の本文にも関わるので、全形態を 14 に揃える。
export const DISCLAIMER_VERSION = 14;

export async function getSetting<K extends keyof SettingsMap>(
  key: K,
): Promise<SettingsMap[K] | undefined> {
  const row = await db.settings.get(key);
  return row?.value as SettingsMap[K] | undefined;
}

export async function setSetting<K extends keyof SettingsMap>(
  key: K,
  value: SettingsMap[K],
): Promise<void> {
  await db.settings.put({ key, value, updatedAt: Date.now() });
}

export async function deleteSetting<K extends keyof SettingsMap>(key: K): Promise<void> {
  await db.settings.delete(key);
}
// 壊れた値は未設定と同じに扱い、判定を不適用側へ倒さない
const parseAmount = parseAmountInput;
// 復元したバックアップの settings は値の型を検証しないため、想定外の形も未設定として読む
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function readTaxableElection(value: unknown): WariEligibilityInputs['taxableElection'] {
  if (!isRecord(value)) {
    return undefined;
  }
  const { fromYear, toYear } = value;
  if (!isInteger(fromYear) || (toYear !== undefined && !isInteger(toYear))) {
    return undefined;
  }
  return { fromYear, ...(isInteger(toYear) ? { toYear } : {}) };
}

function readShortenedPeriod(value: unknown): WariEligibilityInputs['shortenedPeriod'] {
  if (!isRecord(value)) {
    return undefined;
  }
  const from = nonEmpty(value.from);
  const { to } = value;
  if (from === undefined || (to !== undefined && typeof to !== 'string')) {
    return undefined;
  }
  return { from, ...(typeof to === 'string' ? { to } : {}) };
}

export async function loadSmallAmountSpecialInputs(): Promise<SmallAmountSpecialInputs> {
  const basePeriodSales = parseAmount(await getSetting('basePeriodTaxableSales'));
  const specifiedPeriodSales = parseAmount(await getSetting('specifiedPeriodTaxableSales'));
  return {
    ...(basePeriodSales !== undefined ? { basePeriodSales } : {}),
    ...(specifiedPeriodSales !== undefined ? { specifiedPeriodSales } : {}),
  };
}

export async function loadWariEligibilityInputs(): Promise<WariEligibilityInputs> {
  const registrationStartDate = nonEmpty(await getSetting('invoiceRegistrationStartDate'));
  const taxableElection = readTaxableElection(await getSetting('taxableElectionPeriod'));
  const inheritanceDate = nonEmpty(await getSetting('inheritanceSpecialDate'));
  const adjustedFixedAssetDate = nonEmpty(await getSetting('adjustedFixedAssetDate'));
  const shortenedPeriod = readShortenedPeriod(await getSetting('shortenedTaxPeriod'));
  const foreignWithoutDomesticPe = await getSetting('foreignWithoutDomesticPe');
  const basePeriodSales = parseAmount(await getSetting('basePeriodTaxableSales'));
  return {
    ...(registrationStartDate !== undefined ? { registrationStartDate } : {}),
    ...(taxableElection !== undefined ? { taxableElection } : {}),
    ...(inheritanceDate !== undefined ? { inheritanceDate } : {}),
    ...(adjustedFixedAssetDate !== undefined ? { adjustedFixedAssetDate } : {}),
    ...(shortenedPeriod !== undefined ? { shortenedPeriod } : {}),
    ...(foreignWithoutDomesticPe === true ? { foreignWithoutDomesticPe } : {}),
    ...(basePeriodSales !== undefined ? { basePeriodSales } : {}),
  };
}

export async function loadInterimVoluntaryInputs(): Promise<InterimVoluntaryInputs> {
  return {
    interimVoluntaryFiled: (await getSetting('interimVoluntaryFiled')) === true,
    interimVoluntaryLapsed: (await getSetting('interimVoluntaryLapsed')) === true,
  };
}
// 記録が無い年分は12（既定、従来どおり）
export async function loadInterimPriorPeriodMonths(year: number): Promise<number> {
  const map: unknown = await getSetting('interimPriorPeriodMonths');
  const months = isRecord(map) ? map[year] : undefined;
  return isInteger(months) && months >= 1 && months <= 12 ? months : 12;
}
// 少額特例の年合計上限の月割に使う開業日・廃業日。未設定はそれぞれ呼出元の既定に委ねる。
export async function loadBusinessDates(): Promise<{
  businessStartDate?: string;
  businessCloseDate?: string;
}> {
  const businessStartDate = nonEmpty(await getSetting('businessStartDate'));
  const businessCloseDate = nonEmpty(await getSetting('businessCloseDate'));
  return {
    ...(businessStartDate !== undefined ? { businessStartDate } : {}),
    ...(businessCloseDate !== undefined ? { businessCloseDate } : {}),
  };
}

export interface StoredSpecifiedSmallAssetTransfer {
  date: string;
  rate: 0.1 | 0.08;
  netTax: string;
}
export interface StoredWariBaseAdjustments {
  salesReturnTax78?: string;
  salesReturnTax624?: string;
  specifiedSmallAssetTransfers?: StoredSpecifiedSmallAssetTransfer[];
}

function isTransferRate(value: unknown): value is 0.1 | 0.08 {
  return value === 0.1 || value === 0.08;
}
function readTransferRows(stored: Record<string, unknown>) {
  const rows: unknown[] = Array.isArray(stored.specifiedSmallAssetTransfers)
    ? stored.specifiedSmallAssetTransfers
    : [];
  return rows.flatMap((t, index) => {
    const date = isRecord(t) ? nonEmpty(t.date) : undefined;
    if (!isRecord(t) || date === undefined || !isTransferRate(t.rate)) {
      return [];
    }
    return [{ date, rate: t.rate, rawNetTax: t.netTax, index }];
  });
}
// 欄に出すための保存値。読めない値も消さずに見せる。行の並びは loadWariBaseAdjustments と同じ
export async function loadWariStoredAmounts(year: number): Promise<{
  salesReturnTax78: unknown;
  salesReturnTax624: unknown;
  netTaxes: unknown[];
  rowIndexes: number[];
  hiddenIndexes: number[];
}> {
  const map: unknown = await getSetting('wariBaseAdjustments');
  const stored = isRecord(map) ? map[year] : undefined;
  if (!isRecord(stored)) {
    return {
      salesReturnTax78: undefined,
      salesReturnTax624: undefined,
      netTaxes: [],
      rowIndexes: [],
      hiddenIndexes: [],
    };
  }
  const shown = readTransferRows(stored);
  const rowIndexes = shown.map((t) => t.index);
  const count = Array.isArray(stored.specifiedSmallAssetTransfers)
    ? stored.specifiedSmallAssetTransfers.length
    : 0;
  return {
    salesReturnTax78: stored.salesReturnTax78,
    salesReturnTax624: stored.salesReturnTax624,
    netTaxes: shown.map((t) => t.rawNetTax),
    rowIndexes,
    hiddenIndexes: Array.from({ length: count }, (_, i) => i).filter(
      (i) => !rowIndexes.includes(i),
    ),
  };
}
// 記録が無い年分は空（除外事由なし、従来どおり）
export async function loadWariBaseAdjustments(year: number): Promise<WariBaseAdjustments> {
  const map: unknown = await getSetting('wariBaseAdjustments');
  const stored = isRecord(map) ? map[year] : undefined;
  if (!isRecord(stored)) {
    return {};
  }
  const salesReturnTax78 = parseAmount(stored.salesReturnTax78);
  const salesReturnTax624 = parseAmount(stored.salesReturnTax624);
  // 金額欄は未検証の文字列で保存されるため、読めない値は0として読み例外にしない
  const transfers = readTransferRows(stored).map(({ date, rate, rawNetTax }) => ({
    date,
    rate,
    netTax: parseAmount(rawNetTax) ?? D(0),
  }));
  return {
    ...(salesReturnTax78 !== undefined ? { salesReturnTax78 } : {}),
    ...(salesReturnTax624 !== undefined ? { salesReturnTax624 } : {}),
    ...(transfers.length > 0 ? { specifiedSmallAssetTransfers: transfers } : {}),
  };
}
