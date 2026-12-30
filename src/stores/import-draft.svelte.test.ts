import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import type { Account } from '../db/types';
import type { LlmCallOptions } from '../domain/llm';
import { m } from '../paraglide/messages';
import { commitImport } from '../domain/import';
import type { CsvParser } from '../parsers/types';
import { hasUnloadRisk } from '../router.svelte';

const { parserA, parserB, adapterRef } = vi.hoisted(() => {
  const parserA: CsvParser = {
    name: 'parser-a',
    displayName: 'パーサーA',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: (text: string) =>
      text.split('\n').map((line, i) => ({
        date: `2026-01-${String(i + 1).padStart(2, '0')}`,
        description: line,
        amount: '1000',
        side: 'credit' as const,
        rawRow: {},
      })),
  };
  const parserB: CsvParser = { ...parserA, name: 'parser-b', displayName: 'パーサーB' };
  return {
    parserA,
    parserB,
    adapterRef: {
      generateJson: null as unknown as (
        prompt: string,
        image?: unknown,
        options?: LlmCallOptions,
      ) => Promise<unknown>,
      // 端末内の経路を試すテストだけが入れる。
      runDataTask: undefined as undefined | (() => Promise<unknown>),
    },
  };
});

vi.mock('./csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('./csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parserA, parserB]) };
});
vi.mock('../db/year-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/year-accounts')>()),
  findYearsMissingAccount: async () => [],
}));

vi.mock('../lib/llm-adapter', () => {
  const adapter = () => ({
    external: false,
    destinationHost: '',
    generateJson: (prompt: string, image?: unknown, options?: LlmCallOptions) =>
      adapterRef.generateJson(prompt, image, options),
    ...(adapterRef.runDataTask ? { runDataTask: adapterRef.runDataTask } : {}),
  });
  return {
    createLlmAdapter: async () => adapter(),
    createLlmAdapterWithConfig: async () => ({
      adapter: adapter(),
      config: {
        engine: 'openai-compatible',
        model: 'm',
        apiKey: '',
        baseUrl: 'http://localhost:1',
      },
    }),
  };
});

const { importDraft } = await import('./import-draft.svelte');
const { analysis } = await import('./analysis.svelte');
const { ledger } = await import('./ledger.svelte');

const ACCOUNTS: Account[] = [
  { code: '5200', year: 2026, name: '消耗品費', category: 'expense', displayOrder: 1 },
];

function csv(lines: string[], name = 'a.csv'): File {
  return new File([lines.join('\n')], name, { type: 'text/csv' });
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SUGGEST_ALL = {
  classifications: [
    { ref: '0', accountCode: '5200', confidence: 'high', reason: '' },
    { ref: '1', accountCode: '5200', confidence: 'low', reason: '' },
  ],
};

beforeEach(async () => {
  await db.delete();
  await db.open();
  // ledger の科目は liveQuery の購読から届くが、db.delete() と重なった問い合わせの扱いで
  // 届く時期も届くかどうかも揺れるため、テストでは値を固定する。
  vi.spyOn(ledger, 'accounts', 'get').mockReturnValue(ACCOUNTS);
  vi.spyOn(ledger, 'selectableAccounts', 'get').mockReturnValue(ACCOUNTS);
  vi.spyOn(ledger, 'allAccounts', 'get').mockReturnValue(ACCOUNTS);
  adapterRef.generateJson = async () => SUGGEST_ALL;
  adapterRef.runDataTask = undefined;
});

afterEach(async () => {
  importDraft.reset();
  importDraft.selectedParserName = 'parser-a';
  importDraft.success = '';
  importDraft.llmStatus = '';
  importDraft.importing = false;
  if (analysis.job !== null) {
    analysis.finish(analysis.job, 'cancelled');
  }
  analysis.viewing = null;
  analysis.unseen = {};
  analysis.notices = [];
  ledger.accounts = [];
  ledger.selectableAccounts = [];
  ledger.allAccounts = [];
  await db.delete();
});

async function load(lines = ['alpha', 'beta']) {
  const result = await importDraft.loadFile(csv(lines));
  expect(importDraft.rows.length).toBe(lines.length);
  return result;
}

async function prepare() {
  const prepared = await importDraft.prepareClassify();
  expect(prepared).not.toBeNull();
  return prepared!;
}

describe('状態の保持', () => {
  test('読み込んだ行・ファイル名・ハッシュが store に残る', async () => {
    expect(await load()).toBe('clear-input');
    expect(importDraft.fileName).toBe('a.csv');
    expect(importDraft.fileHash).toMatch(/^[0-9a-f]{64}$/);
    expect(importDraft.rows.map((r) => r.description)).toEqual(['alpha', 'beta']);
    expect(importDraft.dirty).toBe(true);
    expect(hasUnloadRisk()).toBe(true);
  });

  test('reset で行とファイル情報を消す', async () => {
    await load();
    importDraft.reset();
    expect(importDraft.rows).toEqual([]);
    expect(importDraft.fileName).toBe('');
    expect(importDraft.fileHash).toBe('');
    expect(importDraft.dirty).toBe(false);
  });

  test('取込中は未保存として数えない', async () => {
    await load();
    importDraft.importing = true;
    expect(importDraft.dirty).toBe(false);
  });
});

describe('分類', () => {
  test('提案が行に入り、状況文言と通知が付く', async () => {
    await load();
    await importDraft.runClassify(await prepare());
    expect(importDraft.rows.map((r) => r.counterpartAccountCode)).toEqual(['5200', '5200']);
    expect(importDraft.rows.map((r) => r.llmConfidence)).toEqual(['high', 'low']);
    expect(importDraft.llmStatus).not.toBe('');
    expect(analysis.busy).toBe(false);
    expect(analysis.unseen.classify).toBe('done');
  });

  test('解析中は 2 件目の準備を断る', async () => {
    await load();
    const gate = deferred<unknown>();
    adapterRef.generateJson = () => gate.promise;
    const running = importDraft.runClassify(await prepare());
    expect(await importDraft.prepareClassify()).toBeNull();
    gate.resolve(SUGGEST_ALL);
    await running;
  });

  test.each(['クラウドの経路', '端末内の経路'])(
    '待っている間に利用者が選んだ科目は上書きせず、件数にも数えない（%s）',
    async (path) => {
      await load();
      const answer = async () => {
        importDraft.rows[0]!.counterpartAccountCode = '5170';
        return SUGGEST_ALL;
      };
      if (path === '端末内の経路') {
        adapterRef.runDataTask = answer;
      } else {
        adapterRef.generateJson = answer;
      }
      await importDraft.runClassify(await prepare());
      expect(importDraft.rows.map((r) => r.counterpartAccountCode)).toEqual(['5170', '5200']);
      expect(importDraft.llmStatus).toBe(m.import_llm_status({ count: 1, high: 0, low: 1 }));
    },
  );

  test('失敗はエラーとして持つ', async () => {
    await load();
    adapterRef.generateJson = async () => {
      throw new Error('boom');
    };
    await importDraft.runClassify(await prepare());
    expect(importDraft.error).toBe('boom');
    expect(analysis.unseen.classify).toBe('failed');
  });

  test('端末内の経路で全行が失敗したら、理由を出して失敗にする', async () => {
    await load();
    adapterRef.runDataTask = async () => ({
      classifications: [
        { ref: '0', accountCode: '', confidence: 'none', reason: '', status: 'failed' },
        { ref: '1', accountCode: '', confidence: 'none', reason: '', status: 'failed' },
      ],
      limit: 'ended',
    });
    await importDraft.runClassify(await prepare());
    expect(importDraft.error).toBe(m.error_apple_ai_run_5());
    expect(importDraft.llmStatus).toContain(m.import_llm_status_failed({ failed: 2 }));
    expect(analysis.unseen.classify).toBe('failed');
  });
});

describe('問い合わせを分けた分類', () => {
  const lines = (count: number) => Array.from({ length: count }, (_, i) => `行${i}`);
  const refsOf = (prompt: string) =>
    [...prompt.matchAll(/^\{"ref":"(\d+)"/gm)].map((match) => match[1]!);
  const answer = (prompt: string) => ({
    classifications: refsOf(prompt).map((ref) => ({
      ref,
      accountCode: '5200',
      confidence: 'high',
    })),
  });

  test('途中の失敗は、入った行を残して件数と理由を出す', async () => {
    await load(lines(100));
    let calls = 0;
    adapterRef.generateJson = async (prompt) => {
      calls += 1;
      if (calls === 2) {
        throw new Error('boom');
      }
      return answer(prompt);
    };
    await importDraft.runClassify(await prepare());
    expect(calls).toBe(3);
    expect(importDraft.rows.filter((r) => r.counterpartAccountCode === '5200')).toHaveLength(60);
    expect(importDraft.llmStatus).toBe(
      `${m.import_llm_status({ count: 60, high: 60, low: 0 })} ${m.import_llm_status_failed({ failed: 40 })}`,
    );
    expect(importDraft.error).toBe('boom');
  });

  test('取消しの前に終わった問い合わせの行は残る', async () => {
    await load(lines(50));
    let calls = 0;
    adapterRef.generateJson = (prompt, _image, options) => {
      calls += 1;
      return calls === 1
        ? Promise.resolve(answer(prompt))
        : new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          });
    };
    const running = importDraft.runClassify(await prepare());
    await vi.waitFor(() => expect(calls).toBe(2));
    analysis.cancel();
    await running;
    expect(importDraft.rows.filter((r) => r.counterpartAccountCode === '5200')).toHaveLength(40);
    expect(importDraft.error).toBe('');
    expect(analysis.unseen.classify).toBeUndefined();
  });

  test('長すぎる摘要の行は送らず、呼び出しの失敗とは別に数える', async () => {
    await load(['短い', '長'.repeat(501)]);
    adapterRef.generateJson = async (prompt) => {
      expect(refsOf(prompt)).toEqual(['0']);
      return answer(prompt);
    };
    await importDraft.runClassify(await prepare());
    expect(importDraft.llmStatus).toBe(
      `${m.import_llm_status({ count: 1, high: 1, low: 0 })} ${m.import_llm_status_too_long({ count: 1, max: 500 })}`,
    );
    expect(importDraft.error).toBe('');
    expect(analysis.unseen.classify).toBe('done');
  });
});

describe('補助科目と重複の判定', () => {
  async function importEarlier() {
    await db.accounts.bulkAdd([
      ...ACCOUNTS,
      { code: '1130', year: 2026, name: '普通預金', category: 'asset', displayOrder: 2 },
    ]);
    await commitImport(
      {
        parserName: 'parser-a',
        fileName: 'earlier.csv',
        fileHash: 'earlier',
        knownAccountCode: '1130',
        knownSubAccountId: 'subA',
      },
      [
        {
          transaction: {
            date: '2026-01-01',
            description: 'alpha',
            amount: '1000',
            side: 'credit',
            rawRow: {},
          },
          counterpartAccountCode: '5200',
        },
      ],
    );
  }

  test('読み込みは選んである補助科目で判定する', async () => {
    await importEarlier();
    await importDraft.selectKnownSubAccount('subB');
    await load();
    expect(importDraft.rows.map((r) => r.skip)).toEqual([false, false]);
    expect(importDraft.duplicateNotice).toBe('');
  });

  test('後から選ぶと判定し直し、判定の変わらない行の除外は残す', async () => {
    await importEarlier();
    await load();
    expect(importDraft.rows.map((r) => r.overlap)).toEqual(['csv', undefined]);
    importDraft.rows[1]!.skip = true;
    await importDraft.selectKnownSubAccount('subB');
    expect(importDraft.rows.map((r) => r.skip)).toEqual([false, true]);
    expect(importDraft.duplicateNotice).toBe('');
    await importDraft.selectKnownSubAccount('subA');
    expect(importDraft.rows.map((r) => r.skip)).toEqual([true, true]);
    expect(importDraft.duplicateNotice).toBe(m.import_overlap_notice({ count: 1 }));
  });

  test('遅れて届いた判定は使わない', async () => {
    await importEarlier();
    await load();
    // 先に始めた判定を、後の判定より遅く終わらせる
    const gate = deferred<void>();
    const list = db.invoices.toArray.bind(db.invoices);
    const spy = vi
      .spyOn(db.invoices, 'toArray')
      .mockImplementationOnce((() => gate.promise.then(() => list())) as typeof list);
    const stale = importDraft.selectKnownSubAccount('subB');
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await importDraft.selectKnownSubAccount('subA');
    gate.resolve();
    await stale;
    expect(importDraft.rows.map((r) => r.skip)).toEqual([true, false]);
  });

  test('読み込みの途中で選び直しても、最後に選んだ補助科目で判定する', async () => {
    await importEarlier();
    await importDraft.selectKnownSubAccount('subB');
    const gate = deferred<void>();
    const list = db.vendors.toArray.bind(db.vendors);
    const spy = vi
      .spyOn(db.vendors, 'toArray')
      .mockImplementationOnce((() => gate.promise.then(() => list())) as typeof list);
    const loading = load();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await importDraft.selectKnownSubAccount('subA');
    gate.resolve();
    await loading;
    expect(importDraft.rows.map((r) => r.skip)).toEqual([true, false]);
    expect(importDraft.duplicateNotice).toBe(m.import_overlap_notice({ count: 1 }));
  });

  test('取り込み元を替えると、選んだ補助科目は残らない', async () => {
    await importDraft.selectKnownSubAccount('subA');
    importDraft.selectedParserName = 'parser-b';
    expect(importDraft.knownSubAccountId).toBe('');
  });
});

describe('取消し', () => {
  test('中止できる経路は reject の時点で手放し、エラーも提案も残さない', async () => {
    await load();
    adapterRef.generateJson = (_p, _i, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    const running = importDraft.runClassify(await prepare());
    await vi.waitFor(() => expect(analysis.isRunning('classify')).toBe(true));
    analysis.cancel();
    await running;
    expect(analysis.busy).toBe(false);
    expect(importDraft.error).toBe('');
    expect(importDraft.rows.every((r) => r.counterpartAccountCode === '')).toBe(true);
  });

  test('中止できない経路は終わるまで「取消中」で、戻った提案は捨てる', async () => {
    await load();
    const gate = deferred<unknown>();
    adapterRef.generateJson = () => gate.promise;
    const running = importDraft.runClassify(await prepare());
    analysis.cancel();
    expect(analysis.isCancelling('classify')).toBe(true);
    expect(analysis.begin('receipt')).toBeNull();
    gate.resolve(SUGGEST_ALL);
    await running;
    expect(analysis.busy).toBe(false);
    expect(importDraft.rows.every((r) => r.counterpartAccountCode === '')).toBe(true);
    expect(analysis.unseen.classify).toBeUndefined();
  });
});

describe('入力の保護', () => {
  test('分類中は新しい CSV の読み込みを store が拒否する', async () => {
    await load();
    const gate = deferred<unknown>();
    adapterRef.generateJson = () => gate.promise;
    const running = importDraft.runClassify(await prepare());
    const hashBefore = importDraft.fileHash;
    expect(await importDraft.loadFile(csv(['other'], 'b.csv'))).toBe('rejected');
    expect(importDraft.fileHash).toBe(hashBefore);
    expect(importDraft.rows.map((r) => r.description)).toEqual(['alpha', 'beta']);
    analysis.cancel();
    expect(await importDraft.loadFile(csv(['other'], 'b.csv'))).toBe('rejected');
    gate.resolve(SUGGEST_ALL);
    await running;
    expect(await importDraft.loadFile(csv(['other'], 'b.csv'))).toBe('clear-input');
  });

  test('ロックを迂回して fileHash が変わっても、古い分類の提案は書き込まれない', async () => {
    await load();
    const gate = deferred<unknown>();
    adapterRef.generateJson = () => gate.promise;
    const running = importDraft.runClassify(await prepare());
    importDraft.fileHash = 'another-file-hash';
    gate.resolve(SUGGEST_ALL);
    await running;
    expect(importDraft.rows.every((r) => r.counterpartAccountCode === '')).toBe(true);
    expect(importDraft.llmStatus).toBe('');
    expect(analysis.busy).toBe(false);
  });

  test('準備のあとでファイルが変わっていたら実行を始めない', async () => {
    await load();
    const prepared = await prepare();
    importDraft.fileHash = 'another-file-hash';
    await importDraft.runClassify(prepared);
    expect(analysis.busy).toBe(false);
    expect(importDraft.rows.every((r) => r.counterpartAccountCode === '')).toBe(true);
  });

  test('分類中の reset は分類を取り消す', async () => {
    await load();
    const gate = deferred<unknown>();
    adapterRef.generateJson = () => gate.promise;
    const running = importDraft.runClassify(await prepare());
    importDraft.reset();
    expect(analysis.isCancelling('classify')).toBe(true);
    gate.resolve(SUGGEST_ALL);
    await running;
    expect(importDraft.rows).toEqual([]);
  });
});
