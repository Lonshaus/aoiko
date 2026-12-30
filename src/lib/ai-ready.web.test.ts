import { afterEach, beforeEach, expect, test, vi } from 'vitest';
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

test('ブラウザ内蔵の AI は available のときだけ使え、モデルの取得を始めない', async () => {
  await setSetting('aiEngine', 'chrome-ai');
  expect(await aiReady()).toBe(false);
  const create = vi.fn();
  for (const [state, ready] of [
    ['available', true],
    ['downloadable', false],
  ] as const) {
    vi.stubGlobal('LanguageModel', { availability: async () => state, create });
    expect(await aiReady()).toBe(ready);
  }
  expect(create).not.toHaveBeenCalled();
});

test('OS 内蔵の AI は、この版では使えない', async () => {
  await setSetting('aiEngine', 'apple-ai');
  expect(await aiReady()).toBe(false);
});
