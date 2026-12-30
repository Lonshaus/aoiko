import type { Table } from 'dexie';
import { db } from '../db/db';
import { allowFiledYearWriteInThisTransaction } from '../db/filed-year-guard';
import { D, type Decimal, toAmountString, toIndexable } from '../lib/decimal';
import { normalizeAmountInput, parseAmountInput } from '../lib/amount-input';
import { newId } from '../lib/id';
import { validateLines } from './journal';
import { expandHomeOffice, type SplittableLine } from './home-office';
import { inclusiveTotal, invoiceLineFields } from './invoice-answer';
import { addAssetRegistrations, completePending, type PendingRef } from './pending-items';
import type { DraftLine } from './frequent-items';
import type { Attachment, IncomeType, JournalEntry, JournalLine, LineSide } from '../db/types';

export interface ManualEntryInput {
  date: string;
  description: string;
  department: string;
  debits: readonly DraftLine[];
  credits: readonly DraftLine[];
  now: number;
  // 請求書がいらない理由の上限と比べる取引額。省略時は借方の税込合計
  invoiceTotal?: Decimal;
}

const canonical = (raw: string): string => toAmountString(parseAmountInput(raw) ?? D(0));
const canonicalQuantity = (line: DraftLine): string =>
  line.itemId && normalizeAmountInput(line.quantity) !== '' ? canonical(line.quantity) : '';
// 金額の書式は呼び出し側が確かめる。読めない金額は 0 になり、validateLines が不一致か 0 円として拒む。
export function buildManualEntry(input: ManualEntryInput): {
  entry: JournalEntry;
  lines: JournalLine[];
} {
  const entryId = newId();
  const total = input.invoiceTotal ?? inclusiveTotal(input.debits);
  const buildLines = (drafts: readonly SplittableLine[], side: LineSide): JournalLine[] =>
    drafts.map((d) => ({
      id: newId(),
      entryId,
      side,
      accountCode: d.accountCode,
      ...(d.subAccountId ? { subAccountId: d.subAccountId } : {}),
      amount: d.amount,
      amountIndexed: toIndexable(d.amount),
      taxRate: d.taxRate,
      taxIncluded: d.taxIncluded,
      ...invoiceLineFields(d.invoice ?? '', total),
      ...(d.homeOfficeRatio ? { homeOfficeRatio: d.homeOfficeRatio } : {}),
      ...(d.taxCategory ? { taxCategory: d.taxCategory } : {}),
      ...(d.inputUsageCategory ? { inputUsageCategory: d.inputUsageCategory } : {}),
      ...(d.itemId && d.quantity ? { itemId: d.itemId, quantity: d.quantity } : {}),
    }));
  const canonicalLine = (line: DraftLine, side: LineSide) => ({
    ...line,
    side,
    amount: canonical(line.amount),
    quantity: canonicalQuantity(line),
  });
  // 家事按分のある借方明細を「事業使用分」+「事業主貸」に分解
  const debits = expandHomeOffice(input.debits.map((d) => canonicalLine(d, 'debit')));
  const lines = [
    ...buildLines(debits, 'debit'),
    ...buildLines(
      input.credits.map((c) => canonicalLine(c, 'credit')),
      'credit',
    ),
  ];
  validateLines(lines);
  return {
    entry: {
      id: entryId,
      date: input.date,
      year: Number(input.date.slice(0, 4)),
      description: input.description,
      ...(input.department ? { department: input.department } : {}),
      status: 'confirmed',
      source: 'manual',
      createdAt: input.now,
      confirmedAt: input.now,
    },
    lines,
  };
}

export interface ManualEntryWrite {
  entry: JournalEntry;
  lines: JournalLine[];
  attachments?: Attachment[];
  // filedYearGuard.confirm の戻り値
  allowedFiledYears: readonly number[];
  // 記帳の元になった保留中の項目。写真を仕訳へ移して項目を消す
  pending?: PendingRef | undefined;
  // 資産の科目の借方を、台帳への登録を待つ項目として残す
  assetRegistration?: { incomeType: IncomeType } | undefined;
  // 仕訳と一緒に確定させる書き込み。投げると全体を取り消す。Dexie 以外の非同期処理は待たない
  within?: { tables: Table[]; run: () => Promise<unknown> };
}

export async function saveManualEntry(write: ManualEntryWrite): Promise<void> {
  const { entry, lines, attachments = [], allowedFiledYears, within } = write;
  const { pending, assetRegistration } = write;
  await db.transaction(
    'rw',
    [
      db.journalEntries,
      db.journalLines,
      db.attachments,
      db.reportSnapshots,
      db.pendingItems,
      ...(within?.tables ?? []),
    ],
    async () => {
      // 申告済み年度の確認を通った書き込みであることを、書き込みの門へ伝える。
      allowFiledYearWriteInThisTransaction(allowedFiledYears);
      await db.journalEntries.add(entry);
      await db.journalLines.bulkAdd(lines);
      if (attachments.length > 0) {
        await db.attachments.bulkAdd(attachments);
      }
      if (pending !== undefined) {
        await completePending(pending, entry);
      }
      if (assetRegistration !== undefined) {
        await addAssetRegistrations(entry, lines, assetRegistration.incomeType);
      }
      await within?.run();
    },
  );
}
