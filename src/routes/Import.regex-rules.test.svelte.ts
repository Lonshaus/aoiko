import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { DISPLAY_UNSAFE_CHARS } from '../lib/unsafe-chars';
import type { CsvParser } from '../parsers/types';
import { m } from '../paraglide/messages';
import type { RowState } from '../stores/import-draft.svelte';
// 正規表現ルールの警告・評価中の表示・判定できなかった行の印が、下書きの状態から描かれること。
const { parserA } = vi.hoisted(() => {
  const parserA: CsvParser = {
    name: 'parser-a',
    displayName: 'パーサーA',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: () => [],
  };
  return { parserA };
});

vi.mock('../stores/csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('../stores/csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parserA]) };
});

const { default: Import } = await import('./Import.svelte');
const { importDraft } = await import('../stores/import-draft.svelte');

function row(description: string, extra: Partial<RowState> = {}): RowState {
  return {
    transaction: { date: '2026-01-01', description, amount: '1000', side: 'debit', rawRow: {} },
    counterpartAccountCode: '',
    counterpartSubAccountId: '',
    description,
    skip: false,
    matchedRuleId: '',
    vendorMatched: false,
    llmConfidence: '',
    taxRate: 0,
    invoiceCompliant: false,
    ...extra,
  };
}

let container: HTMLElement;
let instance: Record<string, unknown> | undefined;

function text(): string {
  return container.textContent ?? '';
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Import, { target: container, props: {} });
  flushSync();
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container.remove();
  importDraft.reset();
  importDraft.regexRunning = false;
  await db.delete();
});

describe('時間がかかりすぎたルールの警告', () => {
  test('パターンは先頭 40 文字に「…」を付けて出し、判定できなかった件数を添える', () => {
    const long = `${'(a+)+'.repeat(10)}$`;
    importDraft.ruleTimeouts = [
      { pattern: long, count: 3 },
      { pattern: '^(x+)+y', count: 1 },
    ];
    flushSync();
    const expectedShort = `${Array.from(long).slice(0, 40).join('')}…`;
    expect(text()).toContain(m.import_regex_timeout_warning({ pattern: expectedShort, count: 3 }));
    expect(text()).toContain(m.import_regex_timeout_warning({ pattern: '^(x+)+y', count: 1 }));
    expect(text()).not.toContain(long);
    expect(m.import_regex_timeout_warning({ pattern: 'P', count: 3 })).toContain('P');
  });

  test('ちょうど 40 文字のパターンと、サロゲートペアを含むパターンは文字の途中で切らない', () => {
    const forty = 'b'.repeat(40);
    const astral = '🍣'.repeat(45);
    importDraft.ruleTimeouts = [
      { pattern: forty, count: 1 },
      { pattern: astral, count: 2 },
    ];
    flushSync();
    expect(text()).toContain(m.import_regex_timeout_warning({ pattern: forty, count: 1 }));
    expect(text()).toContain(
      m.import_regex_timeout_warning({ pattern: `${'🍣'.repeat(40)}…`, count: 2 }),
    );
  });

  test('警告が無ければ何も出さない', () => {
    const head = m
      .import_regex_timeout_warning({ pattern: '\u0000', count: 0 })
      .split('\u0000')[0]!;
    expect(head.length).toBeGreaterThan(0);
    expect(text()).not.toContain(head);
    expect(text()).not.toContain(m.import_regex_unavailable_warning());
  });
});

describe('worker を使えなかったとき・正しくない正規表現のルール', () => {
  test('worker を使えなかった警告を出す', () => {
    importDraft.regexUnavailable = true;
    flushSync();
    expect(text()).toContain(m.import_regex_unavailable_warning());
  });

  test('使っていないルールのパターンを知らせる', () => {
    importDraft.invalidRegexPatterns = ['(', '[a-'];
    flushSync();
    expect(text()).toContain(m.import_regex_invalid_note({ patterns: '( / [a-' }));
  });
});

describe('評価中の表示', () => {
  test('store が評価中のあいだだけ出す', () => {
    expect(text()).not.toContain(m.import_regex_running());
    importDraft.regexRunning = true;
    flushSync();
    expect(text()).toContain(m.import_regex_running());
    importDraft.regexRunning = false;
    flushSync();
    expect(text()).not.toContain(m.import_regex_running());
  });
});

describe('判定できなかった行の印', () => {
  test('判定できなかった行にだけ印を付ける', () => {
    importDraft.rows = [
      row('slow', { ruleUndetermined: true }),
      row('plain'),
      row('rule', { counterpartAccountCode: '5200', matchedRuleId: 'r' }),
    ];
    flushSync();
    const cells = Array.from(container.querySelectorAll('tbody tr')).map(
      (tr) => tr.textContent ?? '',
    );
    expect(cells).toHaveLength(3);
    expect(cells[0]).toContain(m.import_badge_rule_undetermined());
    expect(cells[1]).not.toContain(m.import_badge_rule_undetermined());
    expect(cells[2]).not.toContain(m.import_badge_rule_undetermined());
    expect(cells[2]).toContain(m.import_badge_rule());
    const badge = Array.from(container.querySelectorAll('tbody span')).find(
      (s) => s.textContent?.trim() === m.import_badge_rule_undetermined(),
    );
    expect(badge?.getAttribute('title')).toBe(m.import_badge_rule_undetermined_title());
  });
});

describe('パターンを縮めるときの境界', () => {
  test('サロゲートペアちょうど 40 文字はそのまま、41 文字は 40 文字に「…」', () => {
    const forty = '🍣'.repeat(40);
    const fortyOne = '🍣'.repeat(41);
    importDraft.ruleTimeouts = [
      { pattern: forty, count: 1 },
      { pattern: fortyOne, count: 2 },
    ];
    importDraft.invalidRegexPatterns = [forty, fortyOne];
    flushSync();
    expect(text()).toContain(m.import_regex_timeout_warning({ pattern: forty, count: 1 }));
    expect(text()).toContain(m.import_regex_timeout_warning({ pattern: `${forty}…`, count: 2 }));
    expect(text()).toContain(m.import_regex_invalid_note({ patterns: `${forty} / ${forty}…` }));
  });

  test('BMP の 40 文字の後にサロゲートペアが 1 文字あれば、40 文字に「…」', () => {
    const pattern = `${'b'.repeat(40)}🍣`;
    importDraft.ruleTimeouts = [{ pattern, count: 1 }];
    importDraft.invalidRegexPatterns = [pattern];
    flushSync();
    const short = `${'b'.repeat(40)}…`;
    expect(text()).toContain(m.import_regex_timeout_warning({ pattern: short, count: 1 }));
    expect(text()).toContain(m.import_regex_invalid_note({ patterns: short }));
  });

  test('200 万文字のパターンも先頭 40 文字に「…」を付けて出し、全体を文字に分けない', () => {
    const huge = `${'🍣'.repeat(20)}${'x'.repeat(2_000_000 - 40)}`;
    expect(huge.length).toBe(2_000_000);
    const split: number[] = [];
    const nativeFrom = Array.from;
    const spy = vi.spyOn(Array, 'from').mockImplementation(((...args: unknown[]) => {
      if (typeof args[0] === 'string') {
        split.push(args[0].length);
      }
      return Reflect.apply(nativeFrom, Array, args) as unknown;
    }) as typeof Array.from);
    try {
      importDraft.ruleTimeouts = [{ pattern: huge, count: 1 }];
      importDraft.invalidRegexPatterns = [huge];
      flushSync();
    } finally {
      spy.mockRestore();
    }
    const short = `${'🍣'.repeat(20)}${'x'.repeat(20)}…`;
    expect(text()).toContain(m.import_regex_timeout_warning({ pattern: short, count: 1 }));
    expect(text()).toContain(m.import_regex_invalid_note({ patterns: short }));
    expect(text().length).toBeLessThan(100_000);
    expect(split.length).toBeGreaterThan(0);
    expect(split.filter((length) => length > 81)).toEqual([]);
  });
});

describe('表示を崩す文字と件数の上限', () => {
  // 向きの記号を文字列リテラルに書くと Svelte のコンパイラが警告するため、符号位置から作る。
  const ch = (cp: number) => String.fromCharCode(cp);
  const RAW = [
    `${ch(0x202e)}(abc`,
    `${ch(0x2066)}[x`,
    `a${ch(0)}(`,
    `${ch(0x200f)}(`,
    `${ch(0x061c)}(`,
  ];
  const SHOWN = ['\ufffd(abc', '\ufffd[x', 'a\ufffd(', '\ufffd(', '\ufffd('];
  const hasUnsafe = (s: string) => new RegExp(DISPLAY_UNSAFE_CHARS.source, 'u').test(s);

  test('使っていないルールの知らせでは、向きの記号や制御文字を U+FFFD にして出す', () => {
    importDraft.invalidRegexPatterns = RAW;
    flushSync();
    // 置き換えると同じになる 2 件は 1 件にまとめて出す。
    expect(text()).toContain(
      m.import_regex_invalid_note({ patterns: [...new Set(SHOWN)].join(' / ') }),
    );
    expect(text()).not.toContain(m.import_regex_invalid_note({ patterns: SHOWN.join(' / ') }));
    expect(hasUnsafe(text())).toBe(false);
  });

  test('時間がかかりすぎたルールの警告でも同じく置き換える', () => {
    importDraft.ruleTimeouts = RAW.map((pattern, i) => ({ pattern, count: i + 1 }));
    flushSync();
    SHOWN.forEach((pattern, i) => {
      expect(text()).toContain(m.import_regex_timeout_warning({ pattern, count: i + 1 }));
    });
    expect(hasUnsafe(text())).toBe(false);
  });

  test('先頭 40 文字の中の向きの記号は置き換え、40 文字より後ろのものは切り捨てる', () => {
    const inside = `${'b'.repeat(10)}${ch(0x202e)}${'c'.repeat(35)}`;
    const beyond = `${'d'.repeat(40)}${ch(0x202e)}`;
    importDraft.invalidRegexPatterns = [inside, beyond];
    importDraft.ruleTimeouts = [{ pattern: beyond, count: 1 }];
    flushSync();
    const insideShown = `${'b'.repeat(10)}\ufffd${'c'.repeat(29)}…`;
    const beyondShown = `${'d'.repeat(40)}…`;
    expect(text()).toContain(
      m.import_regex_invalid_note({ patterns: `${insideShown} / ${beyondShown}` }),
    );
    expect(text()).toContain(m.import_regex_timeout_warning({ pattern: beyondShown, count: 1 }));
    expect(hasUnsafe(text())).toBe(false);
  });

  test('5 件までなら「ほか」を付けない', () => {
    importDraft.invalidRegexPatterns = ['(1', '(2', '(3', '(4', '(5'];
    flushSync();
    expect(text()).toContain(m.import_regex_invalid_note({ patterns: '(1 / (2 / (3 / (4 / (5' }));
    expect(text()).not.toContain('ほか');
  });

  test('6 件なら先頭 5 件と「ほか 1 件」', () => {
    importDraft.invalidRegexPatterns = ['(1', '(2', '(3', '(4', '(5', '(6'];
    flushSync();
    expect(m.import_regex_invalid_more({ count: 1 })).toBe('ほか 1 件');
    expect(text()).toContain(
      m.import_regex_invalid_note({ patterns: '(1 / (2 / (3 / (4 / (5 / ほか 1 件' }),
    );
    expect(text()).not.toContain('(6');
  });

  test('10,000 件でも残りの件数を正確に出し、表示は短いまま', () => {
    importDraft.invalidRegexPatterns = Array.from({ length: 10_000 }, (_, i) => `(${i}`);
    flushSync();
    expect(text()).toContain(
      m.import_regex_invalid_note({ patterns: '(0 / (1 / (2 / (3 / (4 / ほか 9995 件' }),
    );
    const note = Array.from(container.querySelectorAll('div')).find((d) =>
      d.textContent?.includes('ほか 9995 件'),
    );
    expect(note?.textContent?.length ?? Infinity).toBeLessThan(400);
    expect(text().length).toBeLessThan(5000);
  });

  test('同じパターンのルールが 3 件あっても 1 回だけ出す', () => {
    importDraft.invalidRegexPatterns = ['[a-', '[a-', '[a-'];
    flushSync();
    expect(text()).toContain(m.import_regex_invalid_note({ patterns: '[a-' }));
    expect(text().split('[a-')).toHaveLength(2);
  });
});

describe('判定できなかった行の印と相手科目', () => {
  function badgeIn(i: number): boolean {
    const tr = container.querySelectorAll('tbody tr')[i];
    return (tr?.textContent ?? '').includes(m.import_badge_rule_undetermined());
  }

  test('相手科目を選んだら印を消し、空に戻したらまた出す。フラグは残す', () => {
    importDraft.rows = [row('slow', { ruleUndetermined: true }), row('plain')];
    flushSync();
    expect(badgeIn(0)).toBe(true);
    importDraft.rows[0]!.counterpartAccountCode = '5200';
    flushSync();
    expect(badgeIn(0)).toBe(false);
    expect(importDraft.rows[0]!.ruleUndetermined).toBe(true);
    importDraft.rows[0]!.counterpartAccountCode = '';
    flushSync();
    expect(badgeIn(0)).toBe(true);
    expect(badgeIn(1)).toBe(false);
  });
});
