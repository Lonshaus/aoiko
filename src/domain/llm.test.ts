import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  describeLlmError,
  FENCED_JSON_RE,
  GeminiAdapter,
  isAbortError,
  hostOf,
  isLocalHost,
  listGeminiModels,
  listOpenAiModels,
  LlmError,
  LlmTimeoutError,
  OpenAICompatibleAdapter,
  pickDefaultGeminiModel,
  withTimeLimit,
  type AnswerSchema,
} from './llm';
import { m } from '../paraglide/messages';
import { elapsedMs, randomStrings, TIME_LIMIT_MS } from './regex-differential.test-helper';

afterEach(() => {
  vi.restoreAllMocks();
});

function mockFetch(impl: (url: string, init?: RequestInit) => unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const r = impl(url, init);
      return {
        ok: true,
        status: 200,
        json: async () => r,
        text: async () => JSON.stringify(r),
      } as unknown as Response;
    }),
  );
}

describe('hostOf / isLocalHost', () => {
  test('ホスト抽出', () => {
    expect(hostOf('http://localhost:11434/v1')).toBe('localhost:11434');
    expect(hostOf('https://api.openai.com/v1')).toBe('api.openai.com');
  });
  test('ローカル判定', () => {
    expect(isLocalHost('localhost:11434')).toBe(true);
    expect(isLocalHost('127.0.0.1:1234')).toBe(true);
    expect(isLocalHost('[::1]:11434')).toBe(true);
    expect(isLocalHost('api.openai.com')).toBe(false);
  });
  // mDNS の .local は LAN 上の別マシン。192.168.x.x と同じく端末外なので
  // 送信前確認を省略してはいけない。
  test('.local は端末外として扱う', () => {
    expect(isLocalHost('mybox.local')).toBe(false);
    expect(isLocalHost('mybox.local:11434')).toBe(false);
    expect(isLocalHost('192.168.1.5:11434')).toBe(false);
  });
});

describe('OpenAICompatibleAdapter', () => {
  test('localhost は external=false（送信前確認スキップ対象）', () => {
    const a = new OpenAICompatibleAdapter('http://localhost:11434/v1', 'gemma3');
    expect(a.external).toBe(false);
    expect(a.destinationHost).toBe('localhost:11434');
  });

  test('リモートは external=true', () => {
    const a = new OpenAICompatibleAdapter('https://api.openai.com/v1', 'gpt-4o');
    expect(a.external).toBe(true);
  });

  test('画像つきリクエストは image_url content を含み、応答 JSON を返す', async () => {
    let captured: { body: string; url: string } | null = null;
    mockFetch((url, init) => {
      captured = { url, body: String(init?.body) };
      return {
        choices: [{ message: { content: '{"totalAmount":"1500"}' } }],
      };
    });
    const a = new OpenAICompatibleAdapter('http://localhost:11434/v1/', 'llama3.2-vision', 'sk-x');
    const out = await a.generateJson('読み取れ', {
      base64: 'QUJD',
      mimeType: 'image/png',
    });
    expect(out).toEqual({ totalAmount: '1500' });
    expect(captured!.url).toBe('http://localhost:11434/v1/chat/completions');
    const body = JSON.parse(captured!.body);
    expect(body.model).toBe('llama3.2-vision');
    expect(body.messages[0].content[1].image_url.url).toBe('data:image/png;base64,QUJD');
  });

  test('```json フェンス付き応答も解析できる', async () => {
    mockFetch(() => ({
      choices: [{ message: { content: '```json\n{"a":1}\n```' } }],
    }));
    const a = new OpenAICompatibleAdapter('http://localhost:11434/v1', 'm');
    expect(await a.generateJson('x')).toEqual({ a: 1 });
  });

  test('モデル未指定はエラー', async () => {
    const a = new OpenAICompatibleAdapter('http://localhost:11434/v1', '');
    await expect(a.generateJson('x')).rejects.toBeInstanceOf(LlmError);
  });
});

describe('listGeminiModels', () => {
  test('generateContent を持たないモデルを除外して名前順に返す', async () => {
    mockFetch(() => ({
      models: [
        { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-1.5-pro', supportedGenerationMethods: ['generateContent'] },
      ],
    }));
    expect(await listGeminiModels('key')).toEqual(['gemini-1.5-pro', 'gemini-2.5-flash']);
  });

  test('番号付き flash/pro 以外（画像生成・TTS・preview・gemma・lyria 等）を除外する', async () => {
    const gen = ['generateContent'];
    mockFetch(() => ({
      models: [
        { name: 'models/gemini-3.8-flash', supportedGenerationMethods: gen },
        { name: 'models/gemini-2.5-pro', supportedGenerationMethods: gen },
        { name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: gen },
        { name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: gen },
        { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: gen },
        { name: 'models/gemini-3-flash-preview', supportedGenerationMethods: gen },
        { name: 'models/gemini-flash-latest', supportedGenerationMethods: gen },
        { name: 'models/gemma-4-31b-it', supportedGenerationMethods: gen },
        { name: 'models/lyria-3.5', supportedGenerationMethods: gen },
      ],
    }));
    expect(await listGeminiModels('key')).toEqual(['gemini-2.5-pro', 'gemini-3.8-flash']);
  });
});

describe('pickDefaultGeminiModel', () => {
  test('flash を pro より優先する', () => {
    expect(pickDefaultGeminiModel(['gemini-2.5-pro', 'gemini-2.5-flash'])).toBe('gemini-2.5-flash');
  });

  test('preview / exp は避ける', () => {
    expect(
      pickDefaultGeminiModel([
        'gemini-2.5-flash-preview',
        'gemini-2.0-flash-exp',
        'gemini-2.0-flash',
      ]),
    ).toBe('gemini-2.0-flash');
  });

  test('バージョン番号は数値として比較する（10 が 9 に勝つ）', () => {
    expect(pickDefaultGeminiModel(['gemini-9.0-flash', 'gemini-10.0-flash'])).toBe(
      'gemini-10.0-flash',
    );
  });

  test('flash が無ければ安定バージョンの非 flash モデルに落ちる', () => {
    expect(pickDefaultGeminiModel(['gemini-2.5-pro-preview', 'gemini-1.5-pro'])).toBe(
      'gemini-1.5-pro',
    );
  });

  test('全て preview なら先頭を返す', () => {
    expect(pickDefaultGeminiModel(['gemini-2.5-pro-preview', 'gemini-2.5-flash-preview'])).toBe(
      'gemini-2.5-pro-preview',
    );
  });

  test('空配列は undefined', () => {
    expect(pickDefaultGeminiModel([])).toBeUndefined();
  });
});

describe('listOpenAiModels', () => {
  test('/models の id 一覧をソートして返す', async () => {
    mockFetch((url) => {
      expect(url).toBe('http://localhost:11434/v1/models');
      return { data: [{ id: 'mistral' }, { id: 'llama3' }, {}] };
    });
    expect(await listOpenAiModels('http://localhost:11434/v1/')).toEqual(['llama3', 'mistral']);
  });
});

function mockErrorResponse(status: number, body: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: false,
      status,
      text: async () => body,
    })),
  );
}

describe('HTTP エラーの status 伝播', () => {
  test('401 は LlmError.status に反映される', async () => {
    mockErrorResponse(401, '{"error":"invalid api key"}');
    const a = new OpenAICompatibleAdapter('http://localhost:11434/v1', 'm');
    await expect(a.generateJson('x')).rejects.toMatchObject({ status: 401 });
  });

  test('listOpenAiModels の 429 も status に反映される', async () => {
    mockErrorResponse(429, 'rate limited');
    await expect(listOpenAiModels('http://localhost:11434/v1')).rejects.toMatchObject({
      status: 429,
    });
  });
});

describe('describeLlmError', () => {
  test('401/403 は認証エラーの文言に変換される', () => {
    const msg = describeLlmError(new LlmError('raw body', undefined, 401));
    expect(msg).not.toBe('raw body');
    expect(msg).toContain('raw body');
  });

  test('404 はエンドポイント/モデル誤りの文言に変換される', () => {
    const msg = describeLlmError(new LlmError('not found body', undefined, 404));
    expect(msg).toContain('not found body');
  });

  test('429 はレート制限の文言に変換される', () => {
    const msg = describeLlmError(new LlmError('quota body', undefined, 429));
    expect(msg).toContain('quota body');
  });

  test('5xx はサーバ側エラーの文言に変換される', () => {
    const msg = describeLlmError(new LlmError('server body', undefined, 503));
    expect(msg).toContain('server body');
  });

  test('status のない LlmError は message をそのまま返す', () => {
    expect(describeLlmError(new LlmError('plain'))).toBe('plain');
  });

  test('LlmError 以外の Error は message をそのまま返す', () => {
    expect(describeLlmError(new Error('boom'))).toBe('boom');
  });

  test('Error でない値は文字列化して返す', () => {
    expect(describeLlmError('oops')).toBe('oops');
  });
});

describe('オフライン時の fetch 失敗', () => {
  test('navigator.onLine === false の場合はオフライン向け文言になる', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const a = new OpenAICompatibleAdapter('http://localhost:11434/v1', 'm');
    await expect(a.generateJson('x')).rejects.toThrow(/インターネット/);
  });
});

describe('接続失敗の理由の併記', () => {
  // ラッパー版はネイティブ側の拒否理由をそのまま投げてくる。捨てると利用者は
  // 「サーバ起動・CORS を確認」という、この状況では解決しない助言だけを見る。
  test('下位のエラーメッセージを助言に併記する', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('許可されていない URL です: http://192.168.1.50');
      }),
    );
    const a = new OpenAICompatibleAdapter('http://192.168.1.50:11434/v1', 'm');
    await expect(a.generateJson('x')).rejects.toThrow(/許可されていない URL です/);
    await expect(a.generateJson('x')).rejects.toThrow(/CORS/);
  });

  test('モデル一覧の取得でも併記する', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('許可されていない URL です: http://192.168.1.50');
      }),
    );
    await expect(listOpenAiModels('http://192.168.1.50:11434/v1')).rejects.toThrow(
      /許可されていない URL です/,
    );
  });
  // オフラインの一次判定は今までどおり優先する。回線が落ちているときに
  // 下位の理由を並べても、最初に見るべきものが埋もれる。
  test('オフライン時は理由を併記せずオフライン文言のみ', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('許可されていない URL です: http://192.168.1.50');
      }),
    );
    const a = new OpenAICompatibleAdapter('http://192.168.1.50:11434/v1', 'm');
    await expect(a.generateJson('x')).rejects.not.toThrow(/許可されていない/);
  });
});

describe('signal の受け渡し', () => {
  // abort されたら fetch 自身が AbortError で拒否する。モックも同じ振る舞いにして、
  // アダプターが接続失敗の文言に包み直さないことを確かめる。
  function abortableFetch(body: unknown) {
    const seen: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            seen.push(init?.signal);
            if (init?.signal?.aborted) {
              reject(new DOMException('aborted', 'AbortError'));
              return;
            }
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
            if (body !== undefined) {
              resolve({
                ok: true,
                status: 200,
                json: async () => body,
                text: async () => JSON.stringify(body),
              } as unknown as Response);
            }
          }),
      ),
    );
    return seen;
  }

  const geminiBody = { candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] };
  const openaiBody = { choices: [{ message: { content: '{"a":1}' } }] };

  test('Gemini：signal が fetch に渡り、中止すると AbortError のまま拒否される', async () => {
    const seen = abortableFetch(undefined);
    const controller = new AbortController();
    const pending = new GeminiAdapter('key', 'gemini-2.5-flash').generateJson('p', undefined, {
      signal: controller.signal,
    });
    controller.abort();
    const error = await pending.catch((e: unknown) => e);
    expect(seen[0]).toBe(controller.signal);
    expect(isAbortError(error)).toBe(true);
    expect(error).not.toBeInstanceOf(LlmError);
  });

  test('OpenAI 互換：signal が fetch に渡り、中止すると AbortError のまま拒否される', async () => {
    const seen = abortableFetch(undefined);
    const controller = new AbortController();
    const pending = new OpenAICompatibleAdapter('http://localhost:11434/v1', 'm').generateJson(
      'p',
      undefined,
      { signal: controller.signal },
    );
    controller.abort();
    const error = await pending.catch((e: unknown) => e);
    expect(seen[0]).toBe(controller.signal);
    expect(isAbortError(error)).toBe(true);
    expect(error).not.toBeInstanceOf(LlmError);
  });

  test('中止済みの signal では即座に拒否する', async () => {
    abortableFetch(openaiBody);
    const controller = new AbortController();
    controller.abort();
    const a = new OpenAICompatibleAdapter('http://localhost:11434/v1', 'm');
    await expect(
      a.generateJson('p', undefined, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('signal を渡さなくても従来どおり動く', async () => {
    abortableFetch(geminiBody);
    await expect(new GeminiAdapter('key', 'm').generateJson('p')).resolves.toEqual({ a: 1 });
    abortableFetch(openaiBody);
    await expect(
      new OpenAICompatibleAdapter('http://localhost:11434/v1', 'm').generateJson('p'),
    ).resolves.toEqual({ a: 1 });
  });
});

describe('isAbortError', () => {
  test('name が AbortError の例外だけを取消しとみなす', () => {
    expect(isAbortError(new DOMException('x', 'AbortError'))).toBe(true);
    expect(isAbortError(new LlmError('x'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
  });
});
// 書き換える前の式。書き換えた式が呼び出し側の使う値で同じ結果を返すかを比べる基準にする。
const OLD_FENCED_JSON_RE = /```(?:json)?\s*([\s\S]*?)```/;
// parseLooseJson が使う値：一致の有無と、中身を trim() したもの
function fencedUse(re: RegExp, text: string): string | null {
  const m = text.match(re);
  return m ? m[1]!.trim() : null;
}

describe('```json フェンスの式', () => {
  test('元の式と同じ値を返す', () => {
    const inputs = randomStrings(
      ['```', '```json', 'json', 'js', '{', '}', '"a"', ':', '1', ' ', '\n', '\t', 'x', '`'],
      184,
    );
    let matched = 0;
    for (const s of inputs) {
      const expected = fencedUse(OLD_FENCED_JSON_RE, s);
      expect(fencedUse(FENCED_JSON_RE, s), JSON.stringify(s)).toBe(expected);
      if (expected !== null) {
        matched += 1;
      }
    }
    expect(matched).toBeGreaterThan(5_000);
  });

  test('閉じの無い長い空白でも照合の手間が膨らまない', async () => {
    mockFetch(() => ({
      choices: [{ message: { content: '```json' + ' '.repeat(250_000) + 'x' } }],
    }));
    const a = new OpenAICompatibleAdapter('http://localhost:11434/v1', 'm');
    const start = performance.now();
    await expect(a.generateJson('x')).rejects.toBeInstanceOf(LlmError);
    expect(performance.now() - start).toBeLessThan(TIME_LIMIT_MS);
  });

  test('式だけでも照合の手間が膨らまない', () => {
    const s = '```json' + ' '.repeat(250_000) + 'x';
    expect(elapsedMs(() => s.match(FENCED_JSON_RE))).toBeLessThan(TIME_LIMIT_MS);
  });
});

describe('答えの形と時間の上限', () => {
  const answerSchema: AnswerSchema = {
    type: 'object',
    properties: { a: { type: 'array', items: { type: 'string', enum: ['x'] } } },
    required: ['a'],
  };
  const adapters = {
    gemini: new GeminiAdapter('k', 'gemini-2.5-flash'),
    openai: new OpenAICompatibleAdapter('https://api.openai.com/v1', 'm'),
  };
  function capture() {
    const inits: (RequestInit & { nativeTimeoutMs?: number })[] = [];
    mockFetch((_url, init) => {
      inits.push(init!);
      return {
        candidates: [{ content: { parts: [{ text: '{}' }] } }],
        choices: [{ message: { content: '{}' } }],
      };
    });
    return inits;
  }

  test('Gemini は型の名前を大文字にした responseSchema を送り、OpenAI 互換は json_object のまま', async () => {
    const inits = capture();
    await adapters.gemini.generateJson('p', undefined, { answerSchema });
    await adapters.openai.generateJson('p', undefined, { answerSchema });
    const [gemini, openai] = inits.map((i) => JSON.parse(String(i.body)));
    expect(gemini.generationConfig.responseSchema).toEqual({
      type: 'OBJECT',
      properties: { a: { type: 'ARRAY', items: { type: 'STRING', enum: ['x'] } } },
      required: ['a'],
    });
    expect(openai.response_format).toEqual({ type: 'json_object' });
    expect(JSON.stringify(openai)).not.toContain('enum');
  });

  test('上限を渡さない呼び出し（領収書・注文取込）は、ネイティブ側の上限も答えの形も持たない', async () => {
    const inits = capture();
    for (const adapter of Object.values(adapters)) {
      await adapter.generateJson('p');
      await adapter.generateJson('p', undefined, { timeoutMs: 120_000 });
    }
    expect(inits.map((i) => i.nativeTimeoutMs)).toEqual([undefined, 125_000, undefined, 125_000]);
    expect(inits.every((i) => !String(i.body).includes('responseSchema'))).toBe(true);
  });

  test('内容を送る通信は、どちらもリダイレクトを追わない', async () => {
    const inits = capture();
    for (const adapter of Object.values(adapters)) {
      await adapter.generateJson('p');
      await adapter.generateJson('p', undefined, { timeoutMs: 120_000 });
    }
    expect(inits.map((i) => i.redirect)).toEqual(['error', 'error', 'error', 'error']);
  });

  test('本文を読み終えないときも時間切れになる', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, json: () => new Promise(() => {}) }));
    await expect(
      withTimeLimit(20, undefined, (options) =>
        adapters.openai.generateJson('p', undefined, options),
      ),
    ).rejects.toBeInstanceOf(LlmTimeoutError);
  });

  test('時間切れより前に利用者が取り消していれば、取消しとして終わる', async () => {
    const controller = new AbortController();
    const running = withTimeLimit(20, controller.signal, () => new Promise(() => {}));
    controller.abort();
    expect(isAbortError(await running.catch((e: unknown) => e))).toBe(true);
    const run = vi.fn();
    await expect(withTimeLimit(20, controller.signal, run)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(run).not.toHaveBeenCalled();
  });

  test('中止の理由が伝わらない fetch でも、時間切れは取消しにならない', async () => {
    vi.stubGlobal(
      'fetch',
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
    const error = await withTimeLimit(20, undefined, (options) =>
      adapters.gemini.generateJson('p', undefined, options),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmTimeoutError);
    expect(isAbortError(error)).toBe(false);
  });
});

describe('モデル一覧の取得', () => {
  test('どちらもリダイレクトを追わない', async () => {
    const inits: (RequestInit | undefined)[] = [];
    mockFetch((_url, init) => {
      inits.push(init);
      return {};
    });
    await listGeminiModels('k');
    await listOpenAiModels('https://api.openai.com/v1', 'k');
    expect(inits.map((i) => i?.redirect)).toEqual(['error', 'error']);
  });
});

describe('答えが JSON でないとき', () => {
  const calls = [
    [
      'Gemini の呼び出し',
      () => new GeminiAdapter('k', 'gemini-2.5-flash').generateJson('p'),
      m.error_gemini_response_not_json,
    ],
    [
      'OpenAI 互換の呼び出し',
      () => new OpenAICompatibleAdapter('https://api.openai.com/v1', 'm').generateJson('p'),
      m.error_llm_response_not_json,
    ],
    ['Gemini の一覧', () => listGeminiModels('k'), m.error_gemini_response_not_json],
    [
      'OpenAI 互換の一覧',
      () => listOpenAiModels('https://api.openai.com/v1'),
      m.error_llm_response_not_json,
    ],
  ] as const;
  const reply = (error: unknown) =>
    vi.stubGlobal('fetch', async () => ({ ok: true, json: () => Promise.reject(error) }));

  test.each(calls)('%s は、読み取れなかったと伝える', async (_name, call, message) => {
    for (const error of [
      new SyntaxError('Unexpected token <'),
      new DOMException('The string did not match the expected pattern.', 'SyntaxError'),
    ]) {
      reply(error);
      await expect(call()).rejects.toMatchObject({ name: 'LlmError', message: message() });
    }
  });

  test.each(calls)('%s の取消しは、そのまま取消しになる', async (_name, call) => {
    const error = new DOMException('The operation was aborted.', 'AbortError');
    reply(error);
    await expect(call()).rejects.toBe(error);
  });

  test('本文の中身が JSON でないときも、返ってきた文章を出さない', async () => {
    mockFetch(() => ({
      candidates: [{ content: { parts: [{ text: 'SECRET words' }] } }],
      choices: [{ message: { content: 'SECRET words' } }],
    }));
    await expect(calls[0][1]()).rejects.toMatchObject({
      message: m.error_gemini_response_not_json(),
    });
    await expect(calls[1][1]()).rejects.toMatchObject({
      message: m.error_llm_response_not_json(),
    });
  });
});
