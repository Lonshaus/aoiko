import { describe, expect, test } from 'vitest';
import { hasUnsafeChars, UNSAFE_CHARS } from './unsafe-chars';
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
