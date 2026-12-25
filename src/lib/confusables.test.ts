import { afterEach, describe, expect, test, vi } from 'vitest';
import { createSkeleton, decodeConfusables, loadSkeleton } from './confusables';
import { CONFUSABLES_DATA } from './confusables-data';

describe('decodeConfusables', () => {
  test('前の文字との差と見本の文字を 36 進で読む', () => {
    const map = decodeConfusables(`${(0x41).toString(36)}:${(0x61).toString(36)},1:1.2`);
    expect([...map]).toEqual([
      [0x41, 'a'],
      [0x42, '\u0001\u0002'],
    ]);
  });

  test('形の崩れた対応表は読まない', () => {
    expect(() => decodeConfusables('1')).toThrow();
    expect(() => decodeConfusables('1:2:3')).toThrow();
  });

  test('同梱した対応表に代表的な対応が入っている', () => {
    const map = decodeConfusables(CONFUSABLES_DATA);
    expect(map.get(0x30ab)).toBe('\u529b');
    expect(map.get(0x4e00)).toBe('\u30fc');
    expect(map.get(0x0420)).toBe('P');
    expect(map.get(0x0430)).toBe('a');
    expect(map.get(0x0049)).toBe('l');
    expect(map.size).toBeGreaterThan(6000);
  });
});

describe('createSkeleton', () => {
  const skeleton = createSkeleton(
    new Map([
      [0x0430, 'a'],
      [0x00e6, 'ae'],
    ]),
  );

  test('対応のある文字は見本へ寄せ、ない文字はそのまま残す', () => {
    expect(skeleton('p\u0430y')).toBe('pay');
    expect(skeleton('\u00e6')).toBe('ae');
    expect(skeleton('銀行')).toBe('銀行');
    expect(skeleton('')).toBe('');
  });

  test('NFD に分けてから寄せ、表示されない文字は除く', () => {
    expect(skeleton('\u00e9')).toBe('e\u0301');
    expect(skeleton('p\u200ba\u00ady\ufe0f')).toBe('pay');
  });
});

describe('loadSkeleton', () => {
  test('同梱した対応表から skeleton を作り、2 回目は同じものを返す', async () => {
    const first = await loadSkeleton();
    expect(await loadSkeleton()).toBe(first);
    expect(first('JCB\u30ab\u30fc\u30c9')).toBe(first('JCB\u529b\u4e00\u30c9'));
    expect(first('\u0420ay')).toBe(first('Pay'));
  });
});

describe('loadSkeleton の失敗', () => {
  afterEach(() => {
    vi.doUnmock('./confusables-data');
    vi.resetModules();
  });
  // loading の持ち越しを避けるため、テストごとにモジュールを読み直す。
  async function freshLoader(factory: () => Record<string, unknown>) {
    vi.resetModules();
    vi.doMock('./confusables-data', factory);
    return (await import('./confusables')).loadSkeleton;
  }

  test('対応表の読み込みに失敗したら reject し、次の呼び出しで読み直して成功する', async () => {
    let calls = 0;
    const loadSkeleton = await freshLoader(() => {
      calls += 1;
      if (calls === 1) {
        throw new Error('chunk を読めない');
      }
      return { CONFUSABLES_DATA: `${(0x41).toString(36)}:${(0x61).toString(36)}` };
    });

    await expect(loadSkeleton()).rejects.toThrow();
    const skeleton = await loadSkeleton();
    expect(skeleton('A')).toBe('a');
    expect(await loadSkeleton()).toBe(skeleton);
    expect(calls).toBe(2);
  });

  test('対応表そのものの形が正しくなかったときの失敗は覚えておき、読み直さない', async () => {
    let calls = 0;
    const loadSkeleton = await freshLoader(() => {
      calls += 1;
      return { CONFUSABLES_DATA: '1' };
    });

    const first = loadSkeleton();
    await expect(first).rejects.toThrow();
    expect(loadSkeleton()).toBe(first);
    await expect(loadSkeleton()).rejects.toThrow();
    expect(calls).toBe(1);
  });
});
