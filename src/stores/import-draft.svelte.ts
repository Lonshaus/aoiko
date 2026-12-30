import { db } from '../db';
import type { Account, ParserRule, Vendor } from '../db/types';
import { findYearsMissingAccount } from '../db/year-accounts';
import { computeFileHash, findOverlappingRows, type OverlapKind } from '../domain/import';
import {
  classifyDescriptions,
  findMatchingRule,
  findVendorByDefaultAccount,
  loadRules,
  type ClassifyDescriptionsResult,
} from '../domain/rules';
import {
  createRegexRunner,
  type RegexRunner,
  type RegexWorkerLike,
} from '../domain/rule-regex-runner';
import { describeLlmError, type LlmAdapter } from '../domain/llm';
import {
  CLASSIFY_DESCRIPTION_MAX,
  classifyWithLlm,
  counterpartCandidates,
  isTooLongForAi,
  shouldFillSuggestion,
  type ClassifyInput,
  type ClassifySuggestion,
} from '../domain/llm-classify';
import { describeAiError, isUserAbort } from '../lib/ai-error';
import { createLlmAdapterWithConfig } from '../lib/llm-adapter';
import {
  runClassifyInRunner,
  runnerConfig,
  type RunnerConfig,
  type RunnerSuggestion,
} from '../lib/native-runner-client';
import { formatBytesOverLimit, MAX_CSV_BYTES } from '../lib/file-limit';
import { isOffline } from '../lib/network-status';
import { describeStorageError } from '../lib/storage-error';
import { CsvEncodingError, decodeCsv } from '../lib/encoding';
import { taxRateForCategory } from '../lib/tax-category';
import type { ParsedTransaction } from '../parsers/types';
import {
  fingerprintOf,
  sameFingerprint,
  type FormatFingerprint,
} from '../parsers/_declarative/resolve';
import { checkParsedAmounts, type ParsedAmountIssue } from '../parsers/_helpers';
import { registerUnloadCheck } from '../router.svelte';
import { m } from '../paraglide/messages';
import { analysis, type AnalysisJob } from './analysis.svelte';
import { csvFormats } from './csv-formats.svelte';
import { ledger } from './ledger.svelte';

export type RowState = {
  transaction: ParsedTransaction;
  counterpartAccountCode: string;
  counterpartSubAccountId: string;
  description: string;
  skip: boolean;
  matchedRuleId: string; // ルール一致時の ID、'' = 非適用
  vendorMatched: boolean; // 取引先の既定科目を適用した行（ルール不一致の場合のみ）
  llmConfidence: '' | 'high' | 'low'; // LLM 分類の信頼度、'' = LLM 未適用
  taxRate: number; // 相手科目の消費税率（科目の税区分から既定値を設定、上書き可）
  invoiceCompliant: boolean; // 適格請求書あり（仕入税額控除 100%）
  amountIssue?: ParsedAmountIssue; // 金額を読めない行は取り込まない
  overlap?: OverlapKind; // 記帳済みの仕訳と重なる可能性がある行
  ruleUndetermined?: true; // 正規表現ルールが時間内に判定できなかった行。下位ルール・取引先・AI で埋めない
};

export type ClassifyTarget = { row: RowState; index: number };

export interface PreparedClassify {
  adapter: LlmAdapter;
  // web view の外で走らせるときの設定。それ以外は null（従来の経路）。
  runner: RunnerConfig | null;
  targets: ClassifyTarget[];
  host: string;
  fileHash: string;
  knownAccountCode: string;
}

type ClassifyGroup = {
  knownSide: 'debit' | 'credit';
  inputs: ClassifyInput[];
  candidateAccounts: Account[];
};

type ClassifyCounts = {
  high: number;
  low: number;
  none: number;
  failed: number;
  tooLong: number;
  // 問い合わせが失敗した理由。いくつかあれば最初の 1 つ。
  failure: string;
};

type Suggestion = RunnerSuggestion | ClassifySuggestion;
// 確定仕訳は不可逆なので、分類器が書き得る科目コードを在庫運用の判定材料にしない
export async function computeInventoryLive(): Promise<boolean> {
  const itemCount = await db.inventoryItems.count();
  if (itemCount > 0) {
    return true;
  }
  const line = await db.journalLines.filter((l) => l.itemId !== undefined).first();
  return line !== undefined;
}
// 相手科目コードから税区分由来の既定税率を引く。
export function defaultTaxRateFor(accountCode: string): number {
  // 非表示の科目でもルールや取引先の指定先になれる
  const acc = ledger.allAccounts.find((a) => a.code === accountCode);
  return taxRateForCategory(acc?.taxCategory);
}

export type LoadFileResult = 'rejected' | 'clear-input' | 'keep-input';

export interface MissingAccount {
  code: string;
  years: number[];
}

export interface RuleTimeout {
  pattern: string;
  count: number;
}

export type RegexRunnerFactory = (signal: AbortSignal) => Promise<RegexRunner>;
// worker のモジュールは正規表現ルールを評価するときだけ読み込む。読めなければ worker 無しとして扱う。
async function createDefaultRegexRunner(signal: AbortSignal): Promise<RegexRunner> {
  let createWorker: () => RegexWorkerLike;
  try {
    ({ createRegexWorker: createWorker } = await import('../domain/rule-regex-worker-factory'));
  } catch {
    createWorker = () => {
      throw new Error('regex worker unavailable');
    };
  }
  return createRegexRunner({ createWorker, signal });
}
// 新しい読み込み・reset()・形式の切替で古い読み込みを打ち切るときに投げる。
class LoadSuperseded {
  constructor(readonly result: LoadFileResult) {}
}

function currentFingerprint(name: string): FormatFingerprint | null {
  const entry = csvFormats.find(name);
  return entry ? fingerprintOf(entry, csvFormats.enabled) : null;
}
// 自作の形式は名前の並びで組み込みより前に来ることがあるため、既定の選択は組み込み側から取る。
function defaultParserName(): string {
  const available = csvFormats.available;
  return (available.find((f) => f.origin !== 'custom') ?? available[0])?.parser.name ?? '';
}

function isStillCurrent(fingerprint: FormatFingerprint): boolean {
  const now = currentFingerprint(fingerprint.name);
  return now !== null && sameFingerprint(fingerprint, now);
}
// 読み込んだ行は取込を押すまで DB に無い。画面を離れても失わないよう、コンポーネントではなくここに持つ。
export class ImportDraft {
  private parserName = $state(defaultParserName());
  fileName = $state('');
  fileHash = $state('');
  rows = $state<RowState[]>([]);
  page = $state(0);
  knownSubAccountId = $state('');
  duplicateNotice = $state('');
  enteredNotice = $state('');
  amountIssues = $state<ParsedAmountIssue[]>([]);
  parserChangedNotice = $state('');
  // 行を読み込んだときの形式。これと今の形式が食い違えば、行は破棄して書き込まない。
  loadedFormat = $state.raw<FormatFingerprint | null>(null);
  // 形式の科目コードが無い年度があると分類も取込もしない。
  missingAccount = $state.raw<MissingAccount | null>(null);
  importing = $state(false);
  llmStatus = $state('');
  error = $state('');
  success = $state('');
  regexRunning = $state(false);
  ruleTimeouts = $state.raw<RuleTimeout[]>([]);
  regexUnavailable = $state(false);
  invalidRegexPatterns = $state.raw<string[]>([]);
  // 形式が列名で指定したのに CSV のヘッダーに無かった列。値は空として読んでいる。
  missingColumns = $state.raw<string[]>([]);
  regexRunnerFactory: RegexRunnerFactory = createDefaultRegexRunner;
  private loadSeq = 0;
  private activeLoad: number | null = null;
  private regexAbort: AbortController | null = null;

  get selectedParserName(): string {
    return this.parserName;
  }
  // 正規表現ルールの評価中は行が空で locked でもないため、取込元の変更が破棄の確認を通らない。ここで読み込みを打ち切る。
  set selectedParserName(value: string) {
    if (value !== this.parserName && this.activeLoad !== null) {
      this.invalidateLoad();
      this.clearDraft();
    }
    if (value !== this.parserName) {
      this.knownSubAccountId = '';
    }
    this.parserName = value;
  }

  get dirty(): boolean {
    return this.rows.length > 0 && !this.importing;
  }
  // 分類中（取消し待ちを含む）は読み込み元を変えさせない。行の添字が別ファイルを指してしまう。
  get locked(): boolean {
    return analysis.isRunning('classify');
  }

  get missingAccountMessage(): string {
    const missing = this.missingAccount;
    return missing
      ? m.import_account_missing({ code: missing.code, years: missing.years.join(', ') })
      : '';
  }

  isLoadedFormatCurrent(): boolean {
    return this.loadedFormat !== null && isStillCurrent(this.loadedFormat);
  }
  // 形式の一覧が変わったとき（csvFormats.onChange から呼ぶ）。
  handleFormatsChanged(): void {
    if (csvFormats.find(this.selectedParserName) === undefined) {
      // 読み込み中に選んでいた形式が消えたときも、従来どおり破棄の通知を出す。
      const loading = this.activeLoad !== null;
      this.selectedParserName = defaultParserName();
      if (loading && this.activeLoad === null) {
        this.parserChangedNotice = m.import_format_changed_notice();
      }
    }
    if (this.loadedFormat !== null && !this.isLoadedFormatCurrent()) {
      this.discardForFormatChange();
    }
  }
  // reset() は通知も消すので、消した後に付け直す。分類中なら reset() が取り消し、fileHash も空になるので遅れて届く結果は捨てられる。
  discardForFormatChange(): void {
    this.reset();
    this.parserChangedNotice = m.import_format_changed_notice();
  }

  async loadFile(file: File): Promise<LoadFileResult> {
    if (this.locked) {
      return 'rejected';
    }
    const token = this.beginLoad();
    try {
      return await this.readFile(file, token);
    } catch (e) {
      if (e instanceof LoadSuperseded) {
        return e.result;
      }
      throw e;
    } finally {
      if (this.activeLoad === token) {
        this.activeLoad = null;
      }
    }
  }

  private beginLoad(): number {
    this.regexAbort?.abort();
    this.regexAbort = null;
    this.regexRunning = false;
    this.loadSeq += 1;
    this.activeLoad = this.loadSeq;
    return this.loadSeq;
  }

  private invalidateLoad(): void {
    this.activeLoad = null;
    this.regexAbort?.abort();
    this.regexAbort = null;
    this.regexRunning = false;
  }
  // 新しい読み込みが始まっていれば input はそちらのもの。reset()・形式の切替なら同じファイルを選び直せるよう空にする。
  private supersededResult(token: number): LoadFileResult | null {
    if (this.activeLoad === token) {
      return null;
    }
    return this.loadSeq !== token ? 'keep-input' : 'clear-input';
  }

  private still<T>(token: number, value: T): T {
    const superseded = this.supersededResult(token);
    if (superseded !== null) {
      throw new LoadSuperseded(superseded);
    }
    return value;
  }

  private async readFile(file: File, token: number): Promise<LoadFileResult> {
    this.error = '';
    this.success = '';
    this.parserChangedNotice = '';
    this.rows = [];
    this.amountIssues = [];
    this.page = 0;
    this.loadedFormat = null;
    this.missingAccount = null;
    this.missingColumns = [];
    this.clearRegexNotices();
    this.still(token, await csvFormats.whenReady());
    if (csvFormats.error !== null) {
      this.error = m.import_formats_load_error({ message: csvFormats.error });
      return 'keep-input';
    }
    const entry = csvFormats.find(this.selectedParserName);
    if (!entry) {
      return 'keep-input';
    }
    const parser = entry.parser;
    const fingerprint = fingerprintOf(entry, csvFormats.enabled);
    if (file.size > MAX_CSV_BYTES) {
      this.error = m.common_file_too_large(formatBytesOverLimit(file.size, MAX_CSV_BYTES));
      return 'clear-input';
    }
    this.fileName = file.name;
    try {
      const buffer = this.still(token, await file.arrayBuffer());
      const text = decodeCsv(buffer, parser.encoding);
      this.fileHash = this.still(token, await computeFileHash(text));

      const dup = this.still(
        token,
        await db.importBatches.where('fileHash').equals(this.fileHash).first(),
      );
      if (dup) {
        this.error = m.import_duplicate_error({
          date: new Date(dup.importedAt).toLocaleDateString('ja-JP'),
          name: dup.fileName,
        });
        return 'clear-input';
      }

      const report = parser.parseWithReport?.(text) ?? {
        transactions: parser.parse(text),
        missingColumns: [],
      };
      const checked = checkParsedAmounts(report.transactions);
      const missingColumns = report.missingColumns;
      const txs = checked.transactions;
      const issueByIndex = new Map(checked.issues.map((issue) => [issue.row - 1, issue]));
      const missingYears = this.still(
        token,
        await findYearsMissingAccount(
          parser.accountCode,
          txs.map((t) => Number(t.date.slice(0, 4))),
        ),
      );
      const classify = missingYears.length === 0;
      // 期間が重なる過去のインポートと重複する行を検出し、既定でスキップにする（誤検知に備え解除可能）。
      let checkedSubAccountId = this.knownSubAccountId;
      let overlapping = this.still(
        token,
        await findOverlappingRows(txs, parser.accountCode, checkedSubAccountId),
      );
      const rules = classify ? this.still(token, await loadRules()) : [];
      const vendors = classify ? this.still(token, await db.vendors.toArray()) : [];
      // 調べている間に補助科目を選び直せるので、最後の選択で判定する。
      while (checkedSubAccountId !== this.knownSubAccountId) {
        checkedSubAccountId = this.knownSubAccountId;
        overlapping = this.still(
          token,
          await findOverlappingRows(txs, parser.accountCode, checkedSubAccountId),
        );
      }
      // 読み込んでいる間に形式が変わったら、古い形式で読んだ行は出さない。
      if (!isStillCurrent(fingerprint)) {
        this.discardForFormatChange();
        return 'clear-input';
      }
      let regex: ClassifyDescriptionsResult | null = null;
      if (rules.some((r) => r.matchType === 'regex')) {
        regex = await this.classifyWithRegex(rules, vendors, txs, token);
        if (this.locked) {
          this.fileName = '';
          this.fileHash = '';
          return 'rejected';
        }
        if (!isStillCurrent(fingerprint)) {
          this.discardForFormatChange();
          return 'clear-input';
        }
      }
      this.rows = txs.map((t, i): RowState => {
        let rule: ParserRule | null;
        let vendor: Vendor | null;
        let undetermined = false;
        if (regex === null) {
          rule = findMatchingRule(rules, t.description);
          vendor = rule ? null : findVendorByDefaultAccount(vendors, t.description);
        } else {
          const found = regex.rows[i];
          rule = found?.kind === 'rule' ? found.rule : null;
          vendor = found?.kind === 'vendor' ? found.vendor : null;
          undetermined = found?.kind === 'undetermined';
        }
        const code = rule?.accountCode ?? vendor?.defaultAccountCode ?? '';
        const issue = issueByIndex.get(i);
        const overlap = overlapping.get(i);
        return {
          transaction: t,
          counterpartAccountCode: code,
          counterpartSubAccountId: '',
          description: t.description,
          skip: overlap !== undefined || issue !== undefined,
          matchedRuleId: rule?.id ?? '',
          vendorMatched: vendor !== null,
          llmConfidence: '',
          taxRate: defaultTaxRateFor(code),
          invoiceCompliant: false,
          ...(issue ? { amountIssue: issue } : {}),
          ...(overlap ? { overlap } : {}),
          ...(undetermined ? { ruleUndetermined: true as const } : {}),
        };
      });
      this.ruleTimeouts =
        regex?.timedOutRules.map(({ rule, undeterminedRows }) => ({
          pattern: rule.pattern,
          count: undeterminedRows,
        })) ?? [];
      this.regexUnavailable = regex?.workerUnavailable ?? false;
      this.invalidRegexPatterns = regex?.invalidRules.map((r) => r.pattern) ?? [];
      this.amountIssues = checked.issues;
      this.missingColumns = missingColumns;
      this.loadedFormat = fingerprint;
      this.missingAccount = classify ? null : { code: parser.accountCode, years: missingYears };
      this.setOverlapNotices(overlapping);
      // 同じファイルを選び直しても change が発火するように、成功時も input をクリアする
      return 'clear-input';
    } catch (e) {
      if (e instanceof LoadSuperseded) {
        throw e;
      }
      const superseded = this.supersededResult(token);
      if (superseded !== null) {
        return superseded;
      }
      // 取込元を選び直したり CSV を直したりした後に、同じファイルを再選択できるようにする
      if (e instanceof CsvEncodingError) {
        this.error = m.import_encoding_error({ parser: parser.displayName });
        return 'clear-input';
      }
      this.error = describeStorageError(e);
      return 'clear-input';
    }
  }

  private setOverlapNotices(overlapping: ReadonlyMap<number, OverlapKind>): void {
    const kinds = [...overlapping.values()];
    const imported = kinds.filter((kind) => kind === 'csv').length;
    const entered = kinds.length - imported;
    this.duplicateNotice = imported > 0 ? m.import_overlap_notice({ count: imported }) : '';
    this.enteredNotice = entered > 0 ? m.import_overlap_entry_notice({ count: entered }) : '';
  }
  // 読み込んだ後に補助科目を選んだら、重複の判定をやり直す。判定が変わらない行の「除外」は利用者の選択のまま残す
  async selectKnownSubAccount(id: string): Promise<void> {
    this.knownSubAccountId = id;
    const { rows, loadedFormat } = this;
    if (rows.length === 0 || loadedFormat === null) {
      return;
    }
    try {
      const overlapping = await findOverlappingRows(
        rows.map((r) => r.transaction),
        loadedFormat.accountCode,
        id,
      );
      if (this.rows !== rows || this.knownSubAccountId !== id) {
        return;
      }
      rows.forEach((row, i) => {
        const overlap = overlapping.get(i);
        if (row.overlap === overlap) {
          return;
        }
        if (overlap === undefined) {
          delete row.overlap;
        } else {
          row.overlap = overlap;
        }
        row.skip = overlap !== undefined || row.amountIssue !== undefined;
      });
      this.setOverlapNotices(overlapping);
    } catch (e) {
      this.error = describeStorageError(e);
    }
  }

  private async classifyWithRegex(
    rules: ParserRule[],
    vendors: Vendor[],
    txs: ParsedTransaction[],
    token: number,
  ): Promise<ClassifyDescriptionsResult> {
    const controller = new AbortController();
    this.regexAbort = controller;
    this.regexRunning = true;
    try {
      const runner = await this.regexRunnerFactory(controller.signal);
      try {
        this.still(token, null);
        const result = await classifyDescriptions(
          rules,
          txs.map((t) => t.description),
          (pattern, descriptions) => runner.evaluate(pattern, descriptions),
          vendors,
          (pattern) => runner.check(pattern),
        );
        this.still(token, null);
        if (result === null) {
          throw new LoadSuperseded('clear-input');
        }
        return result;
      } finally {
        runner.dispose();
      }
    } finally {
      if (this.regexAbort === controller) {
        this.regexAbort = null;
        this.regexRunning = false;
      }
    }
  }

  async prepareClassify(): Promise<PreparedClassify | null> {
    await csvFormats.whenReady();
    if (csvFormats.error !== null) {
      this.error = m.import_formats_load_error({ message: csvFormats.error });
      return null;
    }
    const parser = csvFormats.find(this.selectedParserName)?.parser;
    if (!parser || analysis.busy || this.missingAccount !== null) {
      return null;
    }
    if (this.rows.length > 0 && !this.isLoadedFormatCurrent()) {
      return null;
    }
    this.llmStatus = '';
    this.error = '';

    const targets = this.rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => !row.skip && !row.counterpartAccountCode && !row.ruleUndetermined);
    if (targets.length === 0) {
      this.llmStatus = m.import_llm_no_target();
      return null;
    }
    const fileHash = this.fileHash;
    try {
      const { adapter, config } = await createLlmAdapterWithConfig('classify');
      return {
        adapter,
        runner: runnerConfig(config),
        targets,
        host: adapter.destinationHost,
        fileHash,
        knownAccountCode: this.loadedFormat?.accountCode ?? parser.accountCode,
      };
    } catch (e) {
      this.error = describeAiError(e);
      return null;
    }
  }
  // 側（借方・貸方）ごとに 1 グループ。どちらの経路も同じグループを作る。
  private async buildGroups(prepared: PreparedClassify): Promise<ClassifyGroup[]> {
    const bySide = new Map<'debit' | 'credit', ClassifyTarget[]>();
    for (const t of prepared.targets) {
      const s = t.row.transaction.side;
      const arr = bySide.get(s) ?? [];
      arr.push(t);
      bySide.set(s, arr);
    }
    const inventoryLive = await computeInventoryLive();
    return [...bySide].map(([knownSide, group]) => ({
      knownSide,
      inputs: group.map((g) => ({
        ref: String(g.index),
        description: g.row.description,
        amount: g.row.transaction.amount,
      })),
      candidateAccounts: counterpartCandidates(
        ledger.selectableAccounts,
        prepared.knownAccountCode,
        knownSide,
        inventoryLive,
      ),
    }));
  }

  private applySuggestions(suggestions: Suggestion[], counts: ClassifyCounts): void {
    for (const s of suggestions) {
      const idx = Number(s.ref);
      const row = this.rows[idx];
      if (!row) {
        continue;
      }
      if (shouldFillSuggestion(s)) {
        // 待っている間に利用者が選んだ科目は上書きしない
        if (row.counterpartAccountCode !== '') {
          continue;
        }
        row.counterpartAccountCode = s.accountCode;
        row.taxRate = defaultTaxRateFor(s.accountCode);
        row.llmConfidence = s.confidence;
        if (s.confidence === 'high') {
          counts.high++;
        } else {
          counts.low++;
        }
      } else if (s.failed) {
        if (isTooLongForAi(row)) {
          counts.tooLong++;
        } else {
          counts.failed++;
        }
        counts.failure ||= s.reason ?? '';
      } else {
        counts.none++;
      }
    }
  }

  private setStatus(counts: ClassifyCounts): 'done' | 'failed' {
    const baseStatus =
      counts.none > 0
        ? m.import_llm_status_with_none({
            count: counts.high + counts.low,
            high: counts.high,
            low: counts.low,
            none: counts.none,
          })
        : m.import_llm_status({
            count: counts.high + counts.low,
            high: counts.high,
            low: counts.low,
          });
    this.llmStatus = [
      baseStatus,
      ...(counts.failed > 0 ? [m.import_llm_status_failed({ failed: counts.failed })] : []),
      ...(counts.tooLong > 0
        ? [
            m.import_llm_status_too_long({
              count: counts.tooLong,
              max: CLASSIFY_DESCRIPTION_MAX,
            }),
          ]
        : []),
    ].join(' ');
    this.error = counts.failure;
    return counts.failure === '' ? 'done' : 'failed';
  }

  // 途中のグループで打ち切られたときも、それまでに終わった件数を出す
  private setFailed(counts: ClassifyCounts, message: string): 'failed' {
    if (counts.high + counts.low + counts.none > 0) {
      this.setStatus(counts);
    }
    this.error = message;
    return 'failed';
  }

  async runClassify(prepared: PreparedClassify): Promise<void> {
    if (prepared.fileHash !== this.fileHash) {
      return;
    }
    const job = analysis.begin('classify');
    if (job === null) {
      this.error = m.analysis_busy_other();
      return;
    }
    // 取消し後や別ファイルへの差し替え後は、戻ってきた提案を行へ書かない。
    const stale = () => analysis.isCancelled(job) || prepared.fileHash !== this.fileHash;
    let outcome: 'done' | 'failed' | 'cancelled' = 'cancelled';
    const counts: ClassifyCounts = {
      high: 0,
      low: 0,
      none: 0,
      failed: 0,
      tooLong: 0,
      failure: '',
    };
    try {
      const groups = await this.buildGroups(prepared);
      if (prepared.runner !== null) {
        outcome = await this.runInRunner(prepared, prepared.runner, groups, job, stale, counts);
        return;
      }
      for (const group of groups) {
        if (stale()) {
          return;
        }
        await classifyWithLlm(
          prepared.adapter,
          group.inputs,
          {
            knownAccountCode: prepared.knownAccountCode,
            knownSide: group.knownSide,
            candidateAccounts: group.candidateAccounts,
          },
          {
            signal: job.controller.signal,
            onFinished: (suggestions) => {
              if (!stale()) {
                this.applySuggestions(suggestions, counts);
              }
            },
          },
        );
      }
      if (stale()) {
        return;
      }
      outcome = this.setStatus(counts);
    } catch (e) {
      if (!stale() && !isUserAbort(e)) {
        outcome = this.setFailed(counts, describeAiError(e));
      }
    } finally {
      analysis.finish(job, outcome);
    }
  }
  // すべてのグループを 1 つのジョブで送り、戻った提案をグループの順に従来と同じ判定で書く。取消しの後に届いた
  // グループは、取消しの前に終わっていたグループなので、ファイルが同じなら書く（従来の経路で取消し前に書かれる行と同じ）。
  private async runInRunner(
    prepared: PreparedClassify,
    runner: RunnerConfig,
    groups: ClassifyGroup[],
    job: AnalysisJob,
    stale: () => boolean,
    counts: ClassifyCounts,
  ): Promise<'done' | 'failed' | 'cancelled'> {
    if (stale()) {
      return 'cancelled';
    }
    const result = await runClassifyInRunner(
      runner,
      prepared.host,
      groups.map((group) => ({
        knownSide: group.knownSide,
        inputs: group.inputs,
        knownAccountCode: prepared.knownAccountCode,
        candidateAccounts: group.candidateAccounts,
      })),
      job.controller.signal,
    );
    if (result.kind === 'cancelled') {
      if (prepared.fileHash === this.fileHash) {
        for (const partial of result.partial) {
          this.applySuggestions(partial.suggestions, counts);
        }
      }
      return 'cancelled';
    }
    if (result.kind === 'failed') {
      for (const partial of result.partial) {
        if (stale()) {
          return 'cancelled';
        }
        this.applySuggestions(partial.suggestions, counts);
      }
      if (stale()) {
        return 'cancelled';
      }
      return this.setFailed(counts, describeLlmError(result.error));
    }
    for (const suggestions of result.groups) {
      if (stale()) {
        return 'cancelled';
      }
      this.applySuggestions(suggestions, counts);
    }
    if (counts.failure !== '' && runner.engine !== 'apple-ai' && isOffline()) {
      counts.failure = m.common_offline_error();
    }
    return this.setStatus(counts);
  }

  reset(): void {
    if (analysis.isRunning('classify')) {
      analysis.cancel();
    }
    this.invalidateLoad();
    this.clearDraft();
  }

  private clearRegexNotices(): void {
    this.ruleTimeouts = [];
    this.regexUnavailable = false;
    this.invalidRegexPatterns = [];
  }

  private clearDraft(): void {
    this.rows = [];
    this.page = 0;
    this.fileName = '';
    this.fileHash = '';
    this.knownSubAccountId = '';
    this.duplicateNotice = '';
    this.enteredNotice = '';
    this.amountIssues = [];
    this.parserChangedNotice = '';
    this.loadedFormat = null;
    this.missingAccount = null;
    this.missingColumns = [];
    this.error = '';
    this.clearRegexNotices();
  }
}

export const importDraft = new ImportDraft();
registerUnloadCheck(() => importDraft.dirty);
csvFormats.onChange(() => importDraft.handleFormatsChanged());
