import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { ACCOUNTS_2026 } from '../tax-schema/2026/accounts';
import { ACCOUNT_DESCRIPTIONS, ASSET_DESCRIPTIONS } from '../tax-schema/2026/account-descriptions';
import { ITEM_WORDS } from '../tax-schema/2026/item-words';
/**
 * zh-TW の訳文に日本語の新字体が紛れ込んでいないことを見る。
 *
 * 方針は zh-TW.json の `$translator_note` にある通り「帳簿・科目名稱・.xtx 輸出は日文の
 * まま、それ以外は中文」。守るべきは一貫性で、訳すなら訳す・残すなら丸ごと残す。混ぜた
 * ものは、どちらの読み方をしても間違いになる（実際に「稅理士・税務署」のように 1 文の中で
 * 両方使っている箇所があった）。
 *
 * 判定は機械的にできる部分だけに絞る。繁体字の中国語に存在しない新字体の字だけを見て、
 * 原文のまま残すと決めた語（科目名・様式名など）を先に取り除いてから探す。
 *
 * 新字体を含まない日本語の語（`屆出` `除卻` のように繁体字で書かれた日本語）は字では拾えない
 * ので、語の一覧（JAPANESE_VOCAB）で見る。こちらは zh-TW.json に加えて zh-TW の説明書・
 * README などの文書も対象にする。
 */
const SHINJITAI: Record<string, string> = {
  税: '稅',
  国: '國',
  実: '實',
  検: '檢',
  発: '發',
  経: '經',
  売: '賣',
  払: '拂',
  円: '圓',
  対: '對',
  応: '應',
  産: '產',
  帰: '歸',
  届: '屆',
  継: '繼',
  営: '營',
  価: '價',
  険: '險',
  当: '當',
  会: '會',
  広: '廣',
  戸: '戶',
  関: '關',
  証: '證',
  単: '單',
  団: '團',
  図: '圖',
  数: '數',
  転: '轉',
  様: '樣',
  権: '權',
  済: '濟',
  状: '狀',
  歴: '歷',
  覧: '覽',
  訳: '譯',
  験: '驗',
  総: '總',
  齢: '齡',
  蔵: '藏',
  読: '讀',
};
/**
 * 日本語のまま残す語。ここに足してよいのは次の 4 つだけで、
 * 「置換すると面倒だから」で足してはいけない。
 *
 * 1. 勘定科目名（accounts.ts から自動で入るので手で書かない）
 * 2. 国税庁の様式・書類の正式名称
 * 3. かなを含む日本語の語句（かなが混じっている時点で中国語（繁体字）の文ではない）
 * 4. 台湾に対応する制度が無い日本の制度名（青色申告・白色申告・適格請求書・簡易課税）
 */
const KEEP_AS_JAPANESE = [
  // 様式・書類の正式名称
  '国税関係帳簿の電磁的記録等による保存等に係る75万円の青色申告特別控除・過少申告加算税の特例の適用を受ける旨の届出書',
  '国税関係帳簿の電磁的記録等による保存等に係る過少申告加算税の特例の適用を受ける旨の届出書',
  '電子取引の取引情報に係る電磁的記録に係る重加算税の加重措置の不適用の特例及び75万円の青色申告特別控除(個人事業者)の適用を受ける旨の届出書',
  '個別評価による貸倒引当金に関する明細書',
  '消費税及び地方消費税の申告書（簡易課税用）',
  '消費税及び地方消費税の申告書（一般用）',
  '消費税及び地方消費税の申告書',
  '収支内訳書',
  '消費税課税事業者選択届出書',
  '消費税簡易課税制度選択届出書',
  '任意の中間申告書を提出する旨の届出書',
  '青色申告決算書',
  '青色申告承認申請書',
  '譲渡所得の内訳書（確定申告書付表）【総合譲渡用】',
  '損益の通算の計算書',
  '新たに届出を行う事項',
  '減価償却資産の償却方法の届出書',
  '少額減価償却資産の特例',
  '在國稅廳文件中稱為「一括償却資産」',
  '確定申告書等作成コーナー',
  '消費税及び地方消費税申告',
  '所得税及び復興特別所得税申告',
  '税額控除に係る経過措置',
  '全仕様書',
  // 様式の欄名・文書名として引用している語句
  '「貸金の合計額」「繰入限度額」',
  '「減価償却費の計算」',
  '「取得価額」「償却の基礎になる金額」',
  '「償却の基礎になる金額」',
  '「本年分の普通償却費」「本年分の償却費合計」「本年分の必要経費算入額」',
  '「未償却残高」',
  '措法28之2（明細は別途保管）',
  '青色申告特別控除前の所得金額',
  '業務的規模の不動産所得と赤字の事業所得がある場合の青色申告特別控除',
  '給与所得の源泉徴収税額表',
  '令和 5 年度 税制改正の解説',
  // e-Tax の画面・メニューの表示名
  '申告・申請等',
  '修正申告書の作成',
  // アプリが伝票の摘要へ書き込む文字列
  '[再計上]',
  // 弥生形式 CSV に出力する科目名・税区分の値、取り込む CSV の列名、銀行の画面名、レシートの印字
  '貸倒引当金繰入額',
  '貸倒引当金繰入一括',
  '貸倒引当金繰入個別',
  '貸倒引当金繰入不動産',
  '貸倒引当金繰戻不動産',
  '礼金・権利金等不動産',
  '課対輸税軽減',
  '課対輸税',
  '課対',
  '共対',
  '非対',
  '対象外',
  '入出金明細',
  '入出金照会',
  '8%対象',
  '10%対象',
  '不動産所得用',
  // 台湾に対応する制度が無い日本の制度名
  '青色申告',
  '白色申告',
  '適格請求書',
  '簡易課稅',
  '簡易課税',
  // かなを含む日本語の語句
  '実機組み込み',
  '弥生会計',
  '所得から差し引かれる金額',
  '税金の計算',
];
/**
 * 日本語の語と中国語（繁体字）の訳が両方使われていたもの。中国語（繁体字）側に寄せる。
 *
 * 訳語は自分で決めていない。どれもこのファイルが既に使っているもので、日本語のまま
 * 残っている箇所と混在していた（7 つの文字列は 1 文の中で両方を使っていた）。
 *
 * 対訳がファイル内に無かった語（`除卻` `取得價額` など）は、標準的な台湾の用語を選んで
 * 下の JAPANESE_VOCAB に入れてある。
 */
const UNIFIED_TERMS: Record<string, string> = {
  償却: '折舊',
  償卻: '折舊',
  振替: '結轉',
  期首: '期初',
  棚卸: '庫存',
  繰戻: '沖回',
  按分: '分攤',
};
/**
 * 中国語（繁体字）に置き換える日本語の語。新字体を含まず、字の検査では拾えない。
 * 訳語は台湾の会計・税務で通じる用語を選び、ファイルが既に使っている語があればそれに合わせてある。
 *
 * - 申告（申告書・確定申告など）は申報。青色申告・白色申告は制度名なので KEEP_AS_JAPANESE
 * - 屆出は報備。申報（税の申告）とは別の語にしてある
 * - 仕入は科目名（仕入）と衝突するので、科目名の外で現れる形（特定課税仕入・最終仕入原価法）だけ見る
 * - 決算書は青色申告決算書と収支内訳書の総称として使われていた。白色申告にも当てはまる文脈では収支計算書にする
 */
const JAPANESE_VOCAB: readonly (readonly [RegExp, string])[] = [
  [/屆出|届出/, '報備'],
  [/除卻|除却/, '報廢'],
  [/取得價額|取得価額|取得費/, '取得成本'],
  [/控除/, '扣除'],
  [/申告/, '申報'],
  [/給與|給与/, '薪資'],
  [/專從者|専従者/, '專職家屬'],
  [/源泉/, '扣繳'],
  [/納付/, '繳納'],
  [/提出/, '提交'],
  [/承認/, '核准'],
  [/台帳/, '固定資產表'],
  [/洗替/, '沖回再提列'],
  [/差引/, '應納稅額'],
  [/繰入/, '提列'],
  [/雜所得/, '其他所得'],
  [/雜損/, '災害失竊等損失'],
  [/年分/, '年度'],
  [/勘定/, '會計科目'],
  [/損益通算|通算/, '盈虧互抵'],
  [/特定課稅仕入/, '特定課稅採購'],
  [/仕入原[價価]法/, '進貨成本法'],
  [/(?<!讀)取引/, '交易'],
  [/明細書/, '明細表'],
  [/決算書/, '收支計算書（青色申告決算書か収支内訳書）。青色だけの文脈は青色申告決算書'],
  [/利用者/, '使用者'],
  [/住所/, '住址'],
  [/事業所(?!得)/, '營業處所'],
  [/事業名(?!稱)/, '事業名稱'],
  [/廢業/, '歇業'],
  [/月別/, '逐月'],
  [/損益計算書/, '損益表'],
  [/個人事業主|個人事業者/, '自營業者'],
  [/假決算|仮決算/, '臨時結算'],
  [/減価償却|減價償[却卻]/, '折舊'],
  [/一括償[却卻]/, '3 年均等折舊資產'],
  [/償[却卻]/, '折舊'],
  [/賃貸|貸家/, '租賃・出租'],
  [/貸倒/, '呆帳'],
  [/家事分攤/, '公私分攤'],
  [/經過措置/, '過渡措施'],
  [/公的年金/, '公共年金'],
  [/介護/, '長照'],
  [/種別/, '種類'],
  [/(?<![合設再])計上/, '列入・認列'],
  [/(?<![收元輸])入金/, '入帳・收款'],
];

function stripKept(text: string, kept: readonly string[]): string {
  let out = text;
  for (const term of kept) {
    out = out.split(term).join('');
  }
  return out;
}

const messages = JSON.parse(readFileSync('messages/zh-TW.json', 'utf8')) as Record<string, unknown>;
// 説明書と README 類。インラインコードは CSV の列名のような実データの引用なので見ない。
const documents: Record<string, string> = Object.fromEntries(
  [
    ...readdirSync('docs/manual')
      .filter((name) => name.endsWith('_zh-TW.md'))
      .map((name) => `docs/manual/${name}`),
    ...readdirSync('.').filter((name) => name.endsWith('_zh-TW.md')),
  ].map((path) => [path, readFileSync(path, 'utf8').replace(/`[^`\n]*`/g, '')]),
);
// 科目名は帳簿そのものなので日本語のまま。長いものから消さないと部分一致で取りこぼす。
const kept = [...ACCOUNTS_2026.map((a) => a.name), ...KEEP_AS_JAPANESE].sort(
  (a, b) => b.length - a.length,
);

describe('zh-TW の訳文', () => {
  test('日本語の新字体が中国語（繁体字）の文に紛れていない', () => {
    const offenders: string[] = [];
    for (const [key, value] of Object.entries(messages)) {
      if (typeof value !== 'string') {
        continue;
      }
      const rest = stripKept(value, kept);
      const found = [...new Set([...rest].filter((c) => c in SHINJITAI))];
      if (found.length > 0) {
        const fix = found.map((c) => `${c}→${SHINJITAI[c]}`).join(' ');
        offenders.push(`${key}: ${fix}`);
      }
    }
    expect(offenders).toEqual([]);
  });
  // 1 文の中で両方使っているものは、どちらの方針で読んでも誤り。
  //
  // ここでも先に原文のまま残す語を取り除く。「消費税及び地方消費税の申告書」（様式名なので
  // 日本語のまま）と「課稅標準額」（中国語（繁体字））が同居するのは正しい姿で、これを誤りにすると
  // 税法の用語を言い換えて逃げることになる。
  test('同じ字の新字体と正體が同居していない', () => {
    const offenders: string[] = [];
    for (const [key, value] of Object.entries(messages)) {
      if (typeof value !== 'string') {
        continue;
      }
      const stripped = stripKept(value, kept);
      const both = [...new Set([...stripped].filter((c) => c in SHINJITAI))].filter((c) => {
        const traditional = SHINJITAI[c];
        return traditional !== undefined && stripped.includes(traditional);
      });
      if (both.length > 0) {
        offenders.push(`${key}: ${both.join(' ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });
  // 字ではなく語として日本語のまま残っていたもの。新字体を含まないので上の 2 つでは
  // 拾えない（`償却` `振替` `棚卸` など）。
  test('中国語（繁体字）の訳がある日本語の語が残っていない', () => {
    const offenders: string[] = [];
    for (const [key, value] of Object.entries(messages)) {
      if (typeof value !== 'string') {
        continue;
      }
      const stripped = stripKept(value, kept);
      const found = Object.keys(UNIFIED_TERMS).filter((jp) => stripped.includes(jp));
      if (found.length > 0) {
        const fix = found.map((jp) => `${jp}→${UNIFIED_TERMS[jp]}`).join(' ');
        offenders.push(`${key}: ${fix}`);
      }
    }
    expect(offenders).toEqual([]);
  });
  // 繁体字で書かれた日本語の語は新字体の検査に掛からない（`屆出` `除卻` `取得價額` など）。
  test('日本語の語が中国語（繁体字）の文に残っていない', () => {
    const offenders: string[] = [];
    for (const [key, value] of Object.entries(messages)) {
      if (typeof value !== 'string') {
        continue;
      }
      const stripped = stripKept(value, kept);
      for (const [pattern, use] of JAPANESE_VOCAB) {
        const hit = pattern.exec(stripped);
        if (hit !== null) {
          offenders.push(`${key}: ${hit[0]}→${use}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
  test('説明書・README に日本語の新字体が紛れていない', () => {
    const offenders: string[] = [];
    for (const [path, text] of Object.entries(documents)) {
      const found = [...new Set([...stripKept(text, kept)].filter((c) => c in SHINJITAI))];
      if (found.length > 0) {
        offenders.push(`${path}: ${found.map((c) => `${c}→${SHINJITAI[c]}`).join(' ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });
  test('説明書・README の中国語（繁体字）に日本語の語が残っていない', () => {
    const offenders: string[] = [];
    for (const [path, text] of Object.entries(documents)) {
      const stripped = stripKept(text, kept);
      for (const [pattern, use] of JAPANESE_VOCAB) {
        const hit = new RegExp(pattern.source, 'g');
        const found = [...stripped.matchAll(hit)].map((m) => m[0]);
        if (found.length > 0) {
          offenders.push(`${path}: ${found[0]}→${use} (${found.length})`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('語の表と科目の説明の中国語（繁体字）', () => {
  const texts: [string, string][] = [
    ...ITEM_WORDS.flatMap((item) =>
      item.words['zh-TW'].map((word): [string, string] => [item.id, word]),
    ),
    ...Object.entries({ ...ACCOUNT_DESCRIPTIONS, ...ASSET_DESCRIPTIONS }).flatMap(
      ([code, byLocale]): [string, string][] => [
        [code, byLocale['zh-TW'].description],
        [code, byLocale['zh-TW'].examples],
      ],
    ),
  ];

  test('日本語の新字体と日本語の語がない', () => {
    const offenders: string[] = [];
    for (const [id, value] of texts) {
      const stripped = stripKept(value, kept);
      const found = [
        ...[...stripped].filter((c) => c in SHINJITAI),
        ...Object.keys(UNIFIED_TERMS).filter((jp) => stripped.includes(jp)),
        ...JAPANESE_VOCAB.flatMap(([pattern]) => pattern.exec(stripped)?.[0] ?? []),
      ];
      if (found.length > 0) {
        offenders.push(`${id}: ${found.join(' ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
