import { db } from '../db/db';
import type {
  Account,
  FrequentItem,
  IncomeType,
  InputUsageCategory,
  JournalEntry,
  JournalLine,
  LineSide,
  TaxCategory,
} from '../db/types';
import { amountInputError, parseAmountInput, readStoredAmount } from '../lib/amount-input';
import { D, toAmountString } from '../lib/decimal';
import { newId } from '../lib/id';
import { taxRateForCategory } from '../lib/tax-category';
import { hasDisplayUnsafeChars } from '../lib/unsafe-chars';
import { isOfferedFor } from './account-groups';
import { expandHomeOffice, isValidDefaultRatio } from './home-office';
import type { InvoiceAnswer } from './invoice-answer';

export const FREQUENT_ITEM_NAME_MAX = 60;
const DRAWING_ACCOUNT_CODE = '1610';

export type DraftLine = {
  id: string;
  accountCode: string;
  subAccountId: string;
  amount: string;
  taxRate: number;
  taxIncluded: boolean;
  homeOfficeRatio: string; // '' = 未設定 (=100%), '0.30' 等
  taxCategory: '' | TaxCategory; // '' = 科目の既定値を使用
  inputUsageCategory: '' | InputUsageCategory; // '' = taxableOnly 扱い
  itemId: string; // 簡易在庫管理。仕入・売上科目でのみ意味を持つ
  quantity: string;
  invoice: InvoiceAnswer; // '' = 未回答
};

export function emptyLine(): DraftLine {
  return {
    id: newId(),
    accountCode: '',
    subAccountId: '',
    amount: '',
    taxRate: 0,
    taxIncluded: true,
    homeOfficeRatio: '',
    taxCategory: '',
    inputUsageCategory: '',
    itemId: '',
    quantity: '',
    invoice: '',
  };
}
// 科目を入れ替える・空にする行は、前の科目に付いていた属性を引き継がない。
function clearLineAttributes(line: DraftLine): void {
  line.subAccountId = '';
  line.taxIncluded = true;
  line.homeOfficeRatio = '';
  line.taxCategory = '';
  line.inputUsageCategory = '';
  line.itemId = '';
  line.quantity = '';
  line.invoice = '';
}
// 家事按分の既定比率は借方の行にだけ入れる。
export function defaultRatioFor(
  accountCode: string,
  side: LineSide,
  ratios: Readonly<Record<string, string>>,
): string {
  return side === 'debit' && accountCode !== '' ? (ratios[accountCode] ?? '') : '';
}

export function itemFitsMode(
  item: Pick<FrequentItem, 'accountCode'>,
  chart: readonly Account[],
  mode: IncomeType,
): boolean {
  const account = chart.find((a) => a.code === item.accountCode);
  return account !== undefined && isOfferedFor(account, mode);
}
// 所得区分を切り替えたとき、切り替え先で選べない科目の行だけを空にする。
export function emptyUnofferedLines(
  lines: readonly DraftLine[],
  chart: readonly Account[],
  mode: IncomeType,
): DraftLine[] {
  return lines.map((line) => {
    const account = chart.find((a) => a.code === line.accountCode);
    if (line.accountCode === '' || (account !== undefined && isOfferedFor(account, mode))) {
      return line;
    }
    const next = { ...line, accountCode: '' };
    clearLineAttributes(next);
    return next;
  });
}

export interface ItemFormState {
  debits: DraftLine[];
  credits: DraftLine[];
  description: string;
}
// 直前の適用で書き込んだ値。利用者が変えていなければ、次の適用の前に消す。
export interface AppliedItem {
  description?: string;
  lines: { id: string; accountCode?: string; taxRate?: number; amount?: string }[];
}
export interface ApplyResult extends ItemFormState {
  applied: AppliedItem | null;
  // 借方の金額入力を引き続き写す貸方の行
  mirrorCreditId: string | undefined;
}

export function applyFrequentItem(
  form: ItemFormState,
  item: FrequentItem | null,
  previous: AppliedItem | null,
  context: { chart: readonly Account[]; ratios: Readonly<Record<string, string>> },
): ApplyResult {
  const debits = form.debits.map((l) => ({ ...l }));
  const credits = form.credits.map((l) => ({ ...l }));
  let { description } = form;

  for (const written of previous?.lines ?? []) {
    const line = [...debits, ...credits].find((l) => l.id === written.id);
    if (line === undefined) {
      continue;
    }
    if (written.accountCode !== undefined && line.accountCode === written.accountCode) {
      line.accountCode = '';
      clearLineAttributes(line);
    }
    if (written.taxRate !== undefined && line.taxRate === written.taxRate) {
      line.taxRate = 0;
    }
    if (written.amount !== undefined && line.amount === written.amount) {
      line.amount = '';
    }
  }
  if (previous?.description !== undefined && description === previous.description) {
    description = '';
  }

  const account = item && context.chart.find((a) => a.code === item.accountCode);
  if (!item || !account) {
    return { debits, credits, description, applied: null, mirrorCreditId: undefined };
  }
  const itemSide: LineSide =
    account.category === 'revenue' || account.category === 'equity' ? 'credit' : 'debit';
  const itemLine = (itemSide === 'debit' ? debits : credits)[0]!;
  const otherLine = (itemSide === 'debit' ? credits : debits)[0]!;
  const applied: AppliedItem = { lines: [] };
  const write = (line: DraftLine, side: LineSide, accountCode: string, taxRate: number) => {
    clearLineAttributes(line);
    line.accountCode = accountCode;
    line.homeOfficeRatio = defaultRatioFor(accountCode, side, context.ratios);
    line.taxRate = taxRate;
    applied.lines.push({ id: line.id, accountCode, taxRate });
  };
  write(
    itemLine,
    itemSide,
    item.accountCode,
    item.taxRate ?? taxRateForCategory(account.taxCategory),
  );
  if (item.paymentAccountCode !== undefined) {
    write(otherLine, itemSide === 'debit' ? 'credit' : 'debit', item.paymentAccountCode, 0);
  }

  let mirrorCreditId: string | undefined;
  if (item.amount !== undefined) {
    const simple = debits.length === 1 && credits.length === 1;
    for (const line of simple ? [itemLine, otherLine] : [itemLine]) {
      line.amount = item.amount;
      const written = applied.lines.find((l) => l.id === line.id);
      if (written) {
        written.amount = item.amount;
      } else {
        applied.lines.push({ id: line.id, amount: item.amount });
      }
    }
    if (simple) {
      mirrorCreditId = credits[0]!.id;
    }
  }
  if (description === '') {
    description = item.name;
    applied.description = item.name;
  }
  return { debits, credits, description, applied, mirrorCreditId };
}

export interface FrequentItemInput {
  name: string;
  accountCode: string;
  paymentAccountCode: string;
  // '' = 科目の既定の税率
  taxRate: '' | 0 | 0.08 | 0.1;
  amount: string;
}

export type FrequentItemProblem =
  | 'nameRequired'
  | 'nameTooLong'
  | 'nameUnsafe'
  | 'nameDuplicate'
  | 'accountRequired'
  | 'paymentSame'
  | 'amountInvalid';

export function emptyItemInput(): FrequentItemInput {
  return { name: '', accountCode: '', paymentAccountCode: '', taxRate: '', amount: '' };
}

export function inputFromItem(item: FrequentItem): FrequentItemInput {
  const { taxRate } = item;
  return {
    name: item.name,
    accountCode: item.accountCode,
    paymentAccountCode: item.paymentAccountCode ?? '',
    taxRate: taxRate === 0 || taxRate === 0.08 || taxRate === 0.1 ? taxRate : '',
    amount: item.amount ?? '',
  };
}

export function frequentItemProblem(
  input: FrequentItemInput,
  items: readonly FrequentItem[],
  editingId?: string,
): FrequentItemProblem | null {
  const name = input.name.trim();
  if (name === '') {
    return 'nameRequired';
  }
  if (Array.from(name).length > FREQUENT_ITEM_NAME_MAX) {
    return 'nameTooLong';
  }
  if (hasDisplayUnsafeChars(name)) {
    return 'nameUnsafe';
  }
  if (items.some((i) => i.id !== editingId && i.name === name)) {
    return 'nameDuplicate';
  }
  if (input.accountCode === '') {
    return 'accountRequired';
  }
  if (input.paymentAccountCode === input.accountCode) {
    return 'paymentSame';
  }
  return amountInputError(input.amount) === '' ? null : 'amountInvalid';
}
type WriteResult = { item: FrequentItem } | { problem: FrequentItemProblem };
// 名前の重複確認と書き込みを 1 つの transaction にする。問題があれば書かずに返す。
async function writeFrequentItem(
  input: FrequentItemInput,
  editingId?: string,
): Promise<WriteResult> {
  return db.transaction('rw', db.frequentItems, async () => {
    const items = await db.frequentItems.toArray();
    const problem = frequentItemProblem(input, items, editingId);
    if (problem !== null) {
      return { problem };
    }
    const previous = items.find((i) => i.id === editingId);
    const amount = parseAmountInput(input.amount);
    const now = Date.now();
    const item: FrequentItem = {
      id: previous?.id ?? newId(),
      name: input.name.trim(),
      accountCode: input.accountCode,
      ...(input.paymentAccountCode ? { paymentAccountCode: input.paymentAccountCode } : {}),
      ...(input.taxRate !== '' ? { taxRate: input.taxRate } : {}),
      ...(amount ? { amount: toAmountString(amount) } : {}),
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    await db.frequentItems.put(item);
    return { item };
  });
}

export async function saveFrequentItem(
  input: FrequentItemInput,
  editingId?: string,
): Promise<FrequentItemProblem | null> {
  const result = await writeFrequentItem(input, editingId);
  return 'problem' in result ? result.problem : null;
}
// 保存した行が要る呼び出し側向け。一覧の購読に行が届くのを待たずに使える
export function addFrequentItem(input: FrequentItemInput): Promise<WriteResult> {
  return writeFrequentItem(input);
}

export interface ItemFromEntry {
  input: FrequentItemInput;
  // 項目にしたときに同じ金額で記帳し直せない仕訳では ''
  offeredAmount: string;
  hasUnsavedExtras: boolean;
}
// 項目にして記帳し直すと同じ仕訳になるものだけを返す。
export function itemFromEntry(
  entry: Pick<JournalEntry, 'status' | 'originalEntryId' | 'description'>,
  lines: readonly JournalLine[],
  chart: readonly Account[],
  ratios: Readonly<Record<string, string>>,
): ItemFromEntry | null {
  if (entry.status !== 'confirmed' || entry.originalEntryId !== undefined) {
    return null;
  }
  const categoryOf = new Map(chart.map((a) => [a.code, a.category]));
  if (lines.some((l) => !categoryOf.has(l.accountCode))) {
    return null;
  }
  const profitLines = lines.filter((l) => {
    const category = categoryOf.get(l.accountCode);
    return category === 'revenue' || category === 'expense';
  });
  const item = profitLines[0];
  if (profitLines.length !== 1 || !item) {
    return null;
  }
  if (item.side !== (categoryOf.get(item.accountCode) === 'revenue' ? 'credit' : 'debit')) {
    return null;
  }
  const ratio = item.homeOfficeRatio || undefined;
  const drawing =
    ratio !== undefined && item.side === 'debit'
      ? lines.find(
          (l) =>
            l !== item &&
            l.side === 'debit' &&
            l.accountCode === DRAWING_ACCOUNT_CODE &&
            !l.subAccountId &&
            l.taxRate === 0 &&
            !l.taxCategory &&
            !l.homeOfficeRatio,
        )
      : undefined;
  const others = lines.filter((l) => l !== item && l !== drawing);
  const payment = others[0];
  if (others.length !== 1 || !payment || payment.side === item.side) {
    return null;
  }
  const { taxRate } = item;
  if (
    item.taxCategory ||
    (item.inputUsageCategory && item.inputUsageCategory !== 'taxableOnly') ||
    item.taxIncluded === false ||
    (taxRate !== 0 && taxRate !== 0.08 && taxRate !== 0.1)
  ) {
    return null;
  }
  if (payment.taxRate !== 0 || payment.taxCategory || payment.homeOfficeRatio) {
    return null;
  }
  // 入力欄に譲渡対価の欄が無く、記帳し直すと落ちる
  if (lines.some((l) => l.taxableTransferConsideration !== undefined)) {
    return null;
  }
  // 借方の支払科目に既定比率があると、記帳し直すときに分割される
  if (defaultRatioFor(payment.accountCode, payment.side, ratios) !== '') {
    return null;
  }
  const current = ratios[item.accountCode] || undefined;
  if (ratio === undefined) {
    if (current !== undefined) {
      return null;
    }
  } else if (
    current === undefined ||
    !isValidDefaultRatio(current) ||
    !isValidDefaultRatio(ratio) ||
    !D(current.trim()).equals(D(ratio.trim()))
  ) {
    return null;
  }
  // 支払額がそのまま経費の仕訳は、同じ比率で記帳し直すと分割される
  if (ratio !== undefined && drawing === undefined) {
    const full = readStoredAmount(payment.amount);
    if (!full || splitByRatio(item, toAmountString(full), ratio).some((l) => l.id !== item.id)) {
      return null;
    }
  }
  return {
    input: {
      name: entry.description,
      accountCode: item.accountCode,
      paymentAccountCode: payment.accountCode,
      taxRate,
      amount: '',
    },
    offeredAmount: reproducibleAmount(item, payment, drawing, ratio),
    hasUnsavedExtras: lines.some(
      (l) => !!l.subAccountId || !!l.itemId || !!l.quantity || l.invoiceCompliant,
    ),
  };
}
function splitByRatio(item: JournalLine, amount: string, ratio: string | undefined) {
  return expandHomeOffice([
    {
      id: item.id,
      side: item.side,
      accountCode: item.accountCode,
      subAccountId: '',
      amount,
      taxRate: item.taxRate,
      taxIncluded: true,
      homeOfficeRatio: ratio ?? '',
    },
  ]);
}
// 支払側の金額から仕訳を作り直して、同じ金額になるときだけその金額を返す。
function reproducibleAmount(
  item: JournalLine,
  payment: JournalLine,
  drawing: JournalLine | undefined,
  ratio: string | undefined,
): string {
  const full = readStoredAmount(payment.amount);
  const booked = readStoredAmount(item.amount);
  if (!full || !booked || !full.greaterThan(0)) {
    return '';
  }
  const amount = toAmountString(full);
  if (amountInputError(amount) !== '') {
    return '';
  }
  const split = splitByRatio(item, amount, ratio);
  const business = split.find((l) => l.id === item.id);
  const personal = split.find((l) => l.id !== item.id);
  const drawn = drawing ? readStoredAmount(drawing.amount) : D(0);
  return business && booked.equals(business.amount) && drawn?.equals(personal?.amount ?? 0)
    ? amount
    : '';
}
