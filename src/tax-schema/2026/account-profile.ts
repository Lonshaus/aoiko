// 記帳画面の科目の選択肢に、何を出すかを決める製品データ。表示の判定は domain/account-visibility.ts。

export const COMMON_ACCOUNT_CODES: ReadonlySet<string> = new Set([
  '1110',
  '1130',
  '1310',
  // 減価償却費（5210）は資産の科目が無いと使えないため、工具器具備品も含める
  '1510',
  '1610',
  '2110',
  '2120',
  '2160',
  '3120',
  '4110',
  '4910',
  '5110',
  '5130',
  '5140',
  '5150',
  '5160',
  '5170',
  '5200',
  '5210',
  '5240',
  '5260',
  '5910',
]);

export const PROFILE_QUESTIONS = ['stock', 'staff', 'bills', 'loans'] as const;
export type ProfileQuestion = (typeof PROFILE_QUESTIONS)[number];

export const QUESTION_ACCOUNTS: Readonly<
  Record<ProfileQuestion, { showOnYes: readonly string[]; hideOnNo: readonly string[] }>
> = {
  stock: {
    showOnYes: ['5020', '1340', '5010', '5030'],
    hideOnNo: ['5020', '1340', '5010', '5030'],
  },
  staff: { showOnYes: ['5230', '5820', '5220', '2140'], hideOnNo: ['5230', '5820'] },
  bills: { showOnYes: ['1210', '2105'], hideOnNo: ['1210', '2105'] },
  loans: { showOnYes: ['2160', '5250'], hideOnNo: ['2160', '5250'] },
};

interface Industry {
  id: string;
  additions: readonly string[];
  // 未回答の質問にだけ入れる回答
  presets: Partial<Record<ProfileQuestion, boolean>>;
}

export const INDUSTRIES = [
  { id: 'it', additions: ['5120'], presets: {} },
  { id: 'design', additions: ['5180', '1530'], presets: {} },
  { id: 'writing', additions: [], presets: {} },
  { id: 'retail', additions: ['5120'], presets: { stock: true } },
  { id: 'food', additions: ['5120', '5180', '5190'], presets: { stock: true } },
  { id: 'beauty', additions: ['2140'], presets: { stock: true } },
  { id: 'construction', additions: ['5120', '5180'], presets: {} },
  { id: 'transport', additions: ['5180'], presets: {} },
  { id: 'consulting', additions: [], presets: {} },
  { id: 'teaching', additions: ['2150'], presets: {} },
  { id: 'manufacturing', additions: [], presets: { stock: true } },
  { id: 'other', additions: [], presets: {} },
] as const satisfies readonly Industry[];

export type IndustryId = (typeof INDUSTRIES)[number]['id'];
