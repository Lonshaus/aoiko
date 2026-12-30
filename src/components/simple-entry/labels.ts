import { m } from '../../paraglide/messages';
import { getLocale } from '../../paraglide/runtime';
import {
  ACCOUNT_DESCRIPTIONS,
  ASSET_DESCRIPTIONS,
  type AccountDescription,
  type DescriptionLocale,
} from '../../tax-schema/2026/account-descriptions';
import type { ItemWord, NoteId, QuestionId } from '../../tax-schema/2026/item-words';
import {
  ratioFromPercent,
  resolveSelection,
  toSimpleRate,
  wordById,
  type IncomeSource,
  type MissingField,
  type Movement,
  type SimpleAnswer,
  type SimpleContext,
  type SimpleKind,
  type SimpleQuestion,
  type SimpleRate,
  type SimpleReason,
  type SimpleState,
  type YesNo,
} from '../../domain/simple-entry';
import type { Summary, SummaryLine } from '../../domain/hand-over';
import {
  INVOICE_FREE_REASONS,
  type InvoiceChoice,
  type InvoiceFreeReason,
} from '../../domain/invoice-answer';
import { formatStoredAmount } from '../../lib/amount-input';
import { formatJPY } from '../../lib/decimal';
import { paymentLabel } from './payment';

export function descriptionLocale(): DescriptionLocale {
  const locale = getLocale();
  return locale === 'ja' || locale === 'zh-TW' ? locale : 'en';
}
const DESCRIPTIONS = new Map(Object.entries({ ...ACCOUNT_DESCRIPTIONS, ...ASSET_DESCRIPTIONS }));
export function accountDescription(code: string): AccountDescription | undefined {
  return DESCRIPTIONS.get(code)?.[descriptionLocale()];
}
// 選んだときに当たった語。表に無い値なら、表示言語の先頭の語を使う
export function wordLabel(word: ItemWord, name: string | undefined): string {
  return name !== undefined && Object.values(word.words).some((list) => list.includes(name))
    ? name
    : (word.words[descriptionLocale()][0] ?? '');
}

const QUESTIONS: Record<SimpleQuestion, () => string> = {
  split: () => m.simple_question_split(),
  goods: () => m.simple_question_goods(),
  who: () => m.simple_question_who(),
  whoAte: () => m.simple_question_whoAte(),
  guest: () => m.simple_question_guest(),
  serviceKind: () => m.simple_question_serviceKind(),
  own: () => m.simple_question_own(),
  job: () => m.simple_question_job(),
  news: () => m.simple_question_news(),
  abroad: () => m.simple_question_abroad(),
  monthly: () => m.simple_question_monthly(),
  incoming: () => m.simple_question_incoming(),
  taxMethod: () => m.simple_question_taxMethod(),
  years: () => m.simple_question_years(),
  improve: () => m.simple_question_improve(),
  family: () => m.simple_question_family(),
  notice: () => m.simple_question_notice(),
  employ: () => m.simple_question_employ(),
  withhold: () => m.simple_question_withhold(),
  homeRent: () => m.simple_question_homeRent(),
  deposit20: () => m.simple_question_deposit20(),
  taxed: () => m.simple_question_taxed(),
  ownCard: () => m.simple_question_ownCard(),
  opened: () => m.simple_question_opened(),
  whichTax: () => m.simple_question_whichTax(),
  food: () => m.simple_question_food(),
  salesFood: () => m.simple_question_salesFood(),
  rentUse: () => m.simple_question_rentUse(),
  eating: () => m.simple_question_eating(),
};
export function questionLabel(question: SimpleQuestion): string {
  return QUESTIONS[question]();
}

const ANSWERS: Record<SimpleAnswer, () => string> = {
  yes: () => m.simple_answer_yes(),
  no: () => m.simple_answer_no(),
  businessOnly: () => m.simple_answer_businessOnly(),
  shared: () => m.simple_answer_shared(),
  privateOnly: () => m.simple_answer_privateOnly(),
  client: () => m.simple_answer_client(),
  employee: () => m.simple_answer_employee(),
  self: () => m.simple_answer_self(),
  software: () => m.simple_answer_software(),
  books: () => m.simple_answer_books(),
  materials: () => m.simple_answer_materials(),
  paper: () => m.simple_answer_paper(),
  digital: () => m.simple_answer_digital(),
  domestic: () => m.simple_answer_domestic(),
  overseas: () => m.simple_answer_overseas(),
  monthly: () => m.simple_answer_monthly(),
  once: () => m.simple_answer_once(),
  sent: () => m.simple_answer_sent(),
  purchased: () => m.simple_answer_purchased(),
  inclusive: () => m.simple_answer_inclusive(),
  exclusive: () => m.simple_answer_exclusive(),
  restore: () => m.simple_answer_restore(),
  upgrade: () => m.simple_answer_upgrade(),
  completion: () => m.simple_answer_completion(),
  directed: () => m.simple_answer_directed(),
  home: () => m.simple_answer_home(),
  office: () => m.simple_answer_office(),
  food: () => m.simple_answer_food(),
  other: () => m.simple_answer_other(),
  incomeTax: () => m.simple_answer_incomeTax(),
  consumptionTax: () => m.simple_answer_consumptionTax(),
  residential: () => m.simple_answer_residential(),
  business: () => m.simple_answer_business(),
  land: () => m.simple_answer_land(),
  eatIn: () => m.simple_answer_eatIn(),
  takeaway: () => m.simple_answer_takeaway(),
  alcohol: () => m.simple_answer_alcohol(),
};
export function answerLabel(question: SimpleQuestion, answer: SimpleAnswer): string {
  return question === ('guest' satisfies QuestionId) && answer === 'client'
    ? m.simple_answer_guest_client()
    : ANSWERS[answer]();
}

const REASONS: Record<SimpleReason, () => string> = {
  breakdown: () => m.simple_reason_breakdown(),
  badDebt: () => m.simple_reason_badDebt(),
  taxExclusive: () => m.simple_reason_taxExclusive(),
  prepaidYears: () => m.simple_reason_prepaidYears(),
  longTermDeposit: () => m.simple_reason_longTermDeposit(),
  withholding: () => m.simple_reason_withholding(),
  beforeOpening: () => m.simple_reason_beforeOpening(),
  searchAgain: () => m.simple_reason_searchAgain(),
  personalCard: () => m.simple_reason_personalCard(),
  sharedAsset: () => m.simple_reason_sharedAsset(),
  assetRefund: () => m.simple_reason_assetRefund(),
  pickExpense: () => m.simple_reason_pickExpense(),
  securityDeposit: () => m.simple_reason_securityDeposit(),
  paidForClient: () => m.simple_reason_paidForClient(),
  prepaidCard: () => m.simple_reason_prepaidCard(),
  privateOwnMoney: () => m.simple_reason_privateOwnMoney(),
  ownAccountOwnMoney: () => m.simple_reason_ownAccountOwnMoney(),
};
export function reasonLabel(reason: SimpleReason): string {
  return REASONS[reason]();
}

const NOTES: Record<NoteId, () => string> = {
  stampsOwnUse: () => m.simple_note_stampsOwnUse(),
  foreignSupplier: () => m.simple_note_foreignSupplier(),
  visaAgentFee: () => m.simple_note_visaAgentFee(),
  reverseCharge: () => m.simple_note_reverseCharge(),
  ticketShop: () => m.simple_note_ticketShop(),
  shortLandRent: () => m.simple_note_shortLandRent(),
  exportSales: () => m.simple_note_exportSales(),
  bareLandParking: () => m.simple_note_bareLandParking(),
  socialInsuranceDeduction: () => m.simple_note_socialInsuranceDeduction(),
  mutualAidDeduction: () => m.simple_note_mutualAidDeduction(),
  lifeInsuranceDeduction: () => m.simple_note_lifeInsuranceDeduction(),
  donationDeduction: () => m.simple_note_donationDeduction(),
  medicalDeduction: () => m.simple_note_medicalDeduction(),
};
export function noteLabel(note: NoteId): string {
  return NOTES[note]();
}

export const MOVEMENT_LABELS: Record<Movement, { label: () => string; hint: () => string }> = {
  cardSettlement: {
    label: () => m.simple_movement_cardSettlement(),
    hint: () => m.simple_movement_cardSettlement_hint(),
  },
  drawing: {
    label: () => m.simple_movement_drawing(),
    hint: () => m.simple_movement_drawing_hint(),
  },
  contribution: {
    label: () => m.simple_movement_contribution(),
    hint: () => m.simple_movement_contribution_hint(),
  },
  cashWithdrawal: {
    label: () => m.simple_movement_cashWithdrawal(),
    hint: () => m.simple_movement_cashWithdrawal_hint(),
  },
  cashDeposit: {
    label: () => m.simple_movement_cashDeposit(),
    hint: () => m.simple_movement_cashDeposit_hint(),
  },
  accountTransfer: {
    label: () => m.simple_movement_accountTransfer(),
    hint: () => m.simple_movement_accountTransfer_hint(),
  },
  loanReceived: {
    label: () => m.simple_movement_loanReceived(),
    hint: () => m.simple_movement_loanReceived_hint(),
  },
  loanRepaid: {
    label: () => m.simple_movement_loanRepaid(),
    hint: () => m.simple_movement_loanRepaid_hint(),
  },
  purchaseRefund: {
    label: () => m.simple_movement_purchaseRefund(),
    hint: () => m.simple_movement_purchaseRefund_hint(),
  },
  salesRefund: {
    label: () => m.simple_movement_salesRefund(),
    hint: () => m.simple_movement_salesRefund_hint(),
  },
  securityDeposit: {
    label: () => m.simple_movement_securityDeposit(),
    hint: () => m.simple_movement_securityDeposit_hint(),
  },
  paidForClient: {
    label: () => m.simple_movement_paidForClient(),
    hint: () => m.simple_movement_paidForClient_hint(),
  },
  prepaidCard: {
    label: () => m.simple_movement_prepaidCard(),
    hint: () => m.simple_movement_prepaidCard_hint(),
  },
};

export const INCOME_SOURCE_LABELS: Record<IncomeSource, () => string> = {
  invoice: () => m.simple_income_invoice(),
  booked: () => m.simple_income_booked(),
  advanceRest: () => m.simple_income_advanceRest(),
  new: () => m.simple_income_new(),
};

const INVOICE_REASONS: Record<InvoiceFreeReason, () => string> = {
  transport: () => m.journal_invoice_transport(),
  vending: () => m.journal_invoice_vending(),
  post: () => m.journal_invoice_post(),
};
export function invoiceChoiceLabel(choice: InvoiceChoice): string {
  if (choice === 'yes') {
    return m.journal_invoice_yes();
  }
  if (choice === 'no') {
    return m.journal_invoice_no();
  }
  if (choice === 'smallAmount') {
    return m.simple_refund_invoice_smallAmount();
  }
  return `${m.journal_invoice_not_required()}：${INVOICE_REASONS[choice]()}`;
}
export function refundInvoiceLabel(choice: InvoiceChoice): string {
  if (choice === 'yes') {
    return m.simple_refund_invoice_yes();
  }
  if (choice === 'no') {
    return m.simple_refund_invoice_no();
  }
  if (choice === 'smallAmount') {
    return m.simple_refund_invoice_smallAmount();
  }
  return m.simple_refund_invoice_reason({ reason: INVOICE_REASONS[choice]() });
}

export function rateLabel(rate: SimpleRate): string {
  return rate === 0.1
    ? m.journal_tax_standard()
    : rate === 0.08
      ? m.journal_tax_reduced()
      : m.journal_tax_exempt();
}

const MISSING: Record<MissingField | 'date' | 'description', () => string> = {
  movement: () => m.simple_missing_movement(),
  selection: () => m.simple_missing_selection(),
  question: () => m.simple_missing_question(),
  incomeSource: () => m.simple_missing_incomeSource(),
  invoiceChoice: () => m.simple_missing_invoiceChoice(),
  payment: () => m.simple_missing_payment(),
  subAccount: () => m.simple_missing_subAccount(),
  amount: () => m.simple_missing_amount(),
  interest: () => m.simple_missing_interest(),
  advance: () => m.simple_missing_advance(),
  cost: () => m.simple_missing_cost(),
  price: () => m.simple_missing_price(),
  ownUseMinimum: () => m.simple_missing_ownUseMinimum(),
  untaxed: () => m.simple_missing_untaxed(),
  withheld: () => m.simple_missing_withheld(),
  fee: () => m.simple_missing_fee(),
  purchaseAmount: () => m.simple_missing_purchaseAmount(),
  invoice: () => m.simple_missing_invoice(),
  feeInvoice: () => m.simple_missing_feeInvoice(),
  share: () => m.simple_missing_share(),
  businessOnly: () => m.simple_missing_businessOnly(),
  isAsset: () => m.simple_missing_isAsset(),
  assetAccount: () => m.simple_missing_assetAccount(),
  bookedAsAsset: () => m.simple_missing_bookedAsAsset(),
  date: () => m.simple_missing_date(),
  description: () => m.simple_missing_description(),
};
export function missingLabel(field: MissingField | 'date' | 'description'): string {
  return MISSING[field]();
}

const KIND_LABELS: Record<SimpleKind, () => string> = {
  expense: () => m.simple_kind_expense(),
  income: () => m.simple_kind_income(),
  movement: () => m.simple_kind_movement(),
};
type TextContext = Pick<SimpleContext, 'chart' | 'industries' | 'subAccounts'>;
function english(): boolean {
  return getLocale() === 'en';
}
function listed(values: readonly string[]): string {
  return values.join(english() ? ', ' : '、');
}
function named(label: string, value: string): string {
  return `${label}${english() ? ': ' : '：'}${value}`;
}
function bracketed(values: readonly string[]): string {
  return english() ? ` (${listed(values)})` : `（${listed(values)}）`;
}
function accountName(code: string, context: TextContext): string {
  return context.chart.find((a) => a.code === code)?.name ?? code;
}
function subName(id: string, context: TextContext): string {
  return context.subAccounts.find((s) => s.id === id)?.name ?? id;
}
function unknown(field: string): string {
  return m.simple_summary_unknown({ field });
}
// 手数料の請求書の理由のうち、上限のあるものは手数料の金額で決まる
function feeJudged(choice: string): string {
  return choice in INVOICE_FREE_REASONS &&
    INVOICE_FREE_REASONS[choice as InvoiceFreeReason].limit !== undefined
    ? m.simple_summary_fee_judged()
    : '';
}
export function lineText(line: SummaryLine, context: TextContext): string {
  const parts: string[] = [];
  if (line.accountCode === null) {
    parts.push(unknown(m.simple_summary_account()));
  } else {
    const sub = line.subAccountId ? bracketed([subName(line.subAccountId, context)]) : '';
    parts.push(`${line.accountCode} ${accountName(line.accountCode, context)}${sub}`);
    if (line.subAccountId === null) {
      parts.push(unknown(m.simple_summary_sub()));
    }
  }
  parts.push(
    line.amount === null ? unknown(m.simple_missing_amount()) : formatStoredAmount(line.amount),
  );
  parts.push(
    line.taxRate === null ? unknown(m.simple_rate()) : rateLabel(toSimpleRate(line.taxRate) ?? 0),
  );
  if (line.share !== undefined) {
    parts.push(
      line.share === null
        ? unknown(m.simple_missing_share())
        : m.simple_summary_share({ share: line.share }),
    );
  }
  if (line.invoice !== undefined) {
    parts.push(
      line.invoice === null
        ? unknown(m.simple_missing_invoice())
        : m.simple_summary_invoice({ answer: invoiceChoiceLabel(line.invoice || 'no') }),
    );
  }
  const side = line.side === 'debit' ? m.journal_side_debit() : m.journal_side_credit();
  return named(side, listed(parts));
}
// 利用者が入れた内容。型に欄を足すと、ここが型の誤りになる
function enteredText(summary: Summary, key: keyof SimpleState, context: TextContext): string {
  const { state, item } = summary;
  const answer = (value: YesNo) => (value === 'yes' ? m.simple_answer_yes() : m.simple_answer_no());
  const selected = () => {
    const selection = state.selection;
    if (selection === null) {
      return '';
    }
    if (selection.type === 'account') {
      return accountName(selection.code, context);
    }
    const word = wordById(selection.id);
    const answers = resolveSelection(selection, state.date, context)
      .asked.filter((q) => q.chosen !== '')
      .map((q) => answerLabel(q.question, q.chosen as SimpleAnswer));
    const name = word ? wordLabel(word, selection.name) : selection.id;
    return answers.length > 0 ? `${name}${bracketed(answers)}` : name;
  };
  const share = () => {
    const raw = (state.sharePercent ?? '').trim();
    if (raw === '') {
      return '100%';
    }
    return ratioFromPercent(raw) === undefined ? raw : `${raw}%`;
  };
  // 消費税のかからない部分は、品目の行と同じ科目と割合になる
  const untaxedDetail = () => {
    const values = [
      item?.accountCode
        ? accountName(item.accountCode, context)
        : unknown(m.simple_summary_account()),
      rateLabel(0),
    ];
    if (item?.share !== undefined) {
      values.push(item.share === null ? unknown(m.simple_missing_share()) : `${item.share}%`);
    }
    return bracketed(values);
  };
  const texts: { [K in keyof SimpleState]: () => string } = {
    kind: () => KIND_LABELS[state.kind](),
    movement: () => (state.movement === '' ? '' : MOVEMENT_LABELS[state.movement].label()),
    selection: selected,
    payment: () => paymentLabel(state.payment, context.chart),
    debitSub: () => subName(state.debitSub, context),
    creditSub: () => subName(state.creditSub, context),
    date: () => named(m.journal_form_label_date(), state.date),
    description: () => named(m.journal_form_label_description(), state.description),
    amount: () => named(m.simple_amount_plain(), state.amount),
    interest: () => named(m.simple_interest(), state.interest),
    untaxed: () => named(m.simple_missing_untaxed(), state.untaxed) + untaxedDetail(),
    withheld: () => named(m.simple_missing_withheld(), state.withheld),
    fee: () =>
      named(m.simple_missing_fee(), state.fee) +
      bracketed([accountName('5910', context), rateLabel(0.1), '100%']),
    advance: () => named(m.simple_advance(), state.advance),
    purchaseAmount: () => named(m.simple_missing_purchaseAmount(), state.purchaseAmount),
    cost: () => named(m.simple_cost(), state.cost),
    price: () => named(m.simple_price(), state.price),
    ownUseAmount: () => named(m.simple_amount_plain(), state.ownUseAmount ?? ''),
    rate: () => named(m.simple_rate(), state.rate === null ? '' : rateLabel(state.rate)),
    invoice: () =>
      state.invoice === ''
        ? ''
        : state.kind === 'movement'
          ? named(m.simple_refund_invoice_q(), refundInvoiceLabel(state.invoice))
          : named(m.simple_missing_invoice(), invoiceChoiceLabel(state.invoice)),
    feeInvoice: () =>
      state.feeInvoice === ''
        ? ''
        : named(m.simple_missing_feeInvoice(), invoiceChoiceLabel(state.feeInvoice)) +
          feeJudged(state.feeInvoice),
    sharePercent: () => named(m.simple_missing_share(), share()),
    businessOnly: () =>
      state.businessOnly === 'yes' ? m.simple_business_only_yes() : m.simple_business_only_no(),
    isAsset: () => named(m.simple_is_asset_q(), answer(state.isAsset)),
    assetAccount: () => accountName(state.assetAccount, context),
    bookedAsAsset: () => named(m.simple_booked_asset_q(), answer(state.bookedAsAsset)),
    incomeSource: () =>
      state.incomeSource === '' ? '' : INCOME_SOURCE_LABELS[state.incomeSource](),
    invoiceId: () => named(m.simple_missing_invoiceChoice(), state.invoiceId),
    incomeType: () =>
      state.incomeType === 'realEstate'
        ? m.journal_form_income_type_real_estate()
        : m.journal_form_income_type_business(),
    note: () => state.note,
  };
  return texts[key]();
}
export interface SummaryText {
  heading: string;
  open: string;
  lines: string[];
  notes: string[];
  entered: string;
}
// 仕上がっていない内容の一覧の文。空の文字列は出さない
export function summaryText(summary: Summary, context: TextContext): SummaryText {
  const { heading, freeReason } = summary;
  const title =
    heading === null
      ? ''
      : heading.type === 'block'
        ? reasonLabel(heading.reason)
        : heading.type === 'open'
          ? m.simple_handover_undecided()
          : heading.codes
              .map((code) => m.simple_summary_inactive({ account: accountName(code, context) }))
              .join(' ');
  const open = summary.open.map((field) =>
    field === 'invoice' && summary.assetRefund
      ? missingLabel(field) + m.simple_summary_no_tax_effect()
      : missingLabel(field),
  );
  const notes = summary.blockedBy.map((reason) =>
    m.simple_summary_blocked({ reason: reasonLabel(reason) }),
  );
  if (freeReason !== null) {
    const reason = INVOICE_REASONS[freeReason]();
    const { limit } = INVOICE_FREE_REASONS[freeReason];
    notes.push(
      limit === undefined
        ? m.simple_summary_free({ reason })
        : m.simple_summary_free_limit({ reason, limit: formatJPY(limit) }),
    );
  }
  if (summary.splitRefund) {
    notes.push(m.simple_summary_split_refund());
  }
  // 入金から差し引かれた手数料の行
  const fee = (line: SummaryLine) =>
    summary.state.kind === 'income' && line.side === 'debit' && line.accountCode === '5910';
  return {
    heading: title,
    open: open.length > 0 ? m.simple_summary_open({ fields: listed(open) }) : '',
    lines: summary.lines.map(
      (line) => lineText(line, context) + (fee(line) ? feeJudged(line.invoice ?? '') : ''),
    ),
    notes,
    entered:
      summary.entered.length > 0
        ? m.simple_summary_entered({
            items: listed(summary.entered.map((key) => enteredText(summary, key, context))),
          })
        : '',
  };
}
