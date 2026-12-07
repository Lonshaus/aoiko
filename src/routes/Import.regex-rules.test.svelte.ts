import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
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
