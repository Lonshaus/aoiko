import { describe, expect, test } from 'vitest';
import {
  closedTotal,
  compact,
  COUNT_ROW_RE,
  decideTotal,
  normalizeOcrAmountText,
  OCR_LINE_MAX_LENGTH,
  printedAmounts,
  QUANTITY_LINE_RE,
  SPACE_AFTER_SEPARATOR_RE,
} from './receipt-total-check';
import { elapsedMs, fresh, randomStrings, TIME_LIMIT_MS } from './regex-differential.test-helper';

const base = ['ランチ ¥1,000', 'ドリンク ¥500'];
const totalOf = (...rows: string[]) => closedTotal([...base, ...rows])?.total;
// 合計の行の後ろに置いた行が、読み飛ばされるか全体を無効にするかを見る。
const afterTotal = (row: string) => totalOf('合計 ¥1,500', row);

describe('normalizeOcrAmountText', () => {
  test('全角数字を半角にして、全角の読点も桁区切りに直す', () => {
    expect(normalizeOcrAmountText('合計 １，６４０円')).toBe('合計 1,640円');
  });

  test.each([
    ['1、100', '1,100'],
    ['1，100', '1,100'],
    ['1.,255', '1,255'],
    ['1,,255', '1,255'],
    ['1..255', '1,255'],
  ])('桁区切りの崩れ %s を直す', (raw, expected) => {
    expect(normalizeOcrAmountText(raw)).toBe(expected);
  });

  test.each(['3.000', '1、10', '1，1000', '1.,2555'])('区切りでない %s は触らない', (raw) => {
    expect(normalizeOcrAmountText(raw)).toBe(raw);
  });

  test('桁区切りの後ろの空白を 3 桁が続くときだけ詰める', () => {
    expect(normalizeOcrAmountText('お茶 1, 640 円')).toBe('お茶 1,640 円');
    expect(normalizeOcrAmountText('お茶 1, 64 円')).toBe('お茶 1, 64 円');
    expect(normalizeOcrAmountText('お茶 1, 6400 円')).toBe('お茶 1, 6400 円');
    expect(normalizeOcrAmountText('12345, 640')).toBe('12345, 640');
  });

  test('円記号の別形を ¥ にそろえる', () => {
    expect(normalizeOcrAmountText('\\1,000')).toBe('¥1,000');
    expect(normalizeOcrAmountText('￥1,000')).toBe('¥1,000');
  });

  test('掛け算記号の別形を X にそろえる', () => {
    expect(normalizeOcrAmountText('2コ✕単190')).toBe('2コX単190');
    expect(normalizeOcrAmountText('2コ×単190')).toBe('2コX単190');
    expect(normalizeOcrAmountText('2コＸ単190')).toBe('2コX単190');
    expect(normalizeOcrAmountText('2コⅩ単190')).toBe('2コX単190');
  });

  test.each([
    ['1,65O', '1,650'],
    ['1O0', '100'],
    ['65O円', '650円'],
    ['(6O)', '(60)'],
    ['6O|', '60|'],
    ['6O.', '60.'],
    ['1〇0', '100'],
  ])('数字の後ろの O を 0 として読む %s', (raw, expected) => {
    expect(normalizeOcrAmountText(raw)).toBe(expected);
  });

  test.each(['No.O', 'O1', '1Oa'])('数字に続かない・後ろが文字の O は直さない %s', (raw) => {
    expect(normalizeOcrAmountText(raw)).toBe(raw);
  });

  test('1 桁ずつ空白で離れた 3 桁以上の数字を 1 つに繋ぐ', () => {
    expect(normalizeOcrAmountText('合計 4 8 0 円')).toBe('合計 480 円');
    expect(normalizeOcrAmountText('1 6 5 0 円')).toBe('1650 円');
    expect(normalizeOcrAmountText('1 2 3')).toBe('123');
  });

  test.each([
    ['2 コ X 単', '数字が 1 つだけ'],
    ['1 2', '2 桁だけ'],
    ['1,2 3 4', '桁区切りに触れる'],
    ['2 3 4,5', '後ろが桁区切り'],
    ['2026 年 5 月 1 日', '文字を挟む'],
  ])('空白で離れた数字を繋がない %s（%s）', (raw) => {
    expect(normalizeOcrAmountText(raw)).toBe(raw);
  });
});

describe('closedTotal: 数量行', () => {
  test('単価と額が繋がった行は行の額だけに直す', () => {
    expect(closedTotal(['コーヒー 2コX単170340円', 'お茶 140円', 'お支払合計 480円'])?.total).toBe(
      480,
    );
  });

  test('単価と額が空白で離れた行も行の額を取る', () => {
    expect(closedTotal(['牛乳 2コX単190 380円', 'パン 120円', '合計 500円'])?.total).toBe(500);
  });

  test('単価と数量から額が合わない行は直さない', () => {
    expect(closedTotal(['コーヒー 2コX単170350円', '合計 170350円'])?.total).toBe(170350);
    expect(closedTotal(['牛乳 2コX単190 400円', '合計 400円'])?.total).toBe(400);
  });

  test('全角の掛け算記号の数量行も読む', () => {
    expect(closedTotal(['牛乳 2コ✕単190 380円', 'パン 120円', '合計 500円'])?.total).toBe(500);
  });
});

describe('closedTotal: 額を持たない行', () => {
  test.each([
    '2026年5月1日',
    '5月1日',
    '2026/05/01',
    '2026-05-01',
    '2026年5月1日（金） 12:34',
    '2026/05/01 12:34:56',
  ])('日付の行 %s は読み飛ばす', (row) => {
    expect(afterTotal(row)).toBe(1500);
  });

  test.each(['2026年5月1日 ¥1,650', '5月1日 1:650', '2026年5月1日 レジ01'])(
    '日付に額・誤読・番号が付いた行 %s は読み飛ばさない',
    (row) => {
      expect(afterTotal(row)).toBeUndefined();
    },
  );

  test.each(['TEL 03-1234-5678', '電話: 03-1234-5678', '03-1234-5678'])(
    '電話番号の行 %s は読み飛ばす',
    (row) => {
      expect(afterTotal(row)).toBe(1500);
    },
  );

  test('電話番号に額が付いた行は読み飛ばさない', () => {
    expect(afterTotal('TEL 03-1234-5678 ¥1,650')).toBeUndefined();
  });

  test.each(['T1234567890123', '登録番号 T1234567890123', '事業者登録番号：T1234567890123'])(
    '登録番号の行 %s は読み飛ばす',
    (row) => {
      expect(afterTotal(row)).toBe(1500);
    },
  );

  test('登録番号に額が付いた行は読み飛ばさない', () => {
    expect(afterTotal('T1234567890123 ¥100')).toBeUndefined();
  });

  test.each(['お買上げ点数 2点', 'お買上げ点数 12', '点数：3点'])(
    '点数の行 %s は読み飛ばす',
    (row) => {
      expect(afterTotal(row)).toBe(1500);
    },
  );

  test.each(['合計 165点', 'お買上げ点数 2点 ¥1,650', 'お買上げ点数 1,650点'])(
    '点数でない・額と並んだ行 %s は読み飛ばさない',
    (row) => {
      expect(afterTotal(row)).toBeUndefined();
    },
  );

  test.each([
    '次回お買上げ時 ¥500',
    '次回 500円引',
    '次回 1,000円割引',
    'お買上げ1,000円ごとに抽選券1枚',
    'お買上げ金額 3,000円以上で駐車券',
    '1,000円毎に1ポイント',
    '500円につき抽選1回',
  ])('案内の行 %s は読み飛ばす', (row) => {
    expect(afterTotal(row)).toBe(1500);
  });

  test.each([
    '合計 1,000円ごとに1ポイント',
    '次回 合計 ¥500',
    '次回お買上げ時 ¥550',
    '190円以上で送料無料',
    'お買上げ ¥1,650 1,000円ごとに1ポイント',
    'No.5 1,000円ごとに1ポイント',
    '毎度 500円',
    '1,000円以上の購入で',
    'お買上げ1,000円ごとに1ポイント2回',
    'TOTAL¥231100円につき1ポイント',
    'お買上げ165ポイント進呈100円につき1ポイント',
  ])('案内の形に当てはまらない行 %s は読み飛ばさない', (row) => {
    expect(afterTotal(row)).toBeUndefined();
  });

  test('税率だけが数字の行は額を持たないので読み飛ばす', () => {
    expect(afterTotal('会員 10%OFF')).toBe(1500);
    expect(totalOf('軽減税率 8%', '合計 ¥1,500')).toBe(1500);
  });

  test('桁に続く % は税率として外さない', () => {
    expect(afterTotal('合計 ¥1,65010%')).toBeUndefined();
  });

  test('数字を持たない行は読み飛ばす', () => {
    expect(totalOf('ありがとうございました', '合計 ¥1,500')).toBe(1500);
  });

  test('数字を持たない合計の語の行・円記号の行があれば確かめない', () => {
    expect(afterTotal('合計')).toBeUndefined();
    expect(afterTotal('合 計')).toBeUndefined();
    expect(afterTotal('お支払')).toBeUndefined();
    expect(afterTotal('合計 ¥ニ,〇〇〇')).toBeUndefined();
    expect(afterTotal('¥')).toBeUndefined();
  });

  test('税率だけが数字で合計の語を含む行があれば確かめない', () => {
    expect(afterTotal('合計 8%')).toBeUndefined();
  });
});

describe('closedTotal: 合計の行', () => {
  test('品目の和と同じ額の行を合計にする', () => {
    expect(totalOf('合計 ¥1,500')).toBe(1500);
  });

  test.each(['合計(内税) ¥1,500', '言十 ¥1,500', '10%対象合計 ¥1,500'])(
    '合計の行の別の形 %s も読む',
    (row) => {
      expect(totalOf(row)).toBe(1500);
    },
  );

  test.each([
    '合計 ¥1,500 ありがとう',
    '合計 ¥1,500 (税込)',
    '合計 ¥1,500 次回もご利用ください',
    '合計 ¥1,500 ¥200',
    '合計 -¥1,500',
    '合計 ¥1,400',
    '合計 ¥1,500 2点',
  ])('当てはまらない合計の行 %s は確かめない', (row) => {
    expect(totalOf(row)).toBeUndefined();
  });

  test('合計の行の上に品目が無ければ確かめない', () => {
    expect(closedTotal(['合計 ¥1,500'])).toBeUndefined();
  });

  test('合計が 0 以下なら確かめない', () => {
    expect(closedTotal(['ガム ¥100', '値引 ¥100', '合計 ¥0'])).toBeUndefined();
  });

  test('合計の行が無ければ確かめない', () => {
    expect(closedTotal(base)).toBeUndefined();
  });

  test('2 つ目以降の合計の語の行は 1 つ目と同じ額なら読む', () => {
    expect(afterTotal('お会計 ¥1,500')).toBe(1500);
  });

  test('2 つ目以降の合計の語の行が別の額なら確かめない', () => {
    expect(afterTotal('お会計 ¥1,650')).toBeUndefined();
  });

  test('釣銭の行の後ろでは、預り額と同じ額の合計の語の行も読む', () => {
    expect(totalOf('合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥500', 'お買上げ ¥2,000')).toBe(1500);
  });

  test('釣銭の行の前に預り額と同じ額の合計の語の行があれば確かめない', () => {
    expect(totalOf('合計 ¥1,500', '現金 ¥2,000', 'お買上げ ¥2,000', 'お釣り ¥500')).toBeUndefined();
  });

  test('小計は品目の和と同じなら読む', () => {
    expect(totalOf('小計 ¥1,500', '合計 ¥1,500')).toBe(1500);
  });

  test('小計が品目の和と違えば確かめない', () => {
    expect(totalOf('小計 ¥1,400', '合計 ¥1,500')).toBeUndefined();
  });

  test('合計の行より後の小計は確かめない', () => {
    expect(afterTotal('小計 ¥1,500')).toBeUndefined();
  });
});

describe('closedTotal: 内訳の行', () => {
  test.each([
    '内税 ¥136',
    '内消費税 ¥136',
    '内消費税等 ¥136',
    'うち消費税 ¥136',
    'うち消費税等 ¥136',
    '(内消費税等 ¥136)',
    '対象 ¥1,500',
    '課税対象額 ¥1,500',
    '税率対象計 ¥1,500',
    '内税対象 ¥1,500',
    '外税対象額 ¥1,500',
    '10%対象 ¥1,500 消費税 ¥150',
    '対象額 ¥1,500 税額 ¥150',
  ])('内訳の行 %s は合計の後でも読み飛ばす', (row) => {
    expect(afterTotal(row)).toBe(1500);
  });

  test('内訳の額が合計を超えれば確かめない', () => {
    expect(afterTotal('内税 ¥1,650')).toBeUndefined();
    expect(afterTotal('対象 ¥1,500 消費税 ¥1,650')).toBeUndefined();
  });

  test('合計の前の内訳は品目の和までなら読み飛ばす', () => {
    expect(totalOf('内税 ¥136', '合計 ¥1,500')).toBe(1500);
    expect(totalOf('内税 ¥1,650', '合計 ¥1,500')).toBeUndefined();
  });

  test.each(['TOTAL(内税) ¥136', '内税 ¥136 8%対象', '内 ¥136', '10%OFF対象 ¥136'])(
    '決まった見出しでない行 %s は内訳に数えない',
    (row) => {
      expect(afterTotal(row)).toBeUndefined();
    },
  );
});

describe('closedTotal: 税の行', () => {
  test.each(['消費税 ¥150', '(外税 ¥150)', '消費税 ¥150(10%)'])(
    '合計の前の税の行 %s は品目の和に足す',
    (row) => {
      expect(totalOf(row, '合計 ¥1,650')).toBe(1650);
    },
  );

  test.each(['消費税込 ¥150', '消費税 ¥150 ¥10', '消費税 -¥150', '消費税 ¥1,500'])(
    '当てはまらない税の行 %s は確かめない',
    (row) => {
      expect(totalOf(row, '合計 ¥1,650')).toBeUndefined();
    },
  );

  test('合計の後ろの税の行は確かめない', () => {
    expect(afterTotal('消費税 ¥150')).toBeUndefined();
  });
});

describe('closedTotal: 品目の行', () => {
  test('行末の額を品目として足す', () => {
    expect(closedTotal(['ランチ ¥1,000', 'ドリンク 500円', '合計 1,500'])?.total).toBe(1500);
  });

  test.each([
    ['値引 ¥100', 1400],
    ['割引 ¥100', 1400],
    ['クーポン ¥100', 1400],
    ['会員割 ¥100', 1400],
    ['ポイント利用 -100', 1400],
    ['ポイント利用 ▲100', 1400],
  ])('値引の行 %s は引く', (row, expected) => {
    expect(totalOf(row, `合計 ¥${expected.toLocaleString('en-US')}`)).toBe(expected);
  });

  test.each(['3種のランチ', 'パン 2個 おまけ', '¥1,000'])(
    '行末に額が無い・名前が無い行 %s は確かめない',
    (row) => {
      expect(totalOf(row, '合計 ¥1,500')).toBeUndefined();
    },
  );

  test('それまでの和と同じ額の品目は、語の読めない合計かもしれないので確かめない', () => {
    expect(closedTotal(['ランチ ¥1,000', 'ドリンク ¥1,000', '合計 ¥2,000'])).toBeUndefined();
  });

  test('合計の後ろの品目の行は確かめない', () => {
    expect(afterTotal('ランチ ¥100')).toBeUndefined();
  });

  test('語の読めない合計の行が和と同じ額なら確かめない', () => {
    expect(totalOf('TOTAL ¥1,500', '合計 ¥1,500')).toBeUndefined();
  });
});

describe('closedTotal: 支払の行', () => {
  test('現金と釣銭が合計に合えば読む', () => {
    expect(totalOf('合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥500')).toBe(1500);
    expect(closedTotal([...base, '合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥500'])).toEqual({
      total: 1500,
      tender: 2000,
      change: 500,
      electronic: 0,
    });
  });

  test('お預りとお釣も読む', () => {
    expect(totalOf('合計 ¥1,500', 'お預り ¥2,000', 'お釣 ¥500')).toBe(1500);
  });

  test('電子マネーだけの支払も読む', () => {
    expect(closedTotal([...base, '合計 ¥1,500', 'クレジット ¥1,500'])).toEqual({
      total: 1500,
      tender: undefined,
      change: undefined,
      electronic: 1500,
    });
  });

  test('電子マネーと現金に分けた支払も読む', () => {
    expect(closedTotal([...base, '合計 ¥1,500', '電子マネー ¥500', '現金 ¥1,000'])).toEqual({
      total: 1500,
      tender: 1000,
      change: undefined,
      electronic: 500,
    });
  });

  test.each(['現金', 'お預り', 'お預かり', 'お預', '現金合計'])(
    '預り額の見出し %s を読む',
    (label) => {
      expect(closedTotal([...base, '合計 ¥1,500', `${label} ¥1,500`])?.tender).toBe(1500);
    },
  );

  test.each(['お釣り', 'お釣', '釣銭'])('釣銭の見出し %s を読む', (label) => {
    expect(closedTotal([...base, '合計 ¥1,500', '現金 ¥2,000', `${label} ¥500`])?.change).toBe(500);
  });

  test.each([
    'クレジット',
    'クレジットカード',
    'カード',
    '電子マネー',
    'QR決済',
    'QR',
    'PayPay',
    '交通系IC',
    '交通系',
    'カード合計',
  ])('電子マネーの見出し %s を読む', (label) => {
    expect(closedTotal([...base, '合計 ¥1,500', `${label} ¥1,500`])?.electronic).toBe(1500);
  });

  test.each(['カード割引 100', 'カード割引 -100', 'ポイントカード残高 500', 'SDカード ¥2,000'])(
    '決まった見出しでない支払の語の行 %s は確かめない',
    (row) => {
      expect(afterTotal(row)).toBeUndefined();
    },
  );

  test('合計の前の支払の行は確かめない', () => {
    expect(totalOf('現金 ¥1,500', '合計 ¥1,500')).toBeUndefined();
  });

  test('預り額が 2 つあれば確かめない', () => {
    expect(totalOf('合計 ¥1,500', '現金 ¥1,000', 'お預り ¥500')).toBeUndefined();
  });

  test('預り額の無い釣銭、釣銭が 2 つは確かめない', () => {
    expect(totalOf('合計 ¥1,500', 'お釣り ¥500')).toBeUndefined();
    expect(totalOf('合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥250', 'お釣り ¥250')).toBeUndefined();
  });

  test('釣銭が預り額以上なら確かめない', () => {
    expect(totalOf('合計 ¥1,500', '現金 ¥1,500', 'お釣り ¥1,500')).toBeUndefined();
  });

  test('支払の行に額が 2 つあれば確かめない', () => {
    expect(totalOf('合計 ¥1,500', '現金 ¥1,000 ¥500')).toBeUndefined();
  });

  test('支払の合計が合わなければ確かめない', () => {
    expect(totalOf('合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥400')).toBeUndefined();
    expect(totalOf('合計 ¥1,500', '電子マネー ¥650', '現金 ¥1,000', 'お釣り ¥0')).toBeUndefined();
  });

  test('釣銭の無い預り額は合計から電子マネーを引いた額のときだけ読む', () => {
    expect(totalOf('合計 ¥1,500', '現金 ¥1,000')).toBeUndefined();
    expect(totalOf('合計 ¥1,500', '電子マネー ¥1,000', '現金 ¥500')).toBe(1500);
  });
});

describe('printedAmounts', () => {
  test('行のどの位置にある数字も集める', () => {
    expect(printedAmounts(['ランチ ¥1,000 2個', '合計 ¥1,500'])).toEqual(new Set([1000, 2, 1500]));
  });

  test('0 と取り違えた O を直して集める', () => {
    expect(printedAmounts(['合計 ¥1,65O'])).toEqual(new Set([1650]));
  });

  test('1 桁ずつ離れた数字は繋いで集める', () => {
    expect(printedAmounts(['合計 1 6 5 0 円'])).toEqual(new Set([1650]));
  });

  test('日付の行と案内の行の数字は集めない', () => {
    expect(
      printedAmounts(['2026年5月1日', '次回お買上げ時 ¥500', '1,000円ごとに1ポイント']),
    ).toEqual(new Set());
  });

  test('点数と電話番号の数字、品目の額は集める', () => {
    expect(printedAmounts(['お買上げ点数 2点', 'TEL 03-1234-5678', 'ランチ ¥1,000'])).toEqual(
      new Set([2, 3, 1234, 5678, 1000]),
    );
  });

  test('コロンで崩れた額は崩れたまま集める', () => {
    expect(printedAmounts(['合計 ¥1:650'])).toEqual(new Set([1, 650]));
  });

  test('数字の無い行は集めない', () => {
    expect(printedAmounts(['ありがとうございました'])).toEqual(new Set());
  });
});

describe('decideTotal', () => {
  const lines = [...base, '合計 ¥1,500'];

  test('抽出した合計が確かめた合計と同じならそのまま返す', () => {
    expect(decideTotal('1500', lines)).toBe('1500');
  });

  test('どれかの行が役割に当てはまらなければ抽出した合計をそのまま返す', () => {
    expect(decideTotal('640', [...lines, '謎の行 12345 abc'])).toBe('640');
    expect(decideTotal('', [...lines, '謎の行 12345 abc'])).toBe('');
  });

  test('抽出した合計が空なら確かめた合計を返す', () => {
    expect(decideTotal('', lines)).toBe('1500');
  });

  test('抽出した合計がどの行にも印字されていなければ確かめた合計を返す', () => {
    expect(decideTotal('640', lines)).toBe('1500');
  });

  test('抽出した合計が数字だけでなければそのまま返す', () => {
    expect(decideTotal('1,500', ['謎の行 12345 abc'])).toBe('1,500');
    expect(decideTotal('abc', lines)).toBe('abc');
  });

  test('抽出した合計がレシートに印字された額なら、確かめた合計と違ってもそのまま返す', () => {
    expect(decideTotal('1000', lines)).toBe('1000');
  });

  test('現金だけの支払で、抽出した合計が預り額なら確かめた合計に直す', () => {
    const paid = [...lines, '現金 ¥2,000', 'お釣り ¥500'];
    expect(decideTotal('2000', paid)).toBe('1500');
  });

  test('現金だけの支払で、抽出した合計が釣銭なら確かめた合計に直す', () => {
    const paid = [...lines, '現金 ¥2,000', 'お釣り ¥500'];
    expect(decideTotal('500', paid)).toBe('1500');
  });

  test('現金だけの支払でも、預り額・釣銭以外の印字された額はそのまま返す', () => {
    const paid = [...lines, '現金 ¥2,000', 'お釣り ¥500'];
    expect(decideTotal('1000', paid)).toBe('1000');
  });

  test('電子マネーを含む支払では、預り額と同じ抽出結果も直さない', () => {
    const split = [...lines, '電子マネー ¥500', '現金 ¥1,000', 'お釣り ¥0'];
    expect(decideTotal('1000', split)).toBe('1000');
  });

  test('釣銭の行が無い支払では、預り額と同じ抽出結果も直さない', () => {
    const split = [...lines, '電子マネー ¥500', '現金 ¥1,000'];
    expect(decideTotal('1000', split)).toBe('1000');
  });

  test('数値として同じ額なら先頭の 0 があってもそのまま返す', () => {
    expect(decideTotal('01500', lines)).toBe('01500');
  });
});
// 書き換える前の式。書き換えた式が呼び出し側の使う値で同じ結果を返すかを比べる基準にする。
const OLD_QUANTITY_LINE_RE = /(\d+)\s*[コ個点]?\s*X\s*単?\s*(\d+)\s*(\d*)\s*円?\s*$/;
const OLD_SPACE_AFTER_SEPARATOR_RE =
  /(?<=(?:^|[^\d,.])\d{1,3}(?:[,.]\d{3})*[,.])\s+(?=\d{3}(?!\d))/g;
const OLD_COUNT_ROW_RE = /^[^\d¥]*点数[^\d¥]*\d{1,3}点?$/;
const oldCompact = (s: string): string => s.replace(/(?<!\d)\s+|\s+(?!\d)/g, '');
// repairQuantityLine が使う値：位置・数量・単価と、額の有無と額
function quantityUse(re: RegExp, row: string) {
  const m = re.exec(row);
  if (!m) {
    return null;
  }
  return {
    index: m.index,
    quantity: m[1],
    unit: m[2],
    hasAmount: Boolean(m[3]),
    amount: m[3] ? Number(m[3]) : null,
  };
}

describe('書き換えた式は元の式と同じ値を返す', () => {
  test('数量と単価の行', () => {
    const inputs = randomStrings(
      [
        '1',
        '2',
        '0',
        '17',
        ' ',
        '  ',
        '\t',
        'コ',
        '個',
        '点',
        'X',
        '単',
        '円',
        'a',
        '2コX単',
        ' X ',
        '170 340',
      ],
      78,
    );
    let matched = 0;
    let withAmount = 0;
    for (const row of inputs) {
      const expected = quantityUse(OLD_QUANTITY_LINE_RE, row);
      expect(quantityUse(QUANTITY_LINE_RE, row), JSON.stringify(row)).toEqual(expected);
      if (expected) {
        matched += 1;
      }
      if (expected?.hasAmount) {
        withAmount += 1;
      }
    }
    expect(matched).toBeGreaterThan(1_000);
    expect(withAmount).toBeGreaterThan(500);
  });

  test('桁区切りの後ろの空白', () => {
    const inputs = randomStrings(
      ['1', '0', '5', '640', ',', '.', ' ', '  ', '\t', '\n', 'a', '¥', '1, ', '000', ', 640'],
      16,
    );
    let changed = 0;
    for (const s of inputs) {
      const expected = s.replace(OLD_SPACE_AFTER_SEPARATOR_RE, '');
      expect(s.replace(SPACE_AFTER_SEPARATOR_RE, ''), JSON.stringify(s)).toBe(expected);
      if (expected !== s) {
        changed += 1;
      }
    }
    expect(changed).toBeGreaterThan(1_000);
  });

  test('点数の行', () => {
    const inputs = randomStrings(
      ['点数', '点', '数', '1', '23', '4567', '¥', 'a', ' ', 'X', 'お買上げ点数'],
      55,
    );
    let hits = 0;
    for (const s of inputs) {
      const expected = OLD_COUNT_ROW_RE.test(s);
      expect(fresh(COUNT_ROW_RE).test(s), JSON.stringify(s)).toBe(expected);
      if (expected) {
        hits += 1;
      }
    }
    expect(hits).toBeGreaterThan(100);
  });
});

describe('compact', () => {
  test('数字と数字の間の空白は 2 つ以上でも 1 つ残す', () => {
    expect(compact('170  340')).toBe('170 340');
    expect(compact('お茶 170  340 円')).toBe('お茶170 340円');
    expect(compact('170\t \t340')).toBe('170\t340');
  });

  test.each([
    ['170 340', '170 340'],
    ['お茶 170 340 円', 'お茶170 340円'],
    [' 1 a 2 ', '1a2'],
    ['a  1  b', 'a1b'],
    ['1  ', '1'],
  ])('1 つの空白・数字に挟まれない空白は従来どおり %s', (raw, expected) => {
    expect(compact(raw)).toBe(expected);
  });

  test('数字に 2 つ以上の空白で挟まれる並びが無ければ、元の式と同じに詰める', () => {
    const inputs = randomStrings(['1', '2', ' ', '  ', '\t', 'a', '¥', '円'], 23);
    let compared = 0;
    for (const s of inputs) {
      if (/\d\s{2,}\d/.test(s)) {
        continue;
      }
      expect(compact(s), JSON.stringify(s)).toBe(oldCompact(s));
      compared += 1;
    }
    expect(compared).toBeGreaterThan(5_000);
  });

  test('離れた 2 つの数字を 1 つの額に繋げない', () => {
    expect(closedTotal(['お茶 170  340', '合計 ¥340'])).toEqual(
      closedTotal(['お茶 170 340', '合計 ¥340']),
    );
    expect(closedTotal(['お茶 170  340', '合計 ¥340'])?.total).toBe(340);
  });
});

describe('長すぎる行', () => {
  const padded = (length: number): string => {
    const head = 'ランチ';
    const tail = '¥1,000';
    return head + ' '.repeat(length - head.length - tail.length) + tail;
  };

  test('上限ちょうどの行は読み、1 文字超えた行があれば合計を返さない', () => {
    expect(OCR_LINE_MAX_LENGTH).toBe(256);
    expect(padded(256)).toHaveLength(256);
    expect(closedTotal([padded(256), 'ドリンク ¥500', '合計 ¥1,500'])?.total).toBe(1500);
    expect(closedTotal([padded(257), 'ドリンク ¥500', '合計 ¥1,500'])).toBeUndefined();
  });

  test('長すぎる行があれば、抽出した合計をそのまま返す', () => {
    expect(decideTotal('', [padded(256), 'ドリンク ¥500', '合計 ¥1,500'])).toBe('1500');
    expect(decideTotal('', [padded(257), 'ドリンク ¥500', '合計 ¥1,500'])).toBe('');
  });
});

describe('照合の手間が行の長さで膨らまない', () => {
  test.each([
    ['数量と単価の形の長い数字', '1'.repeat(2000) + 'X' + '2'.repeat(4000) + 'Y'],
    ['行末の額の形の長い数字', 'ア' + '1'.repeat(20000) + 'X'],
    ['桁区切りの長い並び', '1' + ',000'.repeat(12000) + ','],
    ['点数の繰り返し', '点数'.repeat(60000) + '1X'],
  ])('closedTotal：%s', (_, line) => {
    let result: unknown = 'unset';
    expect(elapsedMs(() => (result = closedTotal(['ランチ ¥1,000', line])))).toBeLessThan(
      TIME_LIMIT_MS,
    );
    expect(result).toBeUndefined();
  });

  test('数量と単価の式', () => {
    const row = '1'.repeat(2000) + 'X' + '2'.repeat(4000) + 'Y';
    expect(elapsedMs(() => QUANTITY_LINE_RE.exec(row))).toBeLessThan(TIME_LIMIT_MS);
  });

  test('数字の間に長い空白が残る行を重ねても', () => {
    // 額が直前までの和と同じ行はそこで打ち切られるので、額を交互に変えて最後まで読ませる。
    const lines = Array.from(
      { length: 200 },
      (_, i) => 'ア1' + ' '.repeat(253) + (i % 2 ? '3' : '2'),
    );
    expect(lines[0]).toHaveLength(256);
    let result: unknown = 'unset';
    expect(elapsedMs(() => (result = closedTotal(lines)))).toBeLessThan(TIME_LIMIT_MS);
    expect(result).toBeUndefined();
  });

  test('点数の式', () => {
    const row = '点数'.repeat(60000) + '1X';
    expect(elapsedMs(() => COUNT_ROW_RE.test(row))).toBeLessThan(TIME_LIMIT_MS);
  });
});
