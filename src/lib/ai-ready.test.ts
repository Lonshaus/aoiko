import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { aiReady } from './ai-ready';
import { setSetting } from './settings';

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete();
});

describe('aiReady', () => {
  test('エンジンも鍵も選んでいなければ使えない', async () => {
    expect(await aiReady()).toBe(false);
  });

  test('鍵とモデルがそろえば使え、確かめるだけでは通信しない', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await setSetting('geminiApiKey', 'test-key');
    expect(await aiReady()).toBe(false);
    await setSetting('geminiModel', 'gemini-2.5-flash');
    expect(await aiReady()).toBe(true);
    await setSetting('aiEngine', 'openai-compatible');
    expect(await aiReady()).toBe(false);
    await setSetting('openaiBaseUrl', 'http://localhost:1/v1');
    await setSetting('openaiClassifyModel', 'm');
    expect(await aiReady()).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  test('OS 内蔵の AI は、使えると答えた端末だけ', async () => {
    await setSetting('aiEngine', 'apple-ai');
    expect(await aiReady()).toBe(false);
    for (const [code, ready] of [
      [0, true],
      [2, false],
      [4, false],
    ] as const) {
      vi.stubGlobal('window', { __aoikoNative: { appleAiAvailability: async () => code } });
      expect(await aiReady()).toBe(ready);
    }
  });

  test('この環境に無いエンジンと知らないエンジンは使えない', async () => {
    await setSetting('aiEngine', 'chrome-ai');
    expect(await aiReady()).toBe(false);
    await setSetting('aiEngine', 'unknown' as 'gemini');
    expect(await aiReady()).toBe(false);
  });
});
