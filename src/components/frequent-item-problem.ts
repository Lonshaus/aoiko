import type { FrequentItemProblem } from '../domain/frequent-items';
import { amountInputError } from '../lib/amount-input';
import { m } from '../paraglide/messages';

const PROBLEM_TEXT: Record<FrequentItemProblem, (amount: string) => string> = {
  nameRequired: () => m.frequent_items_error_name_required(),
  nameTooLong: () => m.frequent_items_error_name_too_long(),
  nameUnsafe: () => m.frequent_items_error_name_unsafe(),
  nameDuplicate: () => m.frequent_items_error_name_duplicate(),
  accountRequired: () => m.frequent_items_error_account_required(),
  paymentSame: () => m.frequent_items_error_payment_same(),
  amountInvalid: (amount) => amountInputError(amount),
};
export function frequentItemProblemText(problem: FrequentItemProblem, amount = ''): string {
  return PROBLEM_TEXT[problem](amount);
}
