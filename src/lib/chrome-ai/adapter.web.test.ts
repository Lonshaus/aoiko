import { describe, expect, test, vi } from 'vitest';
import { buildPrompt, classifyWithLlm } from '../../domain/llm-classify';
import { aiCandidates } from '../../domain/llm-prompt';
import { buildSuggestPrompt, buildSuggestRequest, suggestAccounts } from '../../domain/llm-suggest';
import { ACCOUNTS_2026 } from '../../tax-schema/2026/accounts';
import { ChromeAiAdapter, type ChromeAiPurpose } from './adapter';
import type { ChromeAiSession } from './availability';
import { CLASSIFY_SCHEMA } from './classify-schema';
import { ORDER_SCHEMA } from './order-schema';
import { RECEIPT_SCHEMA } from './receipt-schema';

function stubSession(overrides: Partial<ChromeAiSession> = {}): ChromeAiSession {
  return {
    contextWindow: 1000,
    measureContextUsage: async () => 0,
    prompt: async () => '{}',
    destroy: vi.fn(),
    ...overrides,
  };
}

describe('ChromeAiAdapter.generateJson', () => {
  test('コンテキストウィンドウを超える見込みなら prompt を呼ばずに投げる', async () => {
    const prompt = vi.fn(async () => '{}');
    const session = stubSession({
      contextWindow: 100,
      measureContextUsage: async () => 100,
      prompt,
    });
    const adapter = new ChromeAiAdapter('ocr', async () => session);
    await expect(adapter.generateJson('p')).rejects.toThrow();
    expect(prompt).not.toHaveBeenCalled();
  });

  test('収まる見込みなら prompt を 1 回だけ呼ぶ', async () => {
    const prompt = vi.fn(async () => '{}');
    const session = stubSession({
      contextWindow: 100,
      measureContextUsage: async () => 99,
      prompt,
    });
    const adapter = new ChromeAiAdapter('ocr', async () => session);
    await adapter.generateJson('p');
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  const cases: [ChromeAiPurpose, unknown][] = [
    ['ocr', RECEIPT_SCHEMA],
    ['classify', CLASSIFY_SCHEMA],
    ['order', ORDER_SCHEMA],
  ];
  for (const [purpose, schema] of cases) {
    test(`用途 ${purpose} は対応する schema を渡す（他用途の schema とは別物）`, async () => {
      const prompt = vi.fn(
        async (_input?: unknown, _options?: { responseConstraint?: unknown }) => '{}',
      );
      const session = stubSession({ prompt });
      const adapter = new ChromeAiAdapter(purpose, async () => session);
      await adapter.generateJson('p');
      const options = prompt.mock.calls[0]?.[1] as { responseConstraint?: unknown };
      expect(options.responseConstraint).toBe(schema);
      for (const [otherPurpose, otherSchema] of cases) {
        if (otherPurpose !== purpose) {
          expect(options.responseConstraint).not.toBe(otherSchema);
        }
      }
    });
  }

  test('応答を JSON.parse して返す', async () => {
    const session = stubSession({ prompt: async () => '{"a":1}' });
    const adapter = new ChromeAiAdapter('order', async () => session);
    await expect(adapter.generateJson('p')).resolves.toEqual({ a: 1 });
  });

  test('使い終わったら session を破棄する', async () => {
    const destroy = vi.fn();
    const session = stubSession({ destroy });
    const adapter = new ChromeAiAdapter('order', async () => session);
    await adapter.generateJson('p');
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

describe('ChromeAiAdapter の signal', () => {
  test('signal を session.prompt の options へ渡す', async () => {
    const prompt = vi.fn(
      async (_input?: unknown, _options?: { responseConstraint?: unknown; signal?: AbortSignal }) =>
        '{}',
    );
    const adapter = new ChromeAiAdapter('order', async () => stubSession({ prompt }));
    const controller = new AbortController();
    await adapter.generateJson('p', undefined, { signal: controller.signal });
    expect(prompt.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  test('signal が無ければ options に signal を含めない', async () => {
    const prompt = vi.fn(async (_input?: unknown, _options?: object) => '{}');
    const adapter = new ChromeAiAdapter('order', async () => stubSession({ prompt }));
    await adapter.generateJson('p');
    expect(prompt.mock.calls[0]?.[1]).not.toHaveProperty('signal');
  });

  test('prompt が AbortError で拒否されたらそのまま伝え、session を破棄する', async () => {
    const destroy = vi.fn();
    const session = stubSession({
      destroy,
      prompt: async () => {
        throw new DOMException('aborted', 'AbortError');
      },
    });
    const adapter = new ChromeAiAdapter('order', async () => session);
    await expect(
      adapter.generateJson('p', undefined, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  test('中止済みなら prompt を呼ばずに拒否する', async () => {
    const prompt = vi.fn(async () => '{}');
    const adapter = new ChromeAiAdapter('order', async () => stubSession({ prompt }));
    const controller = new AbortController();
    controller.abort();
    await expect(
      adapter.generateJson('p', undefined, { signal: controller.signal }),
    ).rejects.toBeDefined();
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe('分類と科目の候補で渡す内容', () => {
  const accounts = ACCOUNTS_2026.filter((a) => a.code === '5150' || a.code === '5200');
  function record(answer: unknown) {
    const calls: { input: unknown; options: { responseConstraint?: unknown } }[] = [];
    const session = stubSession({
      prompt: async (input: unknown, options?: { responseConstraint?: unknown }) => {
        calls.push({ input, options: options ?? {} });
        return JSON.stringify(answer);
      },
    });
    return { calls, adapter: new ChromeAiAdapter('classify', async () => session) };
  }
  const message = (text: string) => [{ role: 'user', content: [{ type: 'text', value: text }] }];

  test('分類：プロンプトだけを渡し、科目コードは候補からしか選べない', async () => {
    const { calls, adapter } = record({
      classifications: [{ ref: '0', accountCode: '5200', confidence: 'high' }],
    });
    const rows = [{ ref: '0', description: '文具店', amount: '100' }];
    const options = {
      knownAccountCode: '1130',
      knownSide: 'credit' as const,
      candidateAccounts: accounts,
    };
    const result = await classifyWithLlm(adapter, rows, options);
    expect(result[0]?.accountCode).toBe('5200');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toEqual(message(buildPrompt(rows, aiCandidates(accounts), 'credit')));
    expect(calls[0]?.options.responseConstraint).toMatchObject({
      properties: {
        classifications: {
          items: {
            properties: { accountCode: { type: 'string', enum: ['5150', '5200', '該当なし'] } },
          },
        },
      },
    });
  });

  test('科目の候補：入力した内容・支出か収入か・科目の候補だけを渡す', async () => {
    const { calls, adapter } = record({ accounts: ['5200', '5150', '5200'] });
    const request = buildSuggestRequest('ハーブティー', 'expense', accounts)!;
    const codes = await suggestAccounts(adapter, request, new AbortController().signal);
    expect(codes).toEqual(['5200', '5150']);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toEqual(message(buildSuggestPrompt(request)));
    expect(calls[0]?.options.responseConstraint).toEqual({
      type: 'object',
      properties: {
        accounts: {
          type: 'array',
          maxItems: 3,
          items: { type: 'string', enum: ['5150', '5200'] },
        },
      },
      required: ['accounts'],
    });
  });
});
