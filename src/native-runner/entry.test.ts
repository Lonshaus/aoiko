import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { m } from '../paraglide/messages';
import type { AoikoHost, HostReply } from './shims';
// entry.ts は読み込んだ時点で fetch とタイマーを aoikoHost 経由へ差し替える。タイマーはテストの
// 進行に要るので読み込み後に戻し、fetch だけ差し替えたままにする（解析の通信が aoikoHost だけを通ることを見る）。
type Runner = { run(spec: string): Promise<string>; abort(): void };

const requests: {
  request: { url: string; method: string; headers: [string, string][] };
  body: string | undefined;
}[] = [];
const progress: [number, number][] = [];
// false を返すと、ネイティブ側が取消しを求めている扱いになる。
let progressAnswer: (done: number, total: number) => boolean | void = () => {};
// tesseract-wasm の代わり。getText は callbacks の値を順に回呼へ渡す。
const fakeOcr = vi.hoisted(() => ({ callbacks: [] as number[], calls: 0, destroyed: 0 }));
vi.mock('tesseract-wasm', () => ({
  supportsFastBuild: () => true,
  createOCREngine: async () => ({
    loadModel: () => {},
    loadImage: () => {},
    getText: (onProgress?: (progress: number) => void) => {
      for (const value of fakeOcr.callbacks) {
        fakeOcr.calls += 1;
        onProgress?.(value);
      }
      return '';
    },
    destroy: () => {
      fakeOcr.destroyed += 1;
    },
  }),
}));
let answer: (call: number, body: string | undefined) => Promise<HostReply> = async () => ok({});
let runner: Runner;
const originalTimers = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
const originalFetch = globalThis.fetch;

function ok(content: unknown): HostReply {
  return {
    meta: JSON.stringify({ status: 200, statusText: 'OK', headers: [] }),
    body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }),
  };
}

function status(code: number, body: string): HostReply {
  return { meta: JSON.stringify({ status: code, statusText: '', headers: [] }), body };
}

const host: AoikoHost = {
  async fetch(request, body) {
    requests.push({ request: JSON.parse(request), body });
    return answer(requests.length, body);
  },
  setTimeout: () => 0,
  clearTimeout: () => {},
  progress: (done, total) => {
    progress.push([done, total]);
    return progressAnswer(done, total);
  },
  appleAiAvailability: () => Promise.resolve(4),
  appleAiExtract: () => Promise.reject(4),
  appleAiRun: () => Promise.reject(4),
  recognizeText: () => Promise.reject('failed'),
  decodeImage: () => Promise.reject(new Error('no image')),
  assetBuffer: () => {
    throw new Error('no asset');
  },
};

beforeAll(async () => {
  (globalThis as unknown as { aoikoHost: AoikoHost }).aoikoHost = host;
  await import('./entry');
  globalThis.setTimeout = originalTimers.setTimeout;
  globalThis.clearTimeout = originalTimers.clearTimeout;
  runner = (globalThis as unknown as { aoikoRunner: Runner }).aoikoRunner;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

beforeEach(() => {
  requests.length = 0;
  progress.length = 0;
  progressAnswer = () => {};
  answer = async () => ok({});
  fakeOcr.callbacks = [];
  fakeOcr.calls = 0;
  fakeOcr.destroyed = 0;
});

const BASE = 'http://127.0.0.1:41741/v1';
const CANDIDATES = [{ code: '5200', name: '消耗品費', category: 'expense' }];

function spec(kind: string, input: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    job: 'j-1',
    kind,
    engine: 'openai-compatible',
    locale: 'ja',
    notify: false,
    adapter: { model: 'qwen', apiKey: 'sk', baseUrl: BASE },
    input,
    ...extra,
  });
}

function group(side: 'debit' | 'credit', ref: string) {
  return {
    knownSide: side,
    inputs: [{ ref, description: `d${ref}`, amount: '100' }],
    options: { knownAccountCode: '1130', knownSide: side, candidateAccounts: CANDIDATES },
  };
}

async function run(value: string): Promise<Record<string, unknown>> {
  return JSON.parse(await runner.run(value)) as Record<string, unknown>;
}

describe('種類ごとの振り分け', () => {
  test('receipt は画像を 1 回送り、抽出結果を返す', async () => {
    answer = async () =>
      ok({ date: '2026-10-01', vendorName: 'v', totalAmount: '1,000', items: [] });
    const out = await run(spec('receipt', { image: { base64: 'AA==', mimeType: 'image/png' } }));
    expect(out).toEqual({
      outcome: 'done',
      result: { date: '2026-10-01', vendorName: 'v', totalAmount: '1000', items: [] },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.request.url).toBe(`${BASE}/chat/completions`);
    expect(requests[0]?.body).toContain('data:image/png;base64,AA==');
    expect(progress).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });

  test('order は貼り付けた本文を送る', async () => {
    answer = async () =>
      ok({ date: '', vendor: 'S', items: [{ description: 'a', amount: '1' }], totalAmount: '1' });
    const out = await run(spec('order', { text: '本文 X' }));
    expect(out.outcome).toBe('done');
    expect(requests[0]?.body).toContain('本文 X');
  });

  test('classify はグループごとに 1 回ずつ送り、グループの順に提案を返す', async () => {
    answer = async (_call, body) =>
      ok({
        classifications: [
          {
            ref: body?.includes('d0') ? '0' : '1',
            accountCode: '5200',
            confidence: 'high',
          },
        ],
      });
    const out = await run(
      spec('classify', { groups: [group('credit', '0'), group('debit', '1')] }),
    );
    expect(requests).toHaveLength(2);
    expect(out).toEqual({
      outcome: 'done',
      result: {
        suggestions: [
          [{ ref: '0', accountCode: '5200', confidence: 'high' }],
          [{ ref: '1', accountCode: '5200', confidence: 'high' }],
        ],
      },
    });
    expect(progress).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
  });

  test('gemini は固定の宛先へ鍵付きで送る', async () => {
    answer = async () => ({
      meta: JSON.stringify({ status: 200, headers: [] }),
      body: JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"totalAmount":"5","items":[]}' }] } }],
      }),
    });
    const out = await run(
      spec(
        'receipt',
        { image: { base64: 'AA==', mimeType: 'image/png' } },
        { engine: 'gemini', adapter: { model: 'gemini-2.5-flash', apiKey: 'AIza k' } },
      ),
    );
    expect(out.outcome).toBe('done');
    expect(requests[0]?.request.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=AIza%20k',
    );
  });
});

describe('失敗のコード', () => {
  test('HTTP エラーは llm（status 付き）', async () => {
    answer = async () => status(429, 'slow');
    expect(await run(spec('order', { text: 'x' }))).toEqual({
      outcome: 'failed',
      error: { code: 'llm', message: 'LLM API エラー 429: slow', status: 429 },
    });
  });

  test('形の違う応答は llm（status 無し）で、ジョブの言語の文言', async () => {
    answer = async () => status(200, '{}');
    const ja = await run(spec('order', { text: 'x' }));
    const en = await run(spec('order', { text: 'x' }, { locale: 'en' }));
    expect(ja).toEqual({
      outcome: 'failed',
      error: { code: 'llm', message: m.error_llm_response_shape({}, { locale: 'ja' }) },
    });
    expect(en).toEqual({
      outcome: 'failed',
      error: { code: 'llm', message: m.error_llm_response_shape({}, { locale: 'en' }) },
    });
    expect(ja).not.toEqual(en);
  });

  test('aoikoHost の通信失敗は connection（文字列を持たない）', async () => {
    answer = async () => {
      throw new Error('detail');
    };
    expect(await run(spec('order', { text: 'x' }))).toEqual({
      outcome: 'failed',
      error: { code: 'connection' },
    });
  });

  test('読めない仕様は error', async () => {
    const out = await run('{not json');
    expect(out.outcome).toBe('failed');
    expect((out.error as { code: string }).code).toBe('error');
  });

  test('分類の途中で設定の誤りが分かると終わったグループを partial に残し、分類以外は partial を持たない', async () => {
    answer = async (call) =>
      call === 1
        ? ok({ classifications: [{ ref: '0', accountCode: '5200', confidence: 'high' }] })
        : status(401, 'down');
    const out = await run(
      spec('classify', { groups: [group('credit', '0'), group('debit', '1')] }),
    );
    expect(out).toEqual({
      outcome: 'failed',
      error: { code: 'llm', message: 'LLM API エラー 401: down', status: 401 },
      partial: [{ group: 0, suggestions: [{ ref: '0', accountCode: '5200', confidence: 'high' }] }],
    });
    answer = async () => status(500, 'down');
    expect(await run(spec('order', { text: 'x' }))).not.toHaveProperty('partial');
  });

  test('分類の通信の失敗とサーバー側の障害は、その行を failed にして理由を付ける', async () => {
    answer = async (call) => {
      if (call === 1) {
        throw new Error('detail');
      }
      return status(500, 'down');
    };
    const out = await run(
      spec('classify', { groups: [group('credit', '0'), group('debit', '1')] }),
    );
    const failed = { accountCode: null, confidence: 'none', failed: true };
    expect(out).toEqual({
      outcome: 'done',
      result: {
        suggestions: [
          [
            {
              ref: '0',
              ...failed,
              reason:
                '127.0.0.1:41741 への接続に失敗しました（ローカル LLM サーバ起動・CORS 設定を確認）',
            },
          ],
          [
            {
              ref: '1',
              ...failed,
              reason: m.llm_error_server({ status: 500, detail: 'LLM API エラー 500: down' }),
            },
          ],
        ],
      },
    });
  });
});

describe('取消し', () => {
  test('abort は待っている通信を抜けさせ、cancelled で返す', async () => {
    answer = () => new Promise<HostReply>(() => {});
    const running = runner.run(spec('order', { text: 'x' }));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    runner.abort();
    expect(JSON.parse(await running)).toEqual({ outcome: 'cancelled' });
  });

  test('分類の取消しは終わったグループを partial に残す', async () => {
    answer = (call) =>
      call === 1
        ? Promise.resolve(
            ok({ classifications: [{ ref: '0', accountCode: '5200', confidence: 'low' }] }),
          )
        : new Promise<HostReply>(() => {});
    const running = runner.run(
      spec('classify', { groups: [group('credit', '0'), group('debit', '1')] }),
    );
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    runner.abort();
    expect(JSON.parse(await running)).toEqual({
      outcome: 'cancelled',
      partial: [{ group: 0, suggestions: [{ ref: '0', accountCode: '5200', confidence: 'low' }] }],
    });
  });

  test('止められない OS の AI でも、取消しですぐ抜け、同じグループの終わった分を残す', async () => {
    const original = host.appleAiRun;
    const sent: { transactions: { ref: string }[] }[] = [];
    host.appleAiRun = async (_task, data) => {
      const request = JSON.parse(data) as { transactions: { ref: string }[] };
      sent.push(request);
      if (sent.length > 1) {
        return new Promise<string>(() => {});
      }
      return JSON.stringify({
        classifications: request.transactions.map(({ ref }) => ({
          ref,
          accountCode: '5200',
          confidence: 'high',
          reason: '',
          status: 'matched',
        })),
      });
    };
    try {
      const rows = Array.from({ length: 15 }, (_, i) => String(i));
      const base = group('credit', '0');
      const groups = [
        { ...base, inputs: rows.map((ref) => ({ ref, description: `d${ref}`, amount: '100' })) },
      ];
      const running = runner.run(
        spec('classify', { groups }, { engine: 'apple-ai', adapter: undefined }),
      );
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      runner.abort();
      const out = JSON.parse(await running) as {
        outcome: string;
        partial: { group: number; suggestions: { ref: string }[] }[];
      };
      expect(out.outcome).toBe('cancelled');
      expect(out.partial.map((p) => p.group)).toEqual([0]);
      expect(out.partial[0]?.suggestions.map((s) => s.ref)).toEqual(rows.slice(0, 10));
    } finally {
      host.appleAiRun = original;
    }
  });

  test('ジョブの外での abort は何もしない', () => {
    expect(() => runner.abort()).not.toThrow();
  });
});

describe('tesseract の進捗', () => {
  const tesseractSpec = JSON.stringify({
    job: 'j-1',
    kind: 'receipt',
    engine: 'tesseract',
    locale: 'ja',
    notify: false,
    input: { image: { base64: 'AA==', mimeType: 'image/png' } },
  });
  const original = { decodeImage: host.decodeImage, assetBuffer: host.assetBuffer };

  beforeAll(() => {
    host.decodeImage = async () => ({ width: 1, height: 1, rgba: new ArrayBuffer(4) });
    host.assetBuffer = () => new ArrayBuffer(0);
  });

  afterAll(() => {
    host.decodeImage = original.decodeImage;
    host.assetBuffer = original.assetBuffer;
  });

  test('段階の値の後、回呼 1 回ごとに 1 ずつ進む（回呼の値は使わない）', async () => {
    fakeOcr.callbacks = [0, -5, Number.NaN, 250];
    expect(JSON.parse(await runner.run(tesseractSpec)).outcome).toBe('done');
    expect(progress).toEqual([
      [0, 1],
      [2, 100],
      [4, 100],
      [6, 100],
      [8, 100],
      [9, 100],
      [10, 100],
      [11, 100],
      [12, 100],
      [1, 1],
    ]);
  });

  test('回呼が多くても 98 で止まり、同じ値でも毎回報告する', async () => {
    fakeOcr.callbacks = Array.from({ length: 92 }, (_, i) => i);
    expect(JSON.parse(await runner.run(tesseractSpec)).outcome).toBe('done');
    const recognizing = progress.slice(5, -1);
    expect(recognizing).toEqual([
      ...Array.from({ length: 90 }, (_, k): [number, number] => [9 + k, 100]),
      [98, 100],
      [98, 100],
    ]);
    expect(progress.at(-1)).toEqual([1, 1]);
  });

  test('進捗を断られたら、その回呼で止まり cancelled で終わる', async () => {
    fakeOcr.callbacks = [0, -5, Number.NaN, 250];
    progressAnswer = (done, total) => !(done === 10 && total === 100);
    expect(JSON.parse(await runner.run(tesseractSpec))).toEqual({ outcome: 'cancelled' });
    expect(progress).toEqual([
      [0, 1],
      [2, 100],
      [4, 100],
      [6, 100],
      [8, 100],
      [9, 100],
      [10, 100],
    ]);
    expect(fakeOcr.calls).toBe(2);
    expect(fakeOcr.destroyed).toBe(0);
  });
});
