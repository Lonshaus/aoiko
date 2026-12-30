import type { Account } from '../../db/types';
import { m } from '../../paraglide/messages';

const PAYMENTS: Record<string, { label: () => string; hint: () => string }> = {
  '1110': { label: () => m.simple_pay_cash(), hint: () => m.simple_pay_cash_hint() },
  '1130': { label: () => m.simple_pay_bank(), hint: () => m.simple_pay_bank_hint() },
  '2120': { label: () => m.simple_pay_card(), hint: () => m.simple_pay_card_hint() },
  '3120': { label: () => m.simple_pay_own(), hint: () => m.simple_pay_own_hint() },
  '1610': { label: () => m.simple_pay_ownAccount(), hint: () => m.simple_pay_ownAccount_hint() },
  '1310': { label: () => m.simple_pay_notYet(), hint: () => m.simple_pay_notYet_hint() },
};
// 決まった支払方法のほかは科目名で出す
export function paymentLabel(code: string, chart: readonly Account[]): string {
  return PAYMENTS[code]?.label() ?? chart.find((a) => a.code === code)?.name ?? code;
}
export function paymentHint(code: string): string | undefined {
  return PAYMENTS[code]?.hint();
}
