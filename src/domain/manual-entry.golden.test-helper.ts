import type { DraftLine } from './frequent-items';
import type { JournalEntry, JournalLine } from '../db/types';
// 記帳画面が書き込む仕訳を固定する入力の一覧。画面のテストと純粋関数のテストが同じ入力を使う。
export interface GoldenScenario {
  name: string;
  date: string;
  description: string;
  department: string;
  debits: Partial<DraftLine>[];
  credits: Partial<DraftLine>[];
}

export const GOLDEN_SCENARIOS: readonly GoldenScenario[] = [
  {
    name: 'plain',
    date: '2026-03-04',
    description: '文房具',
    department: '',
    debits: [{ accountCode: '5200', amount: '1,100', taxRate: 0.1 }],
    credits: [{ accountCode: '1110', amount: '1,100' }],
  },
  {
    name: 'homeOffice',
    date: '2026-03-05',
    description: '電気代と通信費',
    department: '',
    debits: [
      { accountCode: '5130', amount: '9999', taxRate: 0.1, homeOfficeRatio: '0.35' },
      { accountCode: '5150', amount: '5501', taxRate: 0.1, homeOfficeRatio: '0.5' },
    ],
    credits: [{ accountCode: '1130', amount: '15500' }],
  },
  {
    name: 'taxCategories',
    date: '2026-03-06',
    description: '税区分',
    department: '',
    debits: [
      { accountCode: '5020', amount: '3000', taxCategory: 'importTax10' },
      {
        accountCode: '5270',
        amount: '2000',
        taxRate: 0.08,
        taxCategory: 'badDebt',
        inputUsageCategory: 'common',
      },
      { accountCode: '5910', amount: '500', taxRate: 0.1, taxIncluded: false },
    ],
    credits: [{ accountCode: '1130', amount: '5500', taxCategory: 'exempt' }],
  },
  {
    name: 'inventory',
    date: '2026-03-07',
    description: '仕入と売上',
    department: '',
    debits: [{ accountCode: '5020', amount: '8000', taxRate: 0.1, itemId: 'item1', quantity: '4' }],
    credits: [{ accountCode: '4110', amount: '8000', itemId: 'item1' }],
  },
  {
    name: 'severalLines',
    date: '2026-03-08',
    description: '複合仕訳',
    department: '',
    debits: [
      { accountCode: '5140', amount: '700', taxRate: 0.1 },
      { accountCode: '5170', amount: '1300', taxRate: 0.08 },
    ],
    credits: [
      { accountCode: '1110', amount: '1500' },
      { accountCode: '1130', subAccountId: 'sub1', amount: '500' },
    ],
  },
  {
    name: 'department',
    date: '2025-12-31',
    description: '部門あり',
    department: '東京店',
    debits: [{ accountCode: '5260', amount: '12000', taxRate: 0.1 }],
    credits: [{ accountCode: '2120', amount: '12000' }],
  },
];

function stable(value: object): string {
  return JSON.stringify(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
}
// id と時刻は実行ごとに変わるため除き、行は内容順に並べる。
export function comparableEntry(entry: JournalEntry, lines: readonly JournalLine[]) {
  const { id, createdAt, confirmedAt, ...rest } = entry;
  return {
    entry: rest,
    lines: lines
      .map(({ id: _id, entryId: _entryId, ...line }) => line)
      .sort((a, b) => (stable(a) < stable(b) ? -1 : 1)),
  };
}
