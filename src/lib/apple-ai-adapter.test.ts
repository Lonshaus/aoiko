import { afterEach, describe, expect, test, vi } from 'vitest';
import { AppleAiAdapter } from './apple-ai-adapter';
import { m } from '../paraglide/messages';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AppleAiAdapter', () => {
  test('external=false・destinationHost 空（端末外に出ない）', () => {
    const adapter = new AppleAiAdapter();
    expect(adapter.external).toBe(false);
    expect(adapter.destinationHost).toBe('');
  });

  test('プロンプト経由は拒否する（指示を上書きできる口を作らない）', async () => {
    const adapter = new AppleAiAdapter();
    await expect(adapter.generateJson('何か')).rejects.toThrow();
  });

  test('runDataTask：task を数値コードへ変換し、data を JSON 文字列で渡す', async () => {
    const appleAiRun = vi.fn(async () => '{"classifications":[]}');
    vi.stubGlobal('window', { __aoikoNative: { appleAiRun } });
    const adapter = new AppleAiAdapter();
    const result = await adapter.runDataTask('classify', { transactions: [] });
    expect(appleAiRun).toHaveBeenCalledWith(1, '{"transactions":[]}');
    expect(result).toEqual({ classifications: [] });
  });

  test('runDataTask：order は task=2', async () => {
    const appleAiRun = vi.fn(async () => '{"totalAmount":"1000","items":[]}');
    vi.stubGlobal('window', { __aoikoNative: { appleAiRun } });
    const adapter = new AppleAiAdapter();
    await adapter.runDataTask('order', { text: '注文内容' });
    expect(appleAiRun).toHaveBeenCalledWith(2, '{"text":"注文内容"}');
  });

  test('runDataTask：suggest は task=3', async () => {
    const appleAiRun = vi.fn(async () => '{"accounts":[]}');
    await new AppleAiAdapter({ appleAiRun }).runDataTask('suggest', { description: '茶' });
    expect(appleAiRun).toHaveBeenCalledWith(3, '{"description":"茶"}');
  });

  test.each([
    [1, undefined],
    [2, undefined],
    [3, undefined],
    [4, 'unusable'],
    [5, 'occupied'],
    [6, 'occupied'],
    [7, undefined],
    ['not allowed', 'unusable'],
  ])('拒否の理由 %s は、続けて送れるかどうかの区別を持つ', async (code, kind) => {
    const adapter = new AppleAiAdapter({ appleAiRun: () => Promise.reject(code) });
    await expect(adapter.runDataTask('classify', {})).rejects.toMatchObject({ kind });
  });

  test('橋渡しが無ければ拒否する', async () => {
    vi.stubGlobal('window', {});
    const adapter = new AppleAiAdapter();
    await expect(adapter.runDataTask('classify', {})).rejects.toThrow();
  });

  test.each([
    [1, /情報量が多すぎて/],
    [5, /時間内に処理できませんでした/],
    [6, /まだ終わっていません/],
    [7, /大きすぎて処理できません/],
  ])('数値コード %i の拒否はコード別の文言になる', async (code, expected) => {
    vi.stubGlobal('window', {
      __aoikoNative: {
        appleAiRun: vi.fn(async () => {
          throw code;
        }),
      },
    });
    const adapter = new AppleAiAdapter();
    await expect(adapter.runDataTask('classify', {})).rejects.toThrow(expected);
  });
  // 権限不足・未知コマンドは tauri が文字列で reject する。モデルの不調（数値コード）と
  // 混ぜると、配線ミスがモデルの限界に見えてしまう。
  test('文字列での拒否（権限不足・未知コマンド）は配線ミスと分かる文言になる', async () => {
    vi.stubGlobal('window', {
      __aoikoNative: {
        appleAiRun: vi.fn(async () => {
          throw 'plugin:aoiko-native.apple_ai_run not allowed';
        }),
      },
    });
    const adapter = new AppleAiAdapter();
    await expect(adapter.runDataTask('classify', {})).rejects.toThrow(/呼び出せませんでした/);
  });

  test('ネイティブから JSON でない文字列が返ったら拒否する', async () => {
    vi.stubGlobal('window', {
      __aoikoNative: { appleAiRun: async () => 'not json' },
    });
    const adapter = new AppleAiAdapter();
    await expect(adapter.runDataTask('classify', {})).rejects.toMatchObject({
      message: m.error_llm_response_not_json(),
    });
  });
});
