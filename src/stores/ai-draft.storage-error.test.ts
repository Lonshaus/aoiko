// 領収書と注文の解析が失敗したときに出す文言。
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { OpenAICompatibleAdapter } from '../domain/llm';
import { setSetting } from '../lib/settings';
import { closedError, fullError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';

vi.mock('../lib/image-downscale', () => ({
  downscaleForUpload: async (file: File) => file,
}));

const { receiptDraft } = await import('./receipt-draft.svelte');
const { orderDraft } = await import('./order-draft.svelte');
const { analysis } = await import('./analysis.svelte');

const drafts = [
  {
    kind: 'receipt' as const,
    draft: receiptDraft,
    prepare: () => {
      receiptDraft.stageFile(new File(['x'], 'a.png', { type: 'image/png' }));
      return receiptDraft.prepare('ai', 'tesseract');
    },
    run: async (prepare: () => Promise<unknown>) => receiptDraft.run((await prepare()) as never),
  },
  {
    kind: 'order' as const,
    draft: orderDraft,
    prepare: () => {
      orderDraft.setPastedText('注文本文');
      return orderDraft.prepare();
    },
    run: async (prepare: () => Promise<unknown>) => orderDraft.run((await prepare()) as never),
  },
];

type Host = { __aoikoNative?: unknown };

function installBridge(take: () => Promise<unknown>): void {
  (window as Host).__aoikoNative = {
    runAnalysis: async () => {},
    takeAnalysis: take,
    cancelAnalysis: async () => {},
  };
}

function failGet(key: string, error: unknown): void {
  const get = db.settings.get.bind(db.settings);
  vi.spyOn(db.settings, 'get').mockImplementation(((k: string) =>
    k === key ? Promise.reject(error) : get(k as never)) as never);
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await setSetting('aiEngine', 'openai-compatible');
  await setSetting('openaiBaseUrl', 'http://127.0.0.1:41741/v1');
  await setSetting('openaiOcrModel', 'qwen');
  await setSetting('openaiClassifyModel', 'qwen');
});

afterEach(async () => {
  receiptDraft.reset();
  orderDraft.reset();
  if (analysis.job !== null) {
    analysis.finish(analysis.job, 'cancelled');
  }
  analysis.unseen = {};
  analysis.notices = [];
  delete (window as Host).__aoikoNative;
  vi.restoreAllMocks();
  await db.delete();
});

describe.each(drafts)('$kind の解析', ({ kind, draft, prepare, run }) => {
  test.each<[string, () => Error, () => string]>([
    ['接続の切断', closedError, () => m.common_storage_closed()],
    ['容量不足', fullError, () => m.common_storage_full()],
  ])('準備の設定の読み取りの%s', async (_name, make, message) => {
    failGet('aiEngine', make());
    expect(await prepare()).toBeNull();
    expect(draft.error).toBe(message());
  });

  test('Dexie の AbortError は取消しにせず、書き込み失敗にする', async () => {
    installBridge(async () => null);
    await run(async () => {
      const prepared = await prepare();
      failGet('analysisNotifyEnabled', new Dexie.AbortError('Transaction aborted'));
      return prepared;
    });
    expect(draft.error).toBe(m.common_storage_write_failed());
    expect(analysis.unseen[kind]).toBe('failed');
  });

  test('問い合わせの取消しは何も出さない', async () => {
    installBridge(() =>
      Promise.reject(new DOMException('The operation was aborted.', 'AbortError')),
    );
    await run(prepare);
    expect(draft.error).toBe('');
    expect(analysis.unseen[kind]).toBeUndefined();
  });

  test('提供元の QuotaExceededError は文言を変えない', async () => {
    vi.spyOn(OpenAICompatibleAdapter.prototype, 'generateJson').mockRejectedValue(
      new DOMException('input too large', 'QuotaExceededError'),
    );
    await run(prepare);
    expect(draft.error).toBe('input too large');
    expect(analysis.unseen[kind]).toBe('failed');
  });
});
