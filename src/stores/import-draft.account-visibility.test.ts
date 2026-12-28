import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import type { Account } from '../db/types';
import { counterpartCandidates } from '../domain/llm-classify';
import type { CsvParser } from '../parsers/types';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
// 科目の表示を絞っても、取込の税率と分類候補が変わらないことを、本物の ledger で確かめる。

const { parser } = vi.hoisted(() => {
  const parser: CsvParser = {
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
  return { parser };
});

vi.mock('./csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('./csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parser]) };
});

vi.mock('../lib/llm-adapter', () => {
  const adapter = { external: false, destinationHost: '', generateJson: async () => ({}) };
  return {
    createLlmAdapter: async () => adapter,
    createLlmAdapterWithConfig: async () => ({
      adapter,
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
const { ledger } = await import('./ledger.svelte');

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  // 5200 は手動で無効、5120 はプロフィール未設定で非表示
  await db.accounts.bulkAdd(
    ACCOUNTS_2026.map((a) => (a.code === '5200' ? { ...a, isActive: false } : a)),
  );
  ledger.switchYear(2026);
  await waitFor(
    () =>
      ledger.allAccounts.length === ACCOUNTS_2026.length &&
      !ledger.accounts.some((a) => a.code === '5200') &&
      ledger.parserRules.length === 0 &&
      ledger.vendors.length === 0,
  );
  importDraft.selectedParserName = 'parser-a';
});

afterEach(() => {
  importDraft.reset();
});

const file = (lines: string[]) => new File([lines.join('\n')], 'a.csv', { type: 'text/csv' });

describe('非表示の科目と CSV 取込', () => {
  test('ルールと取引先が指す非表示の 10% の科目には 10% が入る', async () => {
    await db.parserRules.add({
      id: 'r1',
      matchType: 'description-includes',
      pattern: 'alpha',
      accountCode: '5200',
      priority: 1,
      hitCount: 0,
    });
    await db.vendors.add({ id: 'v1', name: 'beta', defaultAccountCode: '5200' });
    await waitFor(() => ledger.parserRules.length === 1 && ledger.vendors.length === 1);

    await importDraft.loadFile(file(['alpha', 'beta']));

    expect(importDraft.rows.map((r) => [r.counterpartAccountCode, r.taxRate])).toEqual([
      ['5200', 0.1],
      ['5200', 0.1],
    ]);
  });

  test('分類候補は、手動で切っていない科目すべてのまま', async () => {
    await importDraft.loadFile(file(['gamma']));
    const prepared = await importDraft.prepareClassify();
    const [group] = await (
      importDraft as unknown as {
        buildGroups: (p: typeof prepared) => Promise<{ candidateAccounts: Account[] }[]>;
      }
    ).buildGroups(prepared);

    const untouched = ledger.allAccounts.filter((a) => a.isActive !== false);
    expect(group!.candidateAccounts).toEqual(
      counterpartCandidates(untouched, '1130', 'credit', false),
    );
    const codes = group!.candidateAccounts.map((a) => a.code);
    expect(codes).toContain('5120');
    expect(codes).not.toContain('5200');
    expect(ledger.accounts.map((a) => a.code)).not.toContain('5120');
  });
});
