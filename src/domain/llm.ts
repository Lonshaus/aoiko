// LLM API クライアント。
// BYOK モデル：API キーは利用者が Settings 画面で自分のものを入れる。
// aoiko はキーを利用者のブラウザ内のみで保持し、Google の API エンドポイントに直接送る。
// サーバーサイドの中継なし。

import { m } from '../paraglide/messages';
import { isOffline } from '../lib/network-status';

export interface LlmImageInput {
  /** Base64 エンコードされた画像データ（data URL の prefix なし） */
  base64: string;
  /** image/jpeg / image/png / image/webp 等 */
  mimeType: string;
}
/** データだけを渡す端末内経路が対応するタスク。分類（CSV 相手科目）と注文取込。 */
export type LlmDataTask = 'classify' | 'order' | 'suggest';
/** 答えの形。対応するエンジンでは出力をこの形に限る。 */
export interface AnswerSchema {
  type: 'object' | 'array' | 'string';
  properties?: Readonly<Record<string, AnswerSchema>>;
  required?: readonly string[];
  items?: AnswerSchema;
  maxItems?: number;
  enum?: readonly string[];
}
/** 中止できる経路だけが signal を使う。使えない経路は無視してよい。 */
export interface LlmCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  answerSchema?: AnswerSchema;
}
// 利用者の取消は失敗として扱わない。fetch・Chrome AI・自前の競合のどれも name で揃う。
export function isAbortError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError';
}

export function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError');
}

export interface LlmAdapter {
  /** 端末外へデータを送るか（クラウド = true、ローカル = false） */
  readonly external: boolean;
  /** 送信先ホスト（確認ダイアログ表示用。例：generativelanguage.googleapis.com） */
  readonly destinationHost: string;
  /** プロンプトを送り、JSON 文字列としてパース可能なレスポンスを返す */
  generateJson(prompt: string, image?: LlmImageInput, options?: LlmCallOptions): Promise<unknown>;
  /**
   * プロンプトを介さずデータだけを渡す経路。指示は実装側（ネイティブ）に固定で埋め込まれ、
   * 呼び出し元はプロンプトを書き換えられない。対応するアダプターだけが実装する。
   */
  runDataTask?(task: LlmDataTask, data: unknown, options?: LlmCallOptions): Promise<unknown>;
}
// unusable は設定や環境が原因で、何度送っても同じになる失敗。occupied は前の処理がモデルを使い続けている状態。
export type LlmFailureKind = 'unusable' | 'occupied';

export class LlmError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown,
    /** HTTP エラーレスポンスの場合のみステータスコードを持つ */
    public readonly status?: number,
    public readonly kind?: LlmFailureKind,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export class LlmTimeoutError extends LlmError {
  constructor(timeoutMs: number) {
    super(m.error_llm_timeout({ seconds: Math.round(timeoutMs / 1000) }));
    this.name = 'LlmTimeoutError';
  }
}
// 応答の本文を読み終えるまでを時間に含める。取消しに応じない呼び出しも時間になれば待つのをやめる。
// 中止の理由は環境によって伝わらないので、利用者の取消しとの区別はここの timedOut で持つ。
export async function withTimeLimit<T>(
  timeoutMs: number,
  signal: AbortSignal | undefined,
  run: (options: { signal: AbortSignal; timeoutMs: number }) => Promise<T>,
): Promise<T> {
  if (signal?.aborted) {
    throw abortError();
  }
  const controller = new AbortController();
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new LlmTimeoutError(timeoutMs));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run({ signal: controller.signal, timeoutMs }), expired]);
  } catch (e) {
    if (signal?.aborted) {
      throw abortError();
    }
    throw timedOut ? new LlmTimeoutError(timeoutMs) : e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}
// ラッパー版の通信は JS から止められないので、ネイティブ側にも少し長い上限を渡す。ブラウザの fetch はこの欄を無視する。
const NATIVE_TIMEOUT_MARGIN_MS = 5000;

function transportOptions(options: LlmCallOptions | undefined): RequestInit {
  return {
    // 送信前の確認に出した宛先以外へ、内容や API キーを渡さないため
    redirect: 'error',
    ...(options?.signal ? { signal: options.signal } : {}),
    ...(options?.timeoutMs === undefined
      ? {}
      : { nativeTimeoutMs: options.timeoutMs + NATIVE_TIMEOUT_MARGIN_MS }),
  };
}
// HTTP ステータスから既知の失敗パターン（キー誤り・エンドポイント誤り・レート制限・サーバ障害）を
// 判定し、利用者向けの文言に変換する。生のレスポンス本文は詳細として残す（storage-error.ts と同じ方針）。
export function describeLlmError(e: unknown): string {
  if (!(e instanceof LlmError) || e.status === undefined) {
    return e instanceof Error ? e.message : String(e);
  }
  const detail = e.message;
  if (e.status === 401 || e.status === 403) {
    return m.llm_error_auth({ status: e.status, detail });
  }
  if (e.status === 404) {
    return m.llm_error_not_found({ status: e.status, detail });
  }
  if (e.status === 429) {
    return m.llm_error_rate_limit({ status: e.status, detail });
  }
  if (e.status >= 500) {
    return m.llm_error_server({ status: e.status, detail });
  }
  return detail;
}
// fetch 自体が失敗した場合、まず「オフラインだから」を疑わせる。
// キー設定ミスと誤認させて利用者に無駄なデバッグをさせないための一次判定。
//
// 理由の粒度は環境によって違う。ブラウザの fetch は `Load failed` 程度しか返さないので
// 助言のほうが役に立つが、ラッパー版は「許可されていない URL です」のように原因そのものを
// 返す。捨てると、解決しない助言だけを見せて延々と調べさせることになるため併記する。
function connectionErrorMessage(fallback: string, cause?: unknown): string {
  if (isOffline()) {
    return m.common_offline_error();
  }
  const detail = cause instanceof Error && !('opaque' in cause) ? cause.message.trim() : '';
  return detail === '' ? fallback : `${fallback}：${detail}`;
}

type GeminiSchema = Omit<AnswerSchema, 'type' | 'properties' | 'items'> & {
  type: string;
  properties?: Record<string, GeminiSchema>;
  items?: GeminiSchema;
};
// Gemini は型の名前を大文字で受け取る。
function geminiSchema(schema: AnswerSchema): GeminiSchema {
  const { type, properties, items, ...rest } = schema;
  return {
    ...rest,
    type: type.toUpperCase(),
    ...(properties
      ? {
          properties: Object.fromEntries(
            Object.entries(properties).map(([key, value]) => [key, geminiSchema(value)]),
          ),
        }
      : {}),
    ...(items ? { items: geminiSchema(items) } : {}),
  };
}
// 本文が JSON でないときの SyntaxError は英語の原文なので、画面の文言に替える。
// 実行環境によっては SyntaxError という名前の DOMException が投げられるため、名前で見分ける。
async function readJson(response: Response, message: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (e) {
    throw (e as { name?: unknown } | null)?.name === 'SyntaxError' ? new LlmError(message, e) : e;
  }
}
// Google Gemini API アダプター（無料枠あり、レイテンシ・コストともに低い）。
// モデルは設定に保存した物を使う。既定を焼き込むと、そのモデルが新規利用者へ配られなく
// なった時点で鍵が正しくても 404 になり、画面に直す場所が無い（実測）。
export class GeminiAdapter implements LlmAdapter {
  readonly external = true;
  readonly destinationHost = 'generativelanguage.googleapis.com';
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  async generateJson(
    prompt: string,
    image?: LlmImageInput,
    options?: LlmCallOptions,
  ): Promise<unknown> {
    if (!this.apiKey) {
      throw new LlmError(m.error_gemini_key_unconfigured(), undefined, undefined, 'unusable');
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
      { text: prompt },
    ];
    if (image) {
      parts.push({
        inlineData: { mimeType: image.mimeType, data: image.base64 },
      });
    }
    const body = {
      contents: [{ parts }],
      generationConfig: {
        responseMimeType: 'application/json',
        ...(options?.answerSchema ? { responseSchema: geminiSchema(options.answerSchema) } : {}),
        temperature: 0.1,
      },
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...transportOptions(options),
      });
    } catch (e) {
      if (isAbortError(e)) {
        throw e;
      }
      throw new LlmError(connectionErrorMessage(m.error_gemini_connection_failed(), e), e);
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new LlmError(
        `Gemini API エラー ${response.status}: ${errText.slice(0, 200)}`,
        undefined,
        response.status,
      );
    }

    const payload = (await readJson(response, m.error_gemini_response_not_json())) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    const text = payload.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      throw new LlmError(m.error_gemini_response_shape());
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new LlmError(m.error_gemini_response_not_json(), e);
    }
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}
// 「この端末自身か」を判定する。端末から出ない宛先だけが送信前確認を省略できる。
// `.local`（mDNS）は LAN 上の別のマシンであり、`192.168.x.x` と同じく端末外。
// 自分で立てたサーバーであっても、証憑写真がどの機械へ渡るのかは利用者に示す。
export function isLocalHost(host: string): boolean {
  const name = host.replace(/:\d+$/, '').toLowerCase();
  return LOCAL_HOSTS.has(name);
}
// 中身の前の空白は呼び出し側の trim() で落とす（`\s*` を足すと、閉じの無い長い空白で手間が 2 乗に増える）
export const FENCED_JSON_RE = /```(?:json)?([\s\S]*?)```/;
// ローカル LLM が ```json フェンス等で囲って返すケースに耐性を持たせて JSON 抽出
function parseLooseJson(text: string): unknown {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    const fenced = t.match(FENCED_JSON_RE);
    const candidate = fenced
      ? fenced[1]!.trim()
      : t.slice(t.search(/[[{]/), t.lastIndexOf('}') + 1 || undefined);
    return JSON.parse(candidate);
  }
}
// OpenAI 互換 Chat Completions アダプター。
// Ollama / LM Studio / llama.cpp server / vLLM / OpenAI 等を 1 つで包括。
// baseUrl 例：http://localhost:11434/v1（末尾 /chat/completions・/models を付与）。
// localhost 宛は external=false（送信前確認スキップ）。OCR には vision モデル必須。
export class OpenAICompatibleAdapter implements LlmAdapter {
  readonly external: boolean;
  readonly destinationHost: string;
  private readonly base: string;

  constructor(
    baseUrl: string,
    private readonly model: string,
    private readonly apiKey: string = '',
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
    this.destinationHost = hostOf(this.base);
    this.external = !isLocalHost(this.destinationHost);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) {
      h.authorization = `Bearer ${this.apiKey}`;
    }
    return h;
  }

  async generateJson(
    prompt: string,
    image?: LlmImageInput,
    options?: LlmCallOptions,
  ): Promise<unknown> {
    if (!this.model) {
      throw new LlmError(m.error_model_not_selected(), undefined, undefined, 'unusable');
    }
    const content: unknown = image
      ? [
          { type: 'text', text: prompt },
          {
            type: 'image_url',
            image_url: {
              url: `data:${image.mimeType};base64,${image.base64}`,
            },
          },
        ]
      : prompt;
    const body = {
      model: this.model,
      messages: [{ role: 'user', content }],
      temperature: 0.1,
      response_format: { type: 'json_object' },
    };

    let response: Response;
    try {
      response = await fetch(`${this.base}/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        ...transportOptions(options),
      });
    } catch (e) {
      if (isAbortError(e)) {
        throw e;
      }
      throw new LlmError(
        connectionErrorMessage(
          `${this.destinationHost} への接続に失敗しました（ローカル LLM サーバ起動・CORS 設定を確認）`,
          e,
        ),
        e,
      );
    }
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new LlmError(
        `LLM API エラー ${response.status}: ${errText.slice(0, 200)}`,
        undefined,
        response.status,
      );
    }
    const payload = (await readJson(response, m.error_llm_response_not_json())) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = payload.choices?.[0]?.message?.content;
    if (!text) {
      throw new LlmError(m.error_llm_response_shape());
    }
    try {
      return parseLooseJson(text);
    } catch (e) {
      throw new LlmError(m.error_llm_response_not_json(), e);
    }
  }
}
// Gemini の利用可能モデル一覧。`generateContent` を持ち、番号付き flash/pro のみ（画像生成・TTS・preview 等を除外）を名前順で返す。
export async function listGeminiModels(apiKey: string): Promise<string[]> {
  let response: Response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { redirect: 'error' },
    );
  } catch (e) {
    throw new LlmError(
      connectionErrorMessage('generativelanguage.googleapis.com への接続に失敗しました', e),
      e,
    );
  }
  if (!response.ok) {
    throw new LlmError(
      m.error_model_list_failed({ status: response.status }),
      undefined,
      response.status,
    );
  }
  const payload = (await readJson(response, m.error_gemini_response_not_json())) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  };
  return (payload.models ?? [])
    .filter((model) => model.supportedGenerationMethods?.includes('generateContent'))
    .map((model) => model.name?.replace(/^models\//, ''))
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .filter((id) => /^gemini-\d+\.\d+-(flash|pro)$/.test(id))
    .sort();
}
// 一覧から既定を 1 つ選ぶ。preview / exp は予告なく消えるので避け、OCR と分類には
// pro の能力が要らないため flash を優先する。バージョン番号は数値として比べる（10 と 9 の順序）。
export function pickDefaultGeminiModel(models: string[]): string | undefined {
  const stable = models.filter((id) => !/preview|exp/i.test(id));
  const version = (id: string): number => Number(/gemini-([\d.]+)/i.exec(id)?.[1] ?? 0);
  const newest = (list: string[]): string | undefined =>
    [...list].sort((a, b) => version(b) - version(a))[0];
  return newest(stable.filter((id) => id.includes('flash'))) ?? newest(stable) ?? models[0];
}
// OpenAI 互換 /models からインストール済モデル ID 一覧を取得（Page Assist 方式）
export async function listOpenAiModels(baseUrl: string, apiKey: string = ''): Promise<string[]> {
  const base = baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  let response: Response;
  try {
    response = await fetch(`${base}/models`, { headers, redirect: 'error' });
  } catch (e) {
    throw new LlmError(
      connectionErrorMessage(
        `${hostOf(base)} への接続に失敗しました（サーバ起動・CORS を確認）`,
        e,
      ),
      e,
    );
  }
  if (!response.ok) {
    throw new LlmError(
      m.error_model_list_failed({ status: response.status }),
      undefined,
      response.status,
    );
  }
  const payload = (await readJson(response, m.error_llm_response_not_json())) as {
    data?: Array<{ id?: string }>;
  };
  return (payload.data ?? [])
    .map((model) => model.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .sort();
}
