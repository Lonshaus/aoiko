import { db } from '../db/db';
import type { Account, JournalEntry, JournalLine } from '../db/types';
import { itemFromEntry, type ItemFromEntry } from './frequent-items';

export interface EntryHistory {
  accountCode: string;
  taxRate: number | undefined;
  description: string;
}
// 摘要が同じ直近の仕訳を、よく使う項目にできる形のものに限って返す。取消した仕訳と訂正仕訳は
// itemFromEntry が除く
export async function findHistory(
  description: string,
  context: {
    chart: readonly Account[];
    ratios: Readonly<Record<string, string>>;
    // 記帳に使える科目で、呼び出し側の向きに合うか
    accepts: (accountCode: string) => boolean;
  },
): Promise<EntryHistory | null> {
  if (description === '') {
    return null;
  }
  const entries: JournalEntry[] = await db.journalEntries
    .where('description')
    .equals(description)
    .toArray();
  entries.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  for (const entry of entries) {
    const lines: JournalLine[] = await db.journalLines.where('entryId').equals(entry.id).toArray();
    const item: ItemFromEntry | null = itemFromEntry(entry, lines, context.chart, context.ratios);
    if (item && context.accepts(item.input.accountCode)) {
      return {
        accountCode: item.input.accountCode,
        taxRate: item.input.taxRate === '' ? undefined : item.input.taxRate,
        description,
      };
    }
  }
  return null;
}
