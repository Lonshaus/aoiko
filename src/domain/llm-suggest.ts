import type { Account } from '../db/types';
import { CLOSING_ONLY_ACCOUNT_CODES } from '../tax-schema/2026/account-descriptions';
import { withTimeLimit, type AnswerSchema, type LlmAdapter } from './llm';
import {
  accountsBlock,
  aiCandidates,
  candidateHint,
  INJECTION_CLAUSE,
  longerThan,
  normalizeForAi,
  promptBlock,
  type AiCandidate,
} from './llm-prompt';
// 簡易入力の「AI に候補を聞く」。渡すのは入力した内容・支出か収入か・科目の候補だけ。
export const SUGGEST_DESCRIPTION_MAX = 200;
export const SUGGEST_MAX = 3;
export const SUGGEST_TIMEOUT_MS = 60_000;

export type SuggestKind = 'expense' | 'income';

export interface SuggestRequest {
  readonly description: string;
  readonly kind: SuggestKind;
  readonly candidates: readonly AiCandidate[];
}

export function suggestCandidates(
  accounts: readonly Account[],
  kind: SuggestKind,
  realEstate: boolean,
): Account[] {
  const category = kind === 'expense' ? 'expense' : 'revenue';
  return accounts.filter(
    (a) =>
      a.category === category &&
      a.isActive !== false &&
      !CLOSING_ONLY_ACCOUNT_CODES.has(a.code) &&
      (realEstate || a.incomeType !== 'realEstate'),
  );
}
// 長すぎる内容は切らずに断る（null）。
export function buildSuggestRequest(
  text: string,
  kind: SuggestKind,
  accounts: readonly Account[],
): SuggestRequest | null {
  const description = normalizeForAi(text).trim();
  if (longerThan(description, SUGGEST_DESCRIPTION_MAX)) {
    return null;
  }
  return Object.freeze({ description, kind, candidates: Object.freeze(aiCandidates(accounts)) });
}

export function buildSuggestPrompt(request: SuggestRequest): string {
  return [
    `あなたは日本の個人事業主の経理を手伝う分類補助 AI です。`,
    request.kind === 'expense'
      ? `次の支出は、何に使ったお金ですか。`
      : `次の収入は、何によって受け取ったお金ですか。`,
    `下の一覧から当てはまる科目を、可能性の高い順に ${SUGGEST_MAX} つまで選んでください。一覧の説明と例を手がかりにしてください。`,
    ``,
    `科目の一覧（1 行に 1 件の JSON）：`,
    accountsBlock(request.candidates),
    ``,
    `分類する内容（JSON）：`,
    promptBlock('item', [{ 摘要: request.description }]),
    ``,
    `守ること：`,
    `- 一覧の code だけを使う。一覧に無い code や自作の code を書かない。`,
    `- 当てはまる科目が無ければ、空の配列にする。`,
    `- ${INJECTION_CLAUSE}`,
    ``,
    `返答は { "accounts": ["code", …] } の形の JSON だけにし、ほかの文章を書かないこと。`,
  ].join('\n');
}

function suggestAnswerSchema(request: SuggestRequest): AnswerSchema {
  return {
    type: 'object',
    properties: {
      accounts: {
        type: 'array',
        maxItems: SUGGEST_MAX,
        items: { type: 'string', enum: request.candidates.map((c) => c.code) },
      },
    },
    required: ['accounts'],
  };
}
// 送った候補にある科目コードだけを、重なりを除いて残す。それ以外の答えは捨てる。
export function suggestedCodes(raw: unknown, request: SuggestRequest): string[] {
  const list = typeof raw === 'object' && raw !== null && 'accounts' in raw ? raw.accounts : null;
  if (!Array.isArray(list)) {
    return [];
  }
  const allowed = new Set(request.candidates.map((c) => c.code));
  const codes = list.filter((v): v is string => typeof v === 'string' && allowed.has(v));
  return [...new Set(codes)].slice(0, SUGGEST_MAX);
}
// 1 回の呼び出しで 1 件だけ送る。失敗しても送り直さない。
export async function suggestAccounts(
  adapter: LlmAdapter,
  request: SuggestRequest,
  signal: AbortSignal,
): Promise<string[]> {
  const { description, kind, candidates } = request;
  if (adapter.runDataTask) {
    const data = {
      kind,
      description,
      candidates: candidates.map((c) => ({
        code: c.code,
        name: c.name,
        category: c.category,
        ...candidateHint(c),
      })),
    };
    return suggestedCodes(await adapter.runDataTask('suggest', data, { signal }), request);
  }
  const raw = await withTimeLimit(SUGGEST_TIMEOUT_MS, signal, (call) =>
    adapter.generateJson(buildSuggestPrompt(request), undefined, {
      ...call,
      answerSchema: suggestAnswerSchema(request),
    }),
  );
  return suggestedCodes(raw, request);
}
