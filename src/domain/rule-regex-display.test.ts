import { describe, expect, test } from 'vitest';
import { DISPLAY_UNSAFE_CHARS } from '../lib/unsafe-chars';
import {
  displayPattern,
  INVALID_PATTERN_LIST_LIMIT,
  invalidPatternList,
  shortPattern,
} from './rule-regex-display';

const UNSAFE_TEST = new RegExp(DISPLAY_UNSAFE_CHARS.source, 'u');

describe('shortPattern', () => {
  test('40 文字までそのまま、41 文字目からは 40 文字に「…」。サロゲートペアは 1 文字として数える', () => {
    expect(shortPattern('b'.repeat(40))).toBe('b'.repeat(40));
    expect(shortPattern('b'.repeat(41))).toBe(`${'b'.repeat(40)}…`);
    expect(shortPattern('🍣'.repeat(40))).toBe('🍣'.repeat(40));
    expect(shortPattern('🍣'.repeat(41))).toBe(`${'🍣'.repeat(40)}…`);
    expect(shortPattern(`${'b'.repeat(40)}🍣`)).toBe(`${'b'.repeat(40)}…`);
  });
});

describe('displayPattern', () => {
  test.each([
    ['\u202e(abc', '\ufffd(abc'],
    ['\u2066[x', '\ufffd[x'],
    ['a\u0000(', 'a\ufffd('],
    ['\u200f(', '\ufffd('],
    ['\u061c(', '\ufffd('],
  ])('%j は %j と表示する', (pattern, shown) => {
    expect(displayPattern(pattern)).toBe(shown);
    expect(UNSAFE_TEST.test(displayPattern(pattern))).toBe(false);
  });

  test('先頭 40 文字の中の向きの記号は置き換え、40 文字より後ろのものは切り捨てる', () => {
    expect(displayPattern(`${'b'.repeat(39)}\u202e`)).toBe(`${'b'.repeat(39)}\ufffd`);
    expect(displayPattern(`${'b'.repeat(39)}\u202exyz`)).toBe(`${'b'.repeat(39)}\ufffd…`);
    expect(displayPattern(`${'b'.repeat(40)}\u202e`)).toBe(`${'b'.repeat(40)}…`);
  });

  test('置き換える文字が無ければ shortPattern と同じ', () => {
    for (const p of ['(', '[a-', `${'(a+)+'.repeat(10)}$`, '🍣'.repeat(41)]) {
      expect(displayPattern(p)).toBe(shortPattern(p));
    }
  });
});

describe('invalidPatternList', () => {
  const patterns = (n: number) => Array.from({ length: n }, (_, i) => `(${i}`);

  test('5 件までは全部出し、残りの件数は 0', () => {
    expect(INVALID_PATTERN_LIST_LIMIT).toBe(5);
    expect(invalidPatternList(patterns(5))).toEqual({ shown: patterns(5), more: 0 });
  });

  test('6 件なら先頭 5 件と、残り 1 件', () => {
    expect(invalidPatternList(patterns(6))).toEqual({ shown: patterns(5), more: 1 });
  });

  test('10,000 件でも出すのは 5 件で、残りの件数は正確', () => {
    const { shown, more } = invalidPatternList(patterns(10_000));
    expect(shown).toEqual(patterns(5));
    expect(more).toBe(9995);
  });

  test('同じパターンは 1 回だけ数え、最初に出た順に並べる', () => {
    expect(invalidPatternList(['(', '[a-', '(', '(', '[a-'])).toEqual({
      shown: ['(', '[a-'],
      more: 0,
    });
  });

  test('出すパターンは切り詰めて表示用に置き換える', () => {
    expect(invalidPatternList(['\u202e(abc', 'b'.repeat(41)]).shown).toEqual([
      '\ufffd(abc',
      `${'b'.repeat(40)}…`,
    ]);
  });

  test('表示用に置き換えると同じになるパターンは 1 つにまとめる', () => {
    expect(invalidPatternList(['\u200f(', '\u061c('])).toEqual({ shown: ['\ufffd('], more: 0 });
  });

  test('置き換えて同じになるものがあれば、残りの件数もその数え方で出す', () => {
    const list = ['\u200f(', '\u061c(', '(1', '(2', '(3', '(4'];
    expect(invalidPatternList(list)).toEqual({
      shown: ['\ufffd(', '(1', '(2', '(3', '(4'],
      more: 0,
    });
  });

  test('40 文字より後ろだけが違うパターンは別々に出す', () => {
    const head = 'b'.repeat(40);
    expect(invalidPatternList([`${head}x(`, `${head}y(`])).toEqual({
      shown: [`${head}…`, `${head}…`],
      more: 0,
    });
  });
});
