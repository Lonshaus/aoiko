import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import { D, toIndexable } from '../lib/decimal';
import { newId } from '../lib/id';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import {
  compareAll,
  computeGeneral,
  computeOfficialOutputTax,
  computeSimplified,
  computeTaxableSalesRatio,
  computeThreeWari,
  computeTwoWari,
  processYear,
} from './consumption-tax';
import type { Account, InputUsageCategory, LineSide, TaxCategory } from '../db/types';

interface LineSeed {
  side: LineSide;
  accountCode: string;
  amount: string;
  taxRate?: number;
  invoiceCompliant?: boolean;
  taxCategory?: TaxCategory;
  inputUsageCategory?: InputUsageCategory;
  taxableTransferConsideration?: string;
}

async function seed(date: string, ...lines: LineSeed[]): Promise<void> {
  const entryId = newId();
  const now = Date.now();
  await db.journalEntries.add({
    id: entryId,
    date,
    year: Number(date.slice(0, 4)),
    description: 'テスト',
    status: 'confirmed',
    source: 'manual',
    createdAt: now,
    confirmedAt: now,
  });
  await db.journalLines.bulkAdd(
    lines.map((l) => ({
      id: newId(),
      entryId,
      amountIndexed: toIndexable(l.amount),
      taxIncluded: true,
      ...l,
      taxRate: l.taxRate ?? 0,
      invoiceCompliant: l.invoiceCompliant ?? true,
    })),
  );
}

const sale = (date: string, amount: string, taxRate: number): Promise<void> =>
  seed(date, { side: 'credit', accountCode: '4110', amount, taxRate });
const purchase = (
  date: string,
  amount: string,
  taxRate: number,
  extra: Partial<LineSeed> = {},
): Promise<void> => seed(date, { side: 'debit', accountCode: '5200', amount, taxRate, ...extra });

beforeEach(async () => {
  await db.delete();
  await db.open();
  for (const year of [2026, 2027, 2028]) {
    const accounts: Account[] = ACCOUNTS_2026.map((a) => ({ ...a, year }));
    await db.accounts.bulkPut(accounts);
  }
});

afterEach(async () => {
  await db.delete();
});

describe('飲食料品の税率 1%：固定の計算例', () => {
  test('売上 1,010,000 と適格仕入 404,000（いずれも 1%）の本則課税', async () => {
    await sale('2027-05-01', '1010000', 0.01);
    await purchase('2027-05-02', '404000', 0.01);
    const r = await computeGeneral(2027);
    expect(r.taxableBase).toBe('1000000');
    expect(r.outputTax.national).toBe('7800');
    expect(r.inputTax.national).toBe('3120');
    expect(r.filingRounded).toEqual({ national: '4600', local: '1200', total: '5800' });
  });

  async function foodAndGoods(): Promise<void> {
    await sale('2027-05-01', '20200000', 0.01);
    await sale('2027-05-01', '3300000', 0.1);
  }

  test('簡易課税（第 2 種）：1% の売上げは税額と同額を控除する', async () => {
    await foodAndGoods();
    const r = await computeSimplified(2027, 2);
    expect(r.outputTax.total).toBe('500000');
    expect(r.inputTax.total).toBe('440000');
    expect(r.netTax.total).toBe('60000');
    expect(r.filingRounded.total).toBe('60000');
  });

  test('3 割特例：1% の売上げの納付は 0 で、残りに 30% を掛ける', async () => {
    await foodAndGoods();
    const r = await computeThreeWari(2027);
    expect(r.netTax.total).toBe('90000');
    expect(r.filingRounded.total).toBe('90000');
  });

  test.each([1, 2, 3, 4, 5, 6] as const)(
    '簡易課税の第 %i 種でも 1% だけの売上げは納付 0',
    async (category) => {
      await sale('2027-05-01', '1010000', 0.01);
      const r = await computeSimplified(2027, category);
      expect(r.netTax.total).toBe('0');
      expect(r.filingRounded.total).toBe('0');
    },
  );

  test('2 割特例の計算でも 1% の売上げの納付は 0', async () => {
    await sale('2027-05-01', '1010000', 0.01);
    await sale('2027-05-01', '1100000', 0.1);
    const r = await computeTwoWari(2027);
    expect(r.netTax.national).toBe('15600');
    expect(r.filingRounded.national).toBe('15600');
  });
});

describe('飲食料品の税率 1%：処理ごとの集計', () => {
  test('返品は課税標準額から引く', async () => {
    await sale('2027-05-01', '2020000', 0.01);
    await seed('2027-06-01', {
      side: 'debit',
      accountCode: '4110',
      amount: '1010000',
      taxRate: 0.01,
    });
    const p = await processYear(2027);
    expect(p.taxableBase1.toString()).toBe('1000000');
    expect(p.output1.toString()).toBe('7800');
    expect((await computeSimplified(2027, 5)).netTax.total).toBe('0');
    expect((await computeThreeWari(2027)).netTax.total).toBe('0');
  });

  test('返品が売上げを上回るときの 1% の控除は 0 未満にしない', async () => {
    await sale('2027-05-01', '1100000', 0.1);
    await seed('2027-06-01', {
      side: 'debit',
      accountCode: '4110',
      amount: '1010000',
      taxRate: 0.01,
    });
    const simplified = await computeSimplified(2027, 2);
    expect(simplified.inputTax.national).toBe('62400');
    expect(simplified.netTax.national).toBe('7800');
    expect(simplified.filingRounded.national).toBe('7800');
    const wari = await computeThreeWari(2027);
    expect(wari.netTax.national).toBe('15600');
  });

  test('1% の仕入れと返金は本則課税の控除に入る', async () => {
    await purchase('2027-05-01', '404000', 0.01);
    await seed('2027-05-10', {
      side: 'credit',
      accountCode: '5200',
      amount: '101000',
      taxRate: 0.01,
    });
    const p = await processYear(2027);
    expect(p.input1.toString()).toBe('2340');
    expect((await computeGeneral(2027)).netTax.national).toBe('-2340');
  });

  test('登録の無い仕入先は 2027 年が 70%', async () => {
    await purchase('2027-05-01', '404000', 0.01, { invoiceCompliant: false });
    const p = await processYear(2027);
    expect(p.inputRaw.toString()).toBe('3120');
    expect(p.input1.toString()).toBe('2184');
  });

  test('登録の無い仕入先は 2028 年 10 月から 50%', async () => {
    await purchase('2028-09-30', '404000', 0.01, { invoiceCompliant: false });
    await purchase('2028-10-01', '404000', 0.01, { invoiceCompliant: false });
    expect((await processYear(2028)).input1.toString()).toBe('3744');
  });

  test('少額特例の対象なら 1% の仕入れも全額控除する', async () => {
    await purchase('2027-05-01', '1010', 0.01, { invoiceCompliant: false });
    const p = await processYear(2027, undefined, {
      smallAmountSpecial: { basePeriodSales: D('50000000') },
    });
    expect(p.input1.toString()).toBe('7.8');
  });

  test.each([
    ['individual', '1560'],
    ['proportional', '2340'],
  ] as const)('課税売上割合が半分のときの用途区分（%s）', async (method, expected) => {
    await sale('2027-05-01', '1010000', 0.01);
    await seed('2027-05-01', {
      side: 'credit',
      accountCode: '4110',
      amount: '1000000',
      taxCategory: 'exempt',
    });
    await purchase('2027-05-02', '101000', 0.01);
    await purchase('2027-05-02', '202000', 0.01, { inputUsageCategory: 'common' });
    await purchase('2027-05-02', '303000', 0.01, { inputUsageCategory: 'nonTaxableOnly' });
    expect((await computeGeneral(2027, method)).inputTax.national).toBe(expected);
  });

  test('1% の売上げだけでも課税売上割合 95% の判定と 5 億円の判定に入る', async () => {
    await sale('2027-05-01', '505000101', 0.01);
    await purchase('2027-05-02', '101000', 0.01, { inputUsageCategory: 'nonTaxableOnly' });
    expect((await computeGeneral(2027, 'individual')).inputTax.national).toBe('0');
  });

  test('1% の貸倒れは控除し、貸倒回収は加える', async () => {
    await sale('2027-05-01', '1010000', 0.01);
    await seed('2027-06-01', {
      side: 'debit',
      accountCode: '5910',
      amount: '101000',
      taxRate: 0.01,
      taxCategory: 'badDebt',
    });
    await seed('2027-07-01', {
      side: 'credit',
      accountCode: '4110',
      amount: '202000',
      taxRate: 0.01,
      taxCategory: 'badDebtRecovery',
    });
    const p = await processYear(2027);
    expect(p.badDebtTax1.toString()).toBe('780');
    expect(p.badDebtRecoveryTax1.toString()).toBe('1560');
    expect((await computeGeneral(2027)).netTax.national).toBe('8580');
    expect((await computeSimplified(2027, 1)).netTax.national).toBe('-780');
    expect((await computeThreeWari(2027)).netTax.national).toBe('-780');
    expect((await computeSimplified(2027, 1)).inputTax.national).toBe('9360');
  });

  test('1% の輸入消費税は金額がそのまま税額になる', async () => {
    await seed('2027-05-01', {
      side: 'debit',
      accountCode: '5200',
      amount: '780',
      taxCategory: 'importTax1',
    });
    const p = await processYear(2027);
    expect(p.importTax1.toString()).toBe('780');
    expect(p.input1.toString()).toBe('780');
    expect(p.foodRateLines).toBe(1);
    expect((await computeGeneral(2027)).netTax.national).toBe('-780');
  });

  test('1% の売上げは 75% の判定と事業区分の計算から外す', async () => {
    await sale('2027-05-01', '10100000', 0.01);
    await sale('2027-05-01', '110000', 0.1);
    await seed('2027-05-01', {
      side: 'credit',
      accountCode: '1510',
      amount: '100000',
      taxRate: 0.1,
      taxableTransferConsideration: '110000',
    });
    const r = await computeSimplified(2027, 2);
    expect(r.inputTax.national).toBe('88920');
    expect(r.netTax.national).toBe('4680');
  });

  test('2027 年の 1%・8%・10% の混在', async () => {
    await sale('2027-02-01', '1080000', 0.08);
    await sale('2027-05-01', '1010000', 0.01);
    await sale('2027-05-01', '1100000', 0.1);
    const p = await processYear(2027);
    expect(p.taxableBase10.toString()).toBe('1000000');
    expect(p.taxableBase8.toString()).toBe('1000000');
    expect(p.taxableBase1.toString()).toBe('1000000');
    expect(p.foodRateLines).toBe(1);
    expect(p.unsupportedRateLines).toBe(0);
    const results = await compareAll(2027, 1);
    expect(results.map((r) => [r.method, r.taxableBase, r.netTax.national])).toEqual([
      ['general', '3000000', '148200'],
      ['simplified', '3000000', '14040'],
      ['three-wari', '3000000', '42120'],
    ]);
  });

  test('計算の対象になる想定外の税率の明細を数える', async () => {
    await sale('2027-05-01', '1000', 0.05);
    await purchase('2027-05-01', '1000', 0.0937);
    await purchase('2027-05-01', '1000', 0);
    await seed('2027-05-01', {
      side: 'debit',
      accountCode: '5910',
      amount: '1000',
      taxRate: 0.05,
      taxCategory: 'badDebt',
    });
    await seed('2027-05-01', {
      side: 'credit',
      accountCode: '4110',
      amount: '1000',
      taxRate: 0.05,
      taxCategory: 'badDebtRecovery',
    });
    await seed('2027-05-01', {
      side: 'credit',
      accountCode: '1510',
      amount: '1000',
      taxRate: 0.05,
      taxableTransferConsideration: '1000',
    });
    // 仕入れにならない明細は数えない
    await seed(
      '2027-05-01',
      { side: 'debit', accountCode: '1610', amount: '1000', taxRate: 0.05 },
      { side: 'credit', accountCode: '1130', amount: '1000', taxRate: 0.05 },
    );
    const p = await processYear(2027);
    expect(p.unsupportedRateLines).toBe(5);
    expect(p.foodRateLines).toBe(0);
    expect(p.output.toString()).toBe('0');
    expect(p.input.toString()).toBe('0');
  });
});

describe('税率ごとの端数処理と課税売上割合', () => {
  test('1% の課税標準額は千円未満、税額は 1 円未満を切り捨てる', () => {
    const official = computeOfficialOutputTax(D(1999), D(2999), D(3999));
    expect(official.base1.toString()).toBe('3000');
    expect(official.tax1.toString()).toBe('23');
    expect(official.taxableBase.toString()).toBe('6000');
  });

  test('1% の売上げは課税売上割合の分子と分母に入る', () => {
    const ratio = computeTaxableSalesRatio(D(0), D(0), D(0), D(100), D(900));
    expect(ratio.ratioPercent).toBe('90.00');
    expect(ratio.taxableSalesTotal.toString()).toBe('900');
  });
});

describe('輸入消費税 1% と少額特例', () => {
  test.each([0.01, 0.1])(
    '税率が %d で保存された輸入消費税の行は、少額特例の取引の額に入れない',
    async (taxRate) => {
      await seed(
        '2027-05-01',
        {
          side: 'debit',
          accountCode: '5200',
          amount: '6000',
          taxRate,
          taxCategory: 'importTax1',
          invoiceCompliant: false,
        },
        {
          side: 'debit',
          accountCode: '5200',
          amount: '5500',
          taxRate: 0.1,
          invoiceCompliant: false,
        },
      );
      const p = await processYear(2027, undefined, {
        smallAmountSpecial: { basePeriodSales: D('50000000') },
      });
      expect(p.input.toString()).toBe('6390');
    },
  );
});
