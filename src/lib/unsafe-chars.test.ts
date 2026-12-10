import { describe, expect, test } from 'vitest';
import {
  DISPLAY_UNSAFE_CHARS,
  hasDisplayUnsafeChars,
  hasUnsafeChars,
  replaceDisplayUnsafeChars,
  UNSAFE_CHARS,
} from './unsafe-chars';
import { UNSAFE_CHARS as REEXPORTED } from '../domain/data-check';

const UNSAFE = [
  '\u0000',
  '\t',
  '\n',
  '\r',
  '\u001f',
  '\u007f',
  '\u0085',
  '\u200e',
  '\u200f',
  '\u202a',
  '\u202c',
  '\u202e',
  '\u2066',
  '\u2069',
];
const SAFE = ['', 'abc', '三井住友カード', '{value}回目', ' / ', '\u3000', '\u200d', '\u2070'];

describe('hasUnsafeChars', () => {
  test.each(UNSAFE)('制御文字・双方向の制御文字 %j を含めば true', (c) => {
    expect(hasUnsafeChars(c)).toBe(true);
    expect(hasUnsafeChars(`前${c}後`)).toBe(true);
  });

  test.each(SAFE)('%j は false', (s) => {
    expect(hasUnsafeChars(s)).toBe(false);
  });

  test('同じ入力を繰り返し判定しても結果が変わらない', () => {
    const unsafe = '店名\u202e';
    expect(Array.from({ length: 5 }, () => hasUnsafeChars(unsafe))).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(Array.from({ length: 5 }, () => hasUnsafeChars('店名'))).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  test('UNSAFE_CHARS の lastIndex が進んでいても結果は変わらない', () => {
    UNSAFE_CHARS.lastIndex = 3;
    expect(hasUnsafeChars('\u202e')).toBe(true);
    UNSAFE_CHARS.lastIndex = 0;
  });
});

describe('UNSAFE_CHARS', () => {
  test('g 付きのまま置換に使える', () => {
    expect('a\u202eb\u0000c'.replace(UNSAFE_CHARS, '?')).toBe('a?b?c');
  });

  test('data-check から同じパターンを再エクスポートしている', () => {
    expect(REEXPORTED).toBe(UNSAFE_CHARS);
  });
});

describe('DISPLAY_UNSAFE_CHARS（表示用）', () => {
  test('UNSAFE_CHARS の文字に U+061C だけを足した集合', () => {
    const differs: number[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) {
        continue;
      }
      const c = String.fromCodePoint(cp);
      if (hasDisplayUnsafeChars(c) !== (hasUnsafeChars(c) || cp === 0x061c)) {
        differs.push(cp);
      }
    }
    expect(differs).toEqual([]);
    expect(hasDisplayUnsafeChars('\u061c')).toBe(true);
    expect(hasUnsafeChars('\u061c')).toBe(false);
  });

  test.each([...UNSAFE, '\u061c'])('%j を U+FFFD に置き換える', (c) => {
    expect(replaceDisplayUnsafeChars(`前${c}後${c}`)).toBe('前\ufffd後\ufffd');
  });

  test.each(SAFE)('%j はそのまま', (s) => {
    expect(replaceDisplayUnsafeChars(s)).toBe(s);
    expect(hasDisplayUnsafeChars(s)).toBe(false);
  });

  test('lastIndex が進んでいても判定と置換の結果は変わらない', () => {
    DISPLAY_UNSAFE_CHARS.lastIndex = 3;
    expect(hasDisplayUnsafeChars('\u202e')).toBe(true);
    expect(replaceDisplayUnsafeChars('ab\u202ec')).toBe('ab\ufffdc');
    DISPLAY_UNSAFE_CHARS.lastIndex = 0;
  });
});
