import type { Account } from '../db/types';
// 科目の欄の横から開く検索の宛先
export interface FinderTarget {
  // 閉じたあとにフォーカスを戻すボタン
  opener: HTMLElement;
  field: string;
  // この欄が持てる科目。利用者が切った科目は入れない。開いたあとに読み込まれる分も出すため、呼ぶたびに読む
  accounts: () => readonly Account[];
  onpick: (code: string) => void;
}
