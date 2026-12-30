import Dexie from 'dexie';
import { db } from '../db/db';
import type { IncomeType, JournalEntry, JournalLine, PendingItem } from '../db/types';
import { amountInputError, parseAmountInput } from '../lib/amount-input';
import { isValidIsoDate } from '../lib/date';
import { D, toAmountString } from '../lib/decimal';
import { newId } from '../lib/id';
import { hasDisplayUnsafeChars, replaceDisplayUnsafeChars } from '../lib/unsafe-chars';
import { DEPRECIABLE_ASSET_ACCOUNTS } from '../tax-schema/2026/accounts';
import { buildAttachmentRecord } from './attachments';
import { pendingForm, type PendingForm } from './simple-entry';
import { m } from '../paraglide/messages';

export const PENDING_DESCRIPTION_MAX = 200;
export const PENDING_NOTE_MAX = 500;
const REGISTRABLE_CODES: ReadonlySet<string> = new Set(
  DEPRECIABLE_ASSET_ACCOUNTS.map((a) => a.code),
);
// 保留中の項目の写真は、この形の entryId で attachments に置く
export function pendingPhotoEntryId(pendingId: string): string {
  return `pending:${pendingId}`;
}

export type PendingItemInput = Omit<
  PendingItem,
  'id' | 'type' | 'form' | 'entryId' | 'createdAt' | 'updatedAt'
> & { form: PendingForm };
// 金額の欄。保存の前に書き方を確かめ、正規の形にそろえる
const FORM_AMOUNTS = [
  'interest',
  'untaxed',
  'withheld',
  'fee',
  'advance',
  'purchaseAmount',
  'cost',
  'price',
] as const;

export type PendingItemProblem =
  | 'descriptionTooLong'
  | 'descriptionUnsafe'
  | 'noteTooLong'
  | 'noteUnsafe'
  | 'amountInvalid'
  | 'dateInvalid';

const PROBLEM_MESSAGES: Record<PendingItemProblem, () => string> = {
  descriptionTooLong: () => m.pending_error_description_too_long({ max: PENDING_DESCRIPTION_MAX }),
  descriptionUnsafe: () => m.pending_error_description_unsafe(),
  noteTooLong: () => m.pending_error_note_too_long({ max: PENDING_NOTE_MAX }),
  noteUnsafe: () => m.pending_error_note_unsafe(),
  amountInvalid: () => m.common_amount_invalid(),
  dateInvalid: () => m.pending_error_date(),
};

export class PendingItemInvalidError extends Error {
  constructor(public readonly problem: PendingItemProblem) {
    super(PROBLEM_MESSAGES[problem]());
    this.name = 'PendingItemInvalidError';
  }
}

export class PendingItemChangedError extends Error {
  constructor() {
    super(m.pending_error_changed());
    this.name = 'PendingItemChangedError';
  }
}
// 画面が開いた時点の更新日時。別の画面で変わった項目には書かない
export interface PendingRef {
  id: string;
  updatedAt: number;
}
// 取引の中で呼ぶ
async function openedRow(ref: PendingRef): Promise<PendingItem> {
  const row = await db.pendingItems.get(ref.id);
  if (row?.type !== 'undecided') {
    throw new PendingItemGoneError();
  }
  if (row.updatedAt !== ref.updatedAt) {
    throw new PendingItemChangedError();
  }
  return row;
}

export class PendingItemGoneError extends Error {
  constructor() {
    super(m.pending_error_gone());
    this.name = 'PendingItemGoneError';
  }
}

function descriptionProblem(description: string): PendingItemProblem | null {
  if (Array.from(description).length > PENDING_DESCRIPTION_MAX) {
    return 'descriptionTooLong';
  }
  return hasDisplayUnsafeChars(description) ? 'descriptionUnsafe' : null;
}

export function pendingItemProblem(input: PendingItemInput): PendingItemProblem | null {
  const description = descriptionProblem(input.description);
  if (description !== null) {
    return description;
  }
  const { form } = input;
  if (Array.from(form.note).length > PENDING_NOTE_MAX) {
    return 'noteTooLong';
  }
  if (hasDisplayUnsafeChars(form.note)) {
    return 'noteUnsafe';
  }
  const amounts = [input.amount, form.ownUseAmount ?? '', ...FORM_AMOUNTS.map((k) => form[k])];
  if (amounts.some((v) => amountInputError(v) !== '')) {
    return 'amountInvalid';
  }
  return input.date === '' || isValidIsoDate(input.date) ? null : 'dateInvalid';
}

function canonical(raw: string): string {
  const parsed = parseAmountInput(raw);
  return parsed === undefined ? '' : toAmountString(parsed);
}
function namedForm(input: PendingForm): PendingForm {
  const form = pendingForm(input);
  for (const key of FORM_AMOUNTS) {
    form[key] = canonical(form[key]);
  }
  if (form.ownUseAmount !== null) {
    form.ownUseAmount = canonical(form.ownUseAmount);
  }
  return form;
}
// 欄を 1 つずつ写す。呼び出し側や保存済みの行の余分な欄は持ち込まない
function namedFields(input: PendingItemInput): PendingItemInput {
  const problem = pendingItemProblem(input);
  if (problem !== null) {
    throw new PendingItemInvalidError(problem);
  }
  return {
    kind: input.kind,
    description: input.description,
    date: input.date,
    amount: canonical(input.amount),
    ...(input.accountCode ? { accountCode: input.accountCode } : {}),
    form: namedForm(input.form),
  };
}

function photoRecords(id: string, photos: readonly File[], now: number) {
  return Promise.all(photos.map((f) => buildAttachmentRecord(pendingPhotoEntryId(id), f, now)));
}

export async function savePendingItem(
  input: PendingItemInput,
  photos: readonly File[] = [],
): Promise<string> {
  const fields = namedFields(input);
  const id = newId();
  const now = Date.now();
  const records = await photoRecords(id, photos, now);
  await db.transaction('rw', db.pendingItems, db.attachments, async () => {
    await db.pendingItems.add({
      ...fields,
      id,
      type: 'undecided',
      createdAt: now,
      updatedAt: now,
    });
    await db.attachments.bulkAdd(records);
  });
  return id;
}
// photos は追加する写真。保存済みの写真はそのまま残る
export async function updatePendingItem(
  ref: PendingRef,
  input: PendingItemInput,
  photos: readonly File[] = [],
): Promise<void> {
  const { id } = ref;
  const fields = namedFields(input);
  const now = Date.now();
  const records = await photoRecords(id, photos, now);
  await db.transaction('rw', db.pendingItems, db.attachments, async () => {
    const current = await openedRow(ref);
    await db.pendingItems.put({
      ...fields,
      id,
      type: 'undecided',
      createdAt: current.createdAt,
      // 同じミリ秒の更新でも版が変わるようにする
      updatedAt: Math.max(now, current.updatedAt + 1),
    });
    await db.attachments.bulkAdd(records);
  });
}

export async function deletePendingItem({ id, updatedAt }: PendingRef): Promise<void> {
  await db.transaction('rw', db.pendingItems, db.attachments, async () => {
    const row = await db.pendingItems.get(id);
    if (row !== undefined && row.updatedAt !== updatedAt) {
      throw new PendingItemChangedError();
    }
    await db.attachments.where('entryId').equals(pendingPhotoEntryId(id)).delete();
    await db.pendingItems.delete(id);
  });
}

export async function listPendingPhotos(id: string) {
  return db.attachments.where('entryId').equals(pendingPhotoEntryId(id)).toArray();
}
// 未記帳の項目の写真は、1 枚ずつ外せる
export async function deletePendingPhoto(id: string, attachmentId: string): Promise<void> {
  await db.transaction('rw', db.pendingItems, db.attachments, async () => {
    if ((await db.pendingItems.get(id))?.type !== 'undecided') {
      throw new PendingItemGoneError();
    }
    const photo = await db.attachments.get(attachmentId);
    if (photo?.entryId === pendingPhotoEntryId(id)) {
      await db.attachments.delete(attachmentId);
    }
  });
}
// 仕訳を書く取引の中で呼ぶ。項目の値は仕訳へ写さず、写真だけを移す
export async function completePending(
  ref: PendingRef,
  entry: Pick<JournalEntry, 'id' | 'description'>,
): Promise<void> {
  if (Dexie.currentTransaction === null) {
    throw new Error('completePending は取引の中で呼ぶ');
  }
  const { id } = await openedRow(ref);
  const problem = descriptionProblem(entry.description);
  if (problem !== null) {
    throw new PendingItemInvalidError(problem);
  }
  await db.attachments
    .where('entryId')
    .equals(pendingPhotoEntryId(id))
    .modify({ entryId: entry.id });
  await db.pendingItems.delete(id);
}
// 台帳に登録できる科目の借方を、科目ごとに合計する
export function registrableCosts(
  lines: readonly Pick<JournalLine, 'side' | 'accountCode' | 'amount'>[],
): Map<string, string> {
  const costs = new Map<string, string>();
  for (const line of lines) {
    if (line.side === 'debit' && REGISTRABLE_CODES.has(line.accountCode)) {
      costs.set(
        line.accountCode,
        toAmountString(D(costs.get(line.accountCode) ?? '0').plus(line.amount)),
      );
    }
  }
  return costs;
}
// 仕訳を書く取引の中で呼ぶ。台帳に登録できる科目の借方を、科目ごとに 1 件の登録待ちにする
export async function addAssetRegistrations(
  entry: JournalEntry,
  lines: readonly JournalLine[],
  incomeType: IncomeType,
): Promise<void> {
  if (Dexie.currentTransaction === null) {
    throw new Error('addAssetRegistrations は取引の中で呼ぶ');
  }
  const costs = registrableCosts(lines);
  // 名前は保存の制限に合わせて詰める。仕訳の記帳は止めない
  const description = Array.from(replaceDisplayUnsafeChars(entry.description))
    .slice(0, PENDING_DESCRIPTION_MAX)
    .join('');
  for (const [accountCode, amount] of costs) {
    await db.pendingItems.add({
      id: newId(),
      type: 'assetRegistration',
      kind: 'expense',
      description,
      date: entry.date,
      amount,
      accountCode,
      entryId: entry.id,
      incomeType,
      createdAt: entry.createdAt,
      updatedAt: entry.createdAt,
    });
  }
}
