import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import { buildManualEntry, saveManualEntry, type ManualEntryInput } from './manual-entry';
import { emptyLine, type DraftLine } from './frequent-items';
import type { InvoiceAnswer } from './invoice-answer';
import { comparableEntry, GOLDEN_SCENARIOS } from './manual-entry.golden.test-helper';
import golden from './manual-entry.golden.fixture.json';

const line = (values: Partial<DraftLine>): DraftLine => ({ ...emptyLine(), ...values });

function input(
  debits: Partial<DraftLine>[],
  credits: Partial<DraftLine>[],
  extra: Partial<ManualEntryInput> = {},
): ManualEntryInput {
  return {
    date: '2026-03-04',
    description: '摘要',
    department: '',
    debits: debits.map(line),
    credits: credits.map(line),
    now: 1000,
    ...extra,
  };
}

describe('記帳画面が書く仕訳と同じになる', () => {
  test.each(GOLDEN_SCENARIOS.map((s) => [s.name, s] as const))('%s', (name, scenario) => {
    const { entry, lines } = buildManualEntry(
      input(scenario.debits, scenario.credits, {
        date: scenario.date,
        description: scenario.description,
        department: scenario.department,
      }),
    );
    expect(comparableEntry(entry, lines)).toEqual((golden as Record<string, unknown>)[name]);
    expect(lines.every((l) => l.entryId === entry.id)).toBe(true);
    expect([entry.createdAt, entry.confirmedAt]).toEqual([1000, 1000]);
  });
});

describe('金額と行の扱い', () => {
  test('全角と桁区切りの金額は正規の書き方で保存する', () => {
    const { lines } = buildManualEntry(
      input(
        [{ accountCode: '5200', amount: '１，２００' }],
        [{ accountCode: '1110', amount: '1,200' }],
      ),
    );
    expect(lines.map((l) => l.amount)).toEqual(['1200', '1200']);
  });

  test('貸借が合わなければ投げる', () => {
    expect(() =>
      buildManualEntry(
        input([{ accountCode: '5200', amount: '2' }], [{ accountCode: '1110', amount: '1' }]),
      ),
    ).toThrow('unbalanced');
  });
});

describe('適格請求書の答え', () => {
  const build = (invoice: InvoiceAnswer, amount: string, homeOfficeRatio = '') =>
    buildManualEntry(
      input(
        [{ accountCode: '5200', amount, taxRate: 0.1, invoice, homeOfficeRatio }],
        [{ accountCode: '1110', amount }],
      ),
    ).lines;
  const debit = (invoice: InvoiceAnswer, amount: string) =>
    build(invoice, amount).find((l) => l.side === 'debit')!;

  test.each(['', 'no'] as const)('%j は適格でなく、摘要を付けない', (invoice) => {
    const l = debit(invoice, '500');
    expect(l.invoiceCompliant).toBe(false);
    expect('memo' in l).toBe(false);
  });

  test('yes は適格とし、摘要を付けない', () => {
    const l = debit('yes', '50000');
    expect(l.invoiceCompliant).toBe(true);
    expect('memo' in l).toBe(false);
  });

  test.each([
    ['transport', '29999', '請求書不要（3万円未満の公共交通機関）'],
    ['vending', '29999', '請求書不要（3万円未満の自動販売機・自動サービス機）'],
    ['post', '29999', '請求書不要（ポストに投函した郵便）'],
    ['post', '30000', '請求書不要（ポストに投函した郵便）'],
  ] as const)('%s の %s 円は適格とし、理由を行の摘要に残す', (invoice, amount, memo) => {
    const l = debit(invoice, amount);
    expect([l.invoiceCompliant, l.memo]).toEqual([true, memo]);
  });

  test.each(['transport', 'vending'] as const)('%s は 30,000 円では使えない', (invoice) => {
    const l = debit(invoice, '30000');
    expect(l.invoiceCompliant).toBe(false);
    expect('memo' in l).toBe(false);
  });

  test('上限は家事按分の前の取引額で見る', () => {
    const lines = build('transport', '40000', '0.5');
    expect(lines.filter((l) => l.invoiceCompliant)).toEqual([]);
  });

  test('按分で作る事業主貸の行には付かない', () => {
    const lines = build('vending', '1000', '0.5');
    expect(lines.map((l) => [l.accountCode, l.invoiceCompliant, l.memo !== undefined])).toEqual([
      ['5200', true, true],
      ['1610', false, false],
      ['1110', false, false],
    ]);
  });
});

describe('保存', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });
  afterEach(async () => {
    await db.delete();
  });

  const sample = () =>
    buildManualEntry(
      input([{ accountCode: '5200', amount: '100' }], [{ accountCode: '1110', amount: '100' }]),
    );

  test('仕訳・明細・添付をまとめて書く', async () => {
    const { entry, lines } = sample();
    await saveManualEntry({
      entry,
      lines,
      attachments: [
        {
          id: 'a1',
          entryId: entry.id,
          blob: new Blob(['x']),
          mimeType: 'image/png',
          fileName: 'r.png',
          createdAt: 1000,
        },
      ],
      allowedFiledYears: [],
    });
    expect(await db.journalEntries.toArray()).toEqual([entry]);
    expect(await db.journalLines.count()).toBe(2);
    expect(await db.attachments.count()).toBe(1);
  });

  test('within は同じ取引で表を書ける', async () => {
    const { entry, lines } = sample();
    await saveManualEntry({
      entry,
      lines,
      allowedFiledYears: [],
      within: {
        tables: [db.settings],
        run: async () => {
          expect(await db.journalEntries.get(entry.id)).toBeDefined();
          await db.settings.put({ key: 'currentYear', value: 2026, updatedAt: 1 });
        },
      },
    });
    expect(await db.settings.count()).toBe(1);
  });

  test('within が投げると何も残らない', async () => {
    const { entry, lines } = sample();
    await expect(
      saveManualEntry({
        entry,
        lines,
        allowedFiledYears: [],
        within: {
          tables: [db.settings],
          run: async () => {
            await db.settings.put({ key: 'currentYear', value: 2026, updatedAt: 1 });
            throw new Error('stop');
          },
        },
      }),
    ).rejects.toThrow('stop');
    expect(await db.journalEntries.count()).toBe(0);
    expect(await db.journalLines.count()).toBe(0);
    expect(await db.settings.count()).toBe(0);
  });

  test('確認していない申告済み年度へは書けず、確認した年度には書ける', async () => {
    await db.reportSnapshots.add({ id: 's1', year: 2026, type: 'pl', status: 'filed' } as never);
    const { entry, lines } = sample();
    await expect(saveManualEntry({ entry, lines, allowedFiledYears: [] })).rejects.toThrow();
    expect(await db.journalEntries.count()).toBe(0);
    await saveManualEntry({ entry, lines, allowedFiledYears: [2026] });
    expect(await db.journalEntries.count()).toBe(1);
  });
});
