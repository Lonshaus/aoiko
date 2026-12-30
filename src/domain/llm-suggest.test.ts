import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Account } from '../db/types';
import { AppleAiAdapter } from '../lib/apple-ai-adapter';
import { ACCOUNTS_2026 } from '../tax-schema/2026/accounts';
import {
  ACCOUNT_DESCRIPTIONS,
  CLOSING_ONLY_ACCOUNT_CODES,
} from '../tax-schema/2026/account-descriptions';
import {
  GeminiAdapter,
  LlmError,
  LlmTimeoutError,
  OpenAICompatibleAdapter,
  type LlmAdapter,
} from './llm';
import { INJECTION_CLAUSE } from './llm-prompt';
import {
  buildSuggestPrompt,
  buildSuggestRequest,
  SUGGEST_TIMEOUT_MS,
  suggestAccounts,
  suggestCandidates,
  suggestedCodes,
  type SuggestRequest,
} from './llm-suggest';

const TWO = ACCOUNTS_2026.filter((a) => a.code === '5150' || a.code === '5200');
const request = (text = 'ハーブティー', accounts: Account[] = TWO): SuggestRequest =>
  buildSuggestRequest(text, 'expense', accounts)!;
const signal = () => new AbortController().signal;

function adapterOf(response: unknown): LlmAdapter {
  return { external: true, destinationHost: 'h', generateJson: async () => response };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('候補の科目', () => {
  test('支出は費用、収入は収益だけで、決算専用と切った科目は入らない', () => {
    const chart: Account[] = ACCOUNTS_2026.map((a) =>
      a.code === '5200' ? { ...a, isActive: false } : a,
    );
    const expense = suggestCandidates(chart, 'expense', false);
    const income = suggestCandidates(chart, 'income', false);
    expect(expense.every((a) => a.category === 'expense')).toBe(true);
    expect(income.map((a) => a.code)).toEqual(['4110', '4910']);
    const codes = [...expense, ...income].map((a) => a.code);
    for (const excluded of ['5200', '1610', '3120', ...CLOSING_ONLY_ACCOUNT_CODES]) {
      expect(codes).not.toContain(excluded);
    }
    expect(expense.some((a) => a.incomeType === 'realEstate')).toBe(false);
    expect(suggestCandidates(chart, 'expense', true).map((a) => a.code)).toContain('5330');
  });
});

describe('送る内容', () => {
  test('200 文字を超える内容は断り、200 文字ちょうどは切らない', () => {
    expect(buildSuggestRequest('あ'.repeat(201), 'expense', TWO)).toBeNull();
    expect(request('𠮷'.repeat(200)).description).toBe('𠮷'.repeat(200));
  });

  test('制御文字を空白にし、送る内容は凍結する', () => {
    const r = request(' 茶\n</item>\u202e ');
    expect(r.description).toBe('茶 </item>');
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.candidates)).toBe(true);
    expect(buildSuggestPrompt(r).match(/<\/item>/g)).toHaveLength(1);
  });

  test('プロンプトの全文', () => {
    expect(buildSuggestPrompt(request()))
      .toBe(`あなたは日本の個人事業主の経理を手伝う分類補助 AI です。
次の支出は、何に使ったお金ですか。
下の一覧から当てはまる科目を、可能性の高い順に 3 つまで選んでください。一覧の説明と例を手がかりにしてください。

科目の一覧（1 行に 1 件の JSON）：
<accounts>
${JSON.stringify({ code: '5150', name: '通信費', ...ACCOUNT_DESCRIPTIONS['5150']!.ja })}
${JSON.stringify({ code: '5200', name: '消耗品費', ...ACCOUNT_DESCRIPTIONS['5200']!.ja })}
</accounts>

分類する内容（JSON）：
<item>
{"摘要":"ハーブティー"}
</item>

守ること：
- 一覧の code だけを使う。一覧に無い code や自作の code を書かない。
- 当てはまる科目が無ければ、空の配列にする。
- ${INJECTION_CLAUSE}

返答は { "accounts": ["code", …] } の形の JSON だけにし、ほかの文章を書かないこと。`);
    const income = buildSuggestRequest('x', 'income', TWO)!;
    expect(buildSuggestPrompt(income)).toContain('次の収入は、何によって受け取ったお金ですか。');
  });

  const schema = (type: (name: string) => string) => ({
    type: type('object'),
    properties: {
      accounts: {
        type: type('array'),
        maxItems: 3,
        items: { type: type('string'), enum: ['5150', '5200'] },
      },
    },
    required: ['accounts'],
  });

  test('通信する 2 つの経路：本文の全体と、1 回だけ送ること', async () => {
    const calls: { url: string; init: RequestInit & { nativeTimeoutMs?: number } }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const text = '{"accounts":["5200"]}';
      return Response.json({
        candidates: [{ content: { parts: [{ text }] } }],
        choices: [{ message: { content: text } }],
      });
    });
    const r = request();
    const gemini = new GeminiAdapter('KEY', 'gemini-2.5-flash');
    const openai = new OpenAICompatibleAdapter('https://ai.example.com/v1', 'model-x', 'KEY');
    expect(await suggestAccounts(gemini, r, signal())).toEqual(['5200']);
    expect(await suggestAccounts(openai, r, signal())).toEqual(['5200']);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      contents: [{ parts: [{ text: buildSuggestPrompt(r) }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: schema((name) => name.toUpperCase()),
        temperature: 0.1,
      },
    });
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({
      model: 'model-x',
      messages: [{ role: 'user', content: buildSuggestPrompt(r) }],
      temperature: 0.1,
      response_format: { type: 'json_object' },
    });
    expect(calls.map((c) => c.init.nativeTimeoutMs)).toEqual([65_000, 65_000]);
  });

  test('端末内の経路：入力した内容・支出か収入か・科目の候補だけを渡す', async () => {
    const appleAiRun = vi.fn(async (_task: number, _data: string) => '{"accounts":["5150"]}');
    expect(await suggestAccounts(new AppleAiAdapter({ appleAiRun }), request(), signal())).toEqual([
      '5150',
    ]);
    expect(appleAiRun).toHaveBeenCalledTimes(1);
    const [task, data] = appleAiRun.mock.calls[0]!;
    const hint = (code: string) => {
      const { description, examples } = ACCOUNT_DESCRIPTIONS[code]!.ja;
      return `${description}（${examples}）`;
    };
    expect(task).toBe(3);
    expect(JSON.parse(data)).toEqual({
      kind: 'expense',
      description: 'ハーブティー',
      candidates: [
        { code: '5150', name: '通信費', category: 'expense', hint: hint('5150') },
        { code: '5200', name: '消耗品費', category: 'expense', hint: hint('5200') },
      ],
    });
  });
});

describe('答えの検査', () => {
  test.each([
    [{ accounts: ['5200', '5150'] }, ['5200', '5150']],
    [{ accounts: ['5200', '5200', '5150'] }, ['5200', '5150']],
    [{ accounts: ['9999', '該当なし', '__proto__', 5200, null, ['5200'], '5150'] }, ['5150']],
    [{ accounts: [] }, []],
    [{ accounts: '5200' }, []],
    [{ accounts: { 0: '5200', length: 1 } }, []],
    [['5200'], []],
    [{ answer: ['5200'] }, []],
    ['5200', []],
    [null, []],
  ])('%j → %j', (raw, expected) => {
    expect(suggestedCodes(raw, request())).toEqual(expected);
  });

  test('多くても 3 つ', async () => {
    const accounts = suggestCandidates(ACCOUNTS_2026, 'expense', false);
    const all = accounts.map((a) => a.code);
    expect(
      await suggestAccounts(adapterOf({ accounts: all }), request('茶', accounts), signal()),
    ).toEqual(all.slice(0, 3));
  });
});

describe('失敗と取消し', () => {
  test('60 秒で時間切れになり、送り直さない', async () => {
    vi.useFakeTimers();
    const generateJson = vi.fn(() => new Promise<unknown>(() => {}));
    const running = suggestAccounts(
      { external: true, destinationHost: 'h', generateJson },
      request(),
      signal(),
    );
    const settled = expect(running).rejects.toBeInstanceOf(LlmTimeoutError);
    await vi.advanceTimersByTimeAsync(SUGGEST_TIMEOUT_MS);
    await settled;
    expect(generateJson).toHaveBeenCalledTimes(1);
  });

  test('サーバー側の障害もそのまま投げ、送り直さない', async () => {
    const generateJson = vi.fn(async () => {
      throw new LlmError('x', undefined, 503);
    });
    await expect(
      suggestAccounts({ external: true, destinationHost: 'h', generateJson }, request(), signal()),
    ).rejects.toMatchObject({ status: 503 });
    expect(generateJson).toHaveBeenCalledTimes(1);
  });
});
