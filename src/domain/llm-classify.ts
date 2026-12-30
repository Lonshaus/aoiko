import type { Account, AccountCategory } from '../db/types';
import {
  abortError,
  describeLlmError,
  isAbortError,
  LlmError,
  LlmTimeoutError,
  withTimeLimit,
  type AnswerSchema,
  type LlmAdapter,
} from './llm';
import {
  accountsBlock,
  aiCandidates,
  candidateHint,
  INJECTION_CLAUSE,
  longerThan,
  NO_ACCOUNT,
  normalizeForAi,
  promptBlock,
  type AiCandidate,
} from './llm-prompt';
import { m } from '../paraglide/messages';

export interface ClassifyInput {
  /** 並び順識別。レスポンスとの対応を保証するために必須 */
  ref: string;
  description: string;
  amount: string;
}

export interface ClassifySuggestion {
  ref: string;
  /** 提案された相手科目 code、信頼度が低いか適合なしのとき null */
  accountCode: string | null;
  confidence: 'high' | 'low' | 'none';
  // failed の行では、問い合わせが失敗した理由（画面の文言）。
  reason?: string;
  /** モデル呼び出し自体が失敗した行。「答えたが候補に無かった」とは区別する */
  failed?: boolean;
}
// 在庫運用が無い帳簿では売上原価が成立せず、これらは相手科目になり得ない
const INVENTORY_ACCOUNT_CODES = ['1340', '5010', '5020', '5030'];
// 相手科目候補の絞り込み：事業所得のみ・既知科目を除外・既知側の性質に応じたカテゴリ・在庫運用の有無
export function counterpartCandidates(
  accounts: Account[],
  knownAccountCode: string,
  knownSide: 'debit' | 'credit',
  inventoryLive: boolean,
): Account[] {
  const known = accounts.find((a) => a.code === knownAccountCode);
  const categories = counterpartCategories(known?.category, knownSide);
  return accounts.filter(
    (a) =>
      (a.incomeType ?? 'business') === 'business' &&
      a.code !== knownAccountCode &&
      categories.includes(a.category) &&
      (inventoryLive || !INVENTORY_ACCOUNT_CODES.includes(a.code)),
  );
}
// 負債（未払金等）は借方・貸方どちらも相手科目は費用/資産：貸方＝計上、借方＝取消（戻し）や返済
function counterpartCategories(
  knownCategory: AccountCategory | undefined,
  knownSide: 'debit' | 'credit',
): AccountCategory[] {
  if (knownCategory === 'liability') {
    return ['expense', 'asset'];
  }
  if (knownCategory === 'asset' && knownSide === 'debit') {
    return ['revenue', 'asset'];
  }
  if (knownCategory === 'asset' && knownSide === 'credit') {
    return ['expense', 'asset'];
  }
  return knownSide === 'debit' ? ['revenue', 'asset'] : ['expense', 'asset'];
}
// LLM の提案を自動入力するかどうかの唯一の判定点（実行部からもテストからもここを通す）。
export function shouldFillSuggestion<
  T extends { accountCode: string | null; confidence: 'high' | 'low' | 'none' },
>(s: T): s is T & { accountCode: string; confidence: 'high' | 'low' } {
  return Boolean(s.accountCode) && s.confidence !== 'none';
}

export const CLASSIFY_DESCRIPTION_MAX = 500;
export const CLASSIFY_TIMEOUT_MS = 120_000;
const ROWS_PER_REQUEST = 40;
// 端末内の経路は 1 行ずつ順に処理するので、1 回に渡す行を少なくして制限時間に収める。
const ROWS_PER_DATA_TASK = 10;
const MAX_FAILURES_IN_A_ROW = 2;

interface ClassifyOptions {
  // 質問の組み立てにも送信内容にも使わない。
  knownAccountCode: string;
  knownSide: 'debit' | 'credit';
  /** UI から候補に提示する科目（カテゴリ別に絞り込み済を推奨） */
  candidateAccounts: Account[];
}

export interface ClassifyCallOptions {
  signal?: AbortSignal;
  // 1 回の問い合わせの結果が決まるたびに呼ぶ。取消しや中断の前に終わった分もここで受け取れる。
  onFinished?: (suggestions: ClassifySuggestion[]) => void;
  describeFailure?: (e: unknown) => string;
}

type BatchAnswer = { suggestions: ClassifySuggestion[]; occupied: boolean; timedOut: boolean };
// 1 ファイル分のトランザクションを、何回かの問い合わせに分けて順に分類する。失敗した問い合わせの行は failed にして
// 続け、投げるのは利用者の取消しと、最初の問い合わせで設定の誤りが分かったときだけ。
export async function classifyWithLlm(
  adapter: LlmAdapter,
  inputs: ClassifyInput[],
  options: ClassifyOptions,
  callOptions: ClassifyCallOptions = {},
): Promise<ClassifySuggestion[]> {
  const { signal, onFinished, describeFailure = describeLlmError } = callOptions;
  const candidates = aiCandidates(options.candidateAccounts);
  const byRef = new Map<string, ClassifySuggestion>();
  const finish = (suggestions: ClassifySuggestion[]) => {
    if (suggestions.length === 0) {
      return;
    }
    suggestions.forEach((s) => byRef.set(s.ref, s));
    onFinished?.(suggestions);
  };
  const tooLong = inputs.filter(isTooLongForAi);
  const rows = inputs
    .filter((t) => !isTooLongForAi(t))
    .map((t) => ({
      ref: t.ref,
      description: normalizeForAi(t.description),
      amount: normalizeForAi(t.amount),
    }));
  finish(failedRows(tooLong));
  const size = adapter.runDataTask ? ROWS_PER_DATA_TASK : ROWS_PER_REQUEST;
  let failures = 0;
  for (let start = 0; start < rows.length; start += size) {
    const batch = rows.slice(start, start + size);
    if (signal?.aborted) {
      throw abortError();
    }
    let stop: boolean;
    let reason = '';
    try {
      const answer = await classifyBatch(adapter, batch, candidates, options.knownSide, signal);
      if (signal?.aborted) {
        throw abortError();
      }
      finish(answer.suggestions);
      if (answer.suggestions.some((s) => !s.failed)) {
        failures = 0;
      } else if (!answer.timedOut) {
        failures += 1;
      }
      stop = answer.occupied || failures >= MAX_FAILURES_IN_A_ROW;
      // 残りの行を送らずに終える場合も、同じ理由を残す。
      reason = answer.occupied
        ? m.error_llm_unfinished()
        : (answer.suggestions.find((s) => s.failed)?.reason ?? '');
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) {
        throw abortError();
      }
      const unusable = hitsEveryRequest(e);
      if (unusable && start === 0) {
        throw e;
      }
      reason = describeFailure(e);
      finish(failedRows(batch, reason));
      if (!(e instanceof LlmTimeoutError)) {
        failures += 1;
      }
      const occupied = e instanceof LlmError && e.kind === 'occupied';
      stop = unusable || occupied || failures >= MAX_FAILURES_IN_A_ROW;
    }
    if (stop) {
      finish(failedRows(rows.slice(start + size), reason));
      break;
    }
  }
  return inputs.flatMap((t) => byRef.get(t.ref) ?? []);
}

export function isTooLongForAi(input: Pick<ClassifyInput, 'description'>): boolean {
  return longerThan(input.description, CLASSIFY_DESCRIPTION_MAX);
}

function failedRows(rows: readonly ClassifyInput[], reason = ''): ClassifySuggestion[] {
  return rows.map((t) => ({
    ref: t.ref,
    accountCode: null,
    confidence: 'none',
    ...(reason === '' ? {} : { reason }),
    failed: true,
  }));
}

function hitsEveryRequest(e: unknown): boolean {
  return (
    e instanceof LlmError &&
    (e.kind === 'unusable' || e.status === 401 || e.status === 403 || e.status === 404)
  );
}

async function classifyBatch(
  adapter: LlmAdapter,
  rows: ClassifyInput[],
  candidates: AiCandidate[],
  knownSide: ClassifyOptions['knownSide'],
  signal: AbortSignal | undefined,
): Promise<BatchAnswer> {
  const allowed = new Set(candidates.map((c) => c.code));
  if (adapter.runDataTask) {
    // 端末内の経路では時間の管理もモデルの占有もネイティブ側が受け持つ。
    const raw = await adapter.runDataTask(
      'classify',
      buildClassifyData(rows, candidates, knownSide),
      signal ? { signal } : undefined,
    );
    const limit = typeof raw === 'object' && raw !== null && 'limit' in raw ? raw.limit : undefined;
    // 端末内の経路は行ごとの失敗に理由を付けないので、ここで付ける。
    const reason =
      limit === 'running'
        ? m.error_llm_unfinished()
        : limit === 'ended'
          ? m.error_apple_ai_run_5()
          : m.error_apple_ai_run_3();
    return {
      suggestions: parseResponse(raw, rows, allowed).map((s) => (s.failed ? { ...s, reason } : s)),
      occupied: limit === 'running',
      timedOut: limit === 'ended',
    };
  }
  const raw = await withTimeLimit(CLASSIFY_TIMEOUT_MS, signal, (call) =>
    adapter.generateJson(buildPrompt(rows, candidates, knownSide), undefined, {
      ...call,
      answerSchema: classifyAnswerSchema([...allowed, NO_ACCOUNT]),
    }),
  );
  return { suggestions: parseResponse(raw, rows, allowed), occupied: false, timedOut: false };
}
// 端末内の経路に渡すデータ。指示はネイティブ側に固定で埋め込まれている。
function buildClassifyData(
  rows: ClassifyInput[],
  candidates: AiCandidate[],
  knownSide: ClassifyOptions['knownSide'],
) {
  return {
    knownSide,
    candidates: candidates.map((c) => ({
      code: c.code,
      name: c.name,
      category: c.category,
      ...candidateHint(c),
    })),
    transactions: rows,
  };
}

export const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    classifications: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          accountCode: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'low', 'none'] },
          reason: { type: 'string' },
        },
        required: ['ref', 'accountCode', 'confidence'],
      },
    },
  },
  required: ['classifications'],
} as const;

function classifyAnswerSchema(codes: readonly string[]): AnswerSchema {
  const { classifications } = CLASSIFY_SCHEMA.properties;
  return {
    ...CLASSIFY_SCHEMA,
    properties: {
      classifications: {
        ...classifications,
        items: {
          ...classifications.items,
          properties: {
            ...classifications.items.properties,
            accountCode: { type: 'string', enum: codes },
          },
        },
      },
    },
  };
}
// 借方・貸方の言葉を使わず、お金の動きを尋ねる。
function questionFor(
  candidates: readonly AiCandidate[],
  knownSide: ClassifyOptions['knownSide'],
): string[] {
  const has = (category: AccountCategory) => candidates.some((c) => c.category === category);
  const transfer = has('asset')
    ? ['自分の口座や現金の間の移動なら、その移動に当たる科目を選んでください。']
    : [];
  if (has('revenue')) {
    return ['お金を受け取った取引です。お金は何によって受け取りましたか。', ...transfer];
  }
  if (has('expense')) {
    return knownSide === 'debit'
      ? ['お金が戻ってきた取引です。どの支払いに対する返金ですか。', ...transfer]
      : ['お金を支払った取引です。お金は何に使われましたか。', ...transfer];
  }
  return ['これはどの資金移動ですか。'];
}

export function buildPrompt(
  rows: readonly ClassifyInput[],
  candidates: readonly AiCandidate[],
  knownSide: ClassifyOptions['knownSide'],
): string {
  return [
    `あなたは日本の個人事業主の経理を手伝う分類補助 AI です。`,
    ...questionFor(candidates, knownSide),
    `行ごとに、下の一覧から最も当てはまる科目を 1 つ選んでください。一覧の説明と例を手がかりにしてください。`,
    ``,
    `科目の一覧（1 行に 1 件の JSON）：`,
    accountsBlock(candidates),
    ``,
    `分類する行（1 行に 1 件の JSON）：`,
    promptBlock('rows', rows),
    ``,
    `守ること：`,
    `- ref は行の ref をそのまま書く。`,
    `- accountCode は一覧の code だけを使う。一覧に無い code や自作の code を書かない。`,
    `- 一覧に当てはまる科目が無い、または判別できない行は、accountCode を "${NO_ACCOUNT}"、confidence を "none" にする。`,
    `- confidence は確度で、"high" / "low" / "none" のいずれか。`,
    `- reason は 30 字以内の簡潔な日本語。`,
    `- ${INJECTION_CLAUSE}`,
    ``,
    `返答は { "classifications": [{ "ref": "…", "accountCode": "…", "confidence": "…", "reason": "…" }] } の形の JSON だけにし、ほかの文章を書かないこと。`,
  ].join('\n');
}

function parseResponse(
  raw: unknown,
  inputs: ClassifyInput[],
  allowed: ReadonlySet<string>,
): ClassifySuggestion[] {
  if (!raw || typeof raw !== 'object' || !('classifications' in raw)) {
    throw new LlmError(m.error_classify_response_shape());
  }
  const list = (raw as { classifications: unknown }).classifications;
  if (!Array.isArray(list)) {
    throw new LlmError(m.error_classify_not_array());
  }

  const byRef = new Map<string, ClassifySuggestion>();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const r = raw as Record<string, unknown>;
    const ref = typeof r.ref === 'string' ? r.ref : null;
    if (!ref) {
      continue;
    }
    // status は端末内経路（ネイティブ側）だけが送る。無い場合は従来どおり accountCode/confidence だけで判定する
    const failed = r.status === 'failed';
    // failed は payload の accountCode/confidence がどうであれ none 扱いにする。auto-fill を必ず塞ぐため
    const accountCode =
      !failed && typeof r.accountCode === 'string' && allowed.has(r.accountCode)
        ? r.accountCode
        : null;
    let confidence: ClassifySuggestion['confidence'] = 'none';
    if (!failed && r.confidence === 'high' && accountCode) {
      confidence = 'high';
    } else if (!failed && r.confidence === 'low' && accountCode) {
      confidence = 'low';
    }
    const result: ClassifySuggestion = {
      ref,
      accountCode,
      confidence,
    };
    if (failed) {
      result.failed = true;
    } else if (typeof r.reason === 'string' && r.reason.length > 0) {
      result.reason = r.reason;
    }
    byRef.set(ref, result);
  }
  // 入力順に並べて返す。レスポンスに含まれない ref は confidence 'none' で補完
  return inputs.map(
    (t) =>
      byRef.get(t.ref) ?? {
        ref: t.ref,
        accountCode: null,
        confidence: 'none' as const,
      },
  );
}
