import { db } from '../db/db';
import type { ArApEntry, Invoice, JournalEntry } from '../db/types';
import { amountInputError, parseAmountInput } from '../lib/amount-input';
import { D, type Decimal, toAmountString } from '../lib/decimal';
import { isValidIsoDate } from '../lib/date';
import { m } from '../paraglide/messages';
import { buildAttachmentRecord } from './attachments';
import { InvalidPaymentAmountError, paidAfterPayment, remainingBalance } from './cash-flow';
import { emptyLine, type DraftLine } from './frequent-items';
import type { InvoiceAnswer } from './invoice-answer';
import { buildManualEntry, saveManualEntry } from './manual-entry';
import type { PendingRef } from './pending-items';

const RECEIVABLE_CODE = '1310';
const WITHHELD_CODE = '1610';
const FEE_CODE = '5910';

export interface OpenInvoice {
  invoice: Invoice;
  arApEntry: ArApEntry;
  remaining: Decimal;
}
// 残高を読めて 0 より大きい発行済みの請求書を、日付の順に返す
export async function openInvoices(): Promise<OpenInvoice[]> {
  const invoices = await db.invoices.where('status').equals('issued').sortBy('date');
  const out: OpenInvoice[] = [];
  for (const invoice of invoices) {
    if (invoice.documentType !== 'invoice' || !invoice.arApEntryId) {
      continue;
    }
    const arApEntry = await db.arApEntries.get(invoice.arApEntryId);
    const remaining = arApEntry && remainingBalance(arApEntry);
    if (arApEntry && remaining?.greaterThan(0)) {
      out.push({ invoice, arApEntry, remaining });
    }
  }
  return out;
}

export interface InvoiceReceiptInput {
  invoiceId: string;
  date: string;
  // 省略時は売掛金の摘要
  description?: string;
  // 金額は入力欄の文字列。withheld と fee は空欄なら 0
  received: string;
  withheld: string;
  fee: string;
  // 差し引かれた手数料の請求書の有無。尋ねていないときは ''
  feeInvoice: InvoiceAnswer;
  into: { accountCode: '1110' | '1130' | '1610'; subAccountId?: string };
  attachments?: readonly File[];
  pending?: PendingRef;
  // filedYearGuard.confirm の戻り値
  allowedFiledYears: readonly number[];
}

function partAmount(raw: string): Decimal {
  if (raw.trim() === '') {
    return D(0);
  }
  const parsed = parseAmountInput(raw);
  if (parsed === undefined) {
    throw new InvalidPaymentAmountError();
  }
  return parsed;
}
// 源泉徴収と手数料は円単位。受取額の端数は、合計が残高ちょうどのときだけ通る
function wholeAmount(raw: string): Decimal {
  if (amountInputError(raw) !== '') {
    throw new InvalidPaymentAmountError();
  }
  return partAmount(raw);
}

async function loadReceivable(
  invoiceId: string,
): Promise<{ invoice: Invoice; arApEntry: ArApEntry }> {
  const invoice = await db.invoices.get(invoiceId);
  if (invoice?.status !== 'issued' || !invoice.arApEntryId) {
    throw new Error(m.error_receivable_not_found());
  }
  const arApEntry = await db.arApEntries.get(invoice.arApEntryId);
  if (!arApEntry) {
    throw new Error(m.error_receivable_not_found());
  }
  return { invoice, arApEntry };
}
// 請求書の入金を記帳し、同じ取引で売掛金を消し込む。戻り値は仕訳の id
export async function receiveInvoicePayment(input: InvoiceReceiptInput): Promise<string> {
  if (!isValidIsoDate(input.date)) {
    throw new Error(m.pending_error_date());
  }
  const received = partAmount(input.received);
  const withheld = wholeAmount(input.withheld);
  const fee = wholeAmount(input.fee);
  const sum = received.plus(withheld).plus(fee);
  if (!sum.greaterThan(0)) {
    throw new InvalidPaymentAmountError();
  }
  const settled = toAmountString(sum);
  const { invoice, arApEntry } = await loadReceivable(input.invoiceId);
  paidAfterPayment(arApEntry, settled);

  const line = (values: Partial<DraftLine> & { amount: string }): DraftLine => ({
    ...emptyLine(),
    ...values,
  });
  const debits = [
    line({
      accountCode: input.into.accountCode,
      subAccountId: input.into.subAccountId ?? '',
      amount: toAmountString(received),
    }),
    line({ accountCode: WITHHELD_CODE, amount: toAmountString(withheld) }),
    line({
      accountCode: FEE_CODE,
      amount: toAmountString(fee),
      taxRate: 0.1,
      invoice: input.feeInvoice,
    }),
  ].filter((l) => l.amount !== '0');
  const now = Date.now();
  const built = buildManualEntry({
    date: input.date,
    description: input.description ?? arApEntry.description,
    department: '',
    debits,
    credits: [line({ accountCode: RECEIVABLE_CODE, amount: settled })],
    now,
    invoiceTotal: fee,
  });
  const entry: JournalEntry = {
    ...built.entry,
    settlement: { arApEntryId: arApEntry.id, amount: settled },
  };
  const lines = built.lines.map((l) =>
    l.accountCode === RECEIVABLE_CODE ? { ...l, vendorId: invoice.vendorId } : l,
  );
  const attachments = await Promise.all(
    (input.attachments ?? []).map((f) => buildAttachmentRecord(entry.id, f, now)),
  );
  await saveManualEntry({
    entry,
    lines,
    attachments,
    allowedFiledYears: input.allowedFiledYears,
    pending: input.pending,
    within: {
      tables: [db.invoices, db.arApEntries],
      run: async () => {
        // 別の入金や取消が先に確定していることがあるので、取引の中で読み直す
        const current = await loadReceivable(input.invoiceId);
        if (current.arApEntry.id !== arApEntry.id) {
          throw new Error(m.error_receivable_not_found());
        }
        await db.arApEntries.update(arApEntry.id, {
          paidAmount: paidAfterPayment(current.arApEntry, settled),
        });
      },
    },
  });
  return entry.id;
}
