import type { Rate } from '../tax-schema/2026/item-words';
// 語の表の税率区分を数値にする唯一の場所。取引日で率が変わる改正はここで分ける。
export function rateFor(rate: Exclude<Rate, 'askFood'>, _date: string): 0 | 0.08 | 0.1 {
  switch (rate) {
    case 'standard':
      return 0.1;
    case 'food':
    case 'newspaper':
      return 0.08;
    case 'none':
      return 0;
  }
}
