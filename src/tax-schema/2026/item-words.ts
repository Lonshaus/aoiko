import type { InvoiceFreeReason } from '../../domain/invoice-answer';
// food は飲食料品の軽減税率、newspaper は定期購読の新聞、askFood は飲食の仕方を尋ねてから決める
export type Rate = 'standard' | 'food' | 'newspaper' | 'none' | 'askFood';

export type QuestionId =
  | 'split'
  | 'goods'
  | 'who'
  | 'whoAte'
  | 'guest'
  | 'serviceKind'
  | 'own'
  | 'job'
  | 'news'
  | 'abroad'
  | 'monthly'
  | 'incoming'
  | 'taxMethod'
  | 'years'
  | 'improve'
  | 'family'
  | 'notice'
  | 'employ'
  | 'withhold'
  | 'homeRent'
  | 'deposit20'
  | 'taxed'
  | 'ownCard'
  | 'opened'
  | 'whichTax'
  | 'food'
  | 'salesFood'
  | 'rentUse';

export type AnswerId =
  | 'yes'
  | 'no'
  | 'businessOnly'
  | 'shared'
  | 'privateOnly'
  | 'client'
  | 'employee'
  | 'self'
  | 'software'
  | 'books'
  | 'materials'
  | 'paper'
  | 'digital'
  | 'domestic'
  | 'overseas'
  | 'monthly'
  | 'once'
  | 'sent'
  | 'purchased'
  | 'inclusive'
  | 'exclusive'
  | 'restore'
  | 'upgrade'
  | 'completion'
  | 'directed'
  | 'home'
  | 'office'
  | 'food'
  | 'other'
  | 'incomeTax'
  | 'consumptionTax'
  | 'residential'
  | 'business'
  | 'land';

export type NoteId =
  | 'stampsOwnUse'
  | 'foreignSupplier'
  | 'visaAgentFee'
  | 'reverseCharge'
  | 'ticketShop'
  | 'shortLandRent'
  | 'exportSales'
  | 'bareLandParking'
  | 'socialInsuranceDeduction'
  | 'mutualAidDeduction'
  | 'lifeInsuranceDeduction'
  | 'donationDeduction'
  | 'medicalDeduction';

export type ReasonId =
  | 'breakdown'
  | 'badDebt'
  | 'taxExclusive'
  | 'prepaidYears'
  | 'longTermDeposit'
  | 'withholding'
  | 'beforeOpening'
  | 'searchAgain'
  | 'personalCard';

export type Outcome =
  | {
      account: string;
      rate: Rate;
      shared?: true;
      untaxedPart?: true;
      asset?: { below: string };
      invoiceFree?: InvoiceFreeReason;
      note?: NoteId;
    }
  | { ownUse: true; rate: Rate }
  | { refundOf: string; rate: Rate }
  | { ask: QuestionId; answers: { answer: AnswerId; result: Outcome }[] }
  | { amounts: 'principalInterest'; principal: string; interest: string }
  | { goto: 'detailed' | 'openingSetup'; reason: ReasonId }
  | { noEntry: ReasonId };

export interface ItemWord {
  id: string;
  kind: 'expense' | 'income';
  realEstate?: true;
  words: { ja: string[]; en: string[]; 'zh-TW': string[] };
  result: Outcome;
}
// askFood の答えと税率
export const ASK_FOOD_ANSWERS = [
  { answer: 'eatIn', rate: 'standard' },
  { answer: 'takeaway', rate: 'food' },
  { answer: 'alcohol', rate: 'standard' },
] as const satisfies readonly { answer: string; rate: Rate }[];
// 業種がここに当たるときだけ尋ね、それ以外は otherwise の答えとして扱う
export const INDUSTRY_QUESTIONS: Partial<
  Record<QuestionId, { industries: readonly string[]; otherwise: AnswerId }>
> = {
  salesFood: { industries: ['retail', 'food'], otherwise: 'other' },
};

const to = (
  account: string,
  rate: Rate,
  extra: {
    shared?: true;
    untaxedPart?: true;
    asset?: { below: string };
    invoiceFree?: InvoiceFreeReason;
    note?: NoteId;
  } = {},
): Outcome => ({ account, rate, ...extra });
const ask = (question: QuestionId, ...answers: [AnswerId, Outcome][]): Outcome => ({
  ask: question,
  answers: answers.map(([answer, result]) => ({ answer, result })),
});
const PRIVATE_USE = to('1610', 'none');
// 源泉徴収をする支払は、預り金の行が要るので借方・貸方の入力へ送る
const unlessWithheld = (result: Outcome): Outcome =>
  ask('withhold', ['yes', { goto: 'detailed', reason: 'withholding' }], ['no', result]);
// 従業員に払う給与と賞与は、家族かどうかから尋ねる
const PAY_TO_STAFF = ask(
  'family',
  ['yes', ask('notice', ['yes', to('5820', 'none')], ['no', PRIVATE_USE])],
  ['no', unlessWithheld(to('5230', 'none'))],
);

function row(
  id: string,
  kind: ItemWord['kind'],
  ja: string[],
  en: string[],
  zhTW: string[],
  result: Outcome,
): ItemWord {
  return { id, kind, words: { ja, en, 'zh-TW': zhTW }, result };
}
function realEstateRow(...args: Parameters<typeof row>): ItemWord {
  return { ...row(...args), realEstate: true };
}
// 借方・貸方の入力へ送る理由ごとに、行に使う科目。科目を探す画面はこれを候補に出す
export const DETAILED_ACCOUNTS: Partial<Record<ReasonId, readonly string[]>> = {
  breakdown: ['5190', '5110', '5180'],
  prepaidYears: ['5180', '1410'],
  longTermDeposit: ['5260'],
  badDebt: ['5270'],
  taxExclusive: [],
};

export const ITEM_WORDS: readonly ItemWord[] = [
  row(
    'mobilePhone',
    'expense',
    ['スマホ代', '携帯代', 'ケータイ代', '電話代', '通話料'],
    ['mobile phone bill', 'call charges'],
    ['手機費', '電話費', '通話費'],
    ask(
      'split',
      ['businessOnly', to('5150', 'standard')],
      ['shared', to('5150', 'standard', { shared: true })],
    ),
  ),
  row(
    'landline',
    'expense',
    ['固定電話', 'FAX代'],
    ['landline', 'fax'],
    ['市內電話', '傳真費'],
    ask(
      'split',
      ['businessOnly', to('5150', 'standard')],
      ['shared', to('5150', 'standard', { shared: true })],
    ),
  ),
  row(
    'internet',
    'expense',
    ['ネット代', 'インターネット', '光回線', 'プロバイダ'],
    ['internet', 'broadband', 'provider fee'],
    ['網路費', '光纖', '寬頻'],
    ask(
      'split',
      ['businessOnly', to('5150', 'standard')],
      ['shared', to('5150', 'standard', { shared: true })],
    ),
  ),
  row(
    'wifi',
    'expense',
    ['Wi-Fi代', 'ポケットWi-Fi'],
    ['Wi-Fi', 'pocket Wi-Fi'],
    ['Wi-Fi 費', '隨身網路分享器'],
    ask(
      'split',
      ['businessOnly', to('5150', 'standard')],
      ['shared', to('5150', 'standard', { shared: true })],
    ),
  ),
  row(
    'server',
    'expense',
    ['サーバー代', 'レンタルサーバー'],
    ['server fee', 'hosting'],
    ['主機費', '伺服器租用'],
    to('5150', 'standard'),
  ),
  row(
    'domain',
    'expense',
    ['ドメイン', 'ドメイン代'],
    ['domain name', 'domain fee'],
    ['網域', '網域費'],
    to('5150', 'standard'),
  ),
  row(
    'stamps',
    'expense',
    ['切手', '切手代'],
    ['stamps', 'postage stamps'],
    ['郵票'],
    ask(
      'goods',
      ['yes', to('5120', 'standard', { invoiceFree: 'post', note: 'stampsOwnUse' })],
      ['no', to('5150', 'standard', { invoiceFree: 'post', note: 'stampsOwnUse' })],
    ),
  ),
  row(
    'postcards',
    'expense',
    ['はがき', 'ハガキ代'],
    ['postcards'],
    ['明信片'],
    to('5150', 'standard', { invoiceFree: 'post', note: 'stampsOwnUse' }),
  ),
  row(
    'postage',
    'expense',
    ['郵送料', '郵便代', '書留'],
    ['postage', 'registered mail'],
    ['郵資', '掛號郵件'],
    ask('goods', ['yes', to('5120', 'standard')], ['no', to('5150', 'standard')]),
  ),
  row(
    'internationalPost',
    'expense',
    ['国際電話', '国際郵便'],
    ['international call', 'international mail'],
    ['國際電話', '國際郵件'],
    to('5150', 'none'),
  ),
  row(
    'telegram',
    'expense',
    ['電報'],
    ['telegram'],
    ['電報'],
    ask(
      'who',
      ['client', to('5170', 'standard')],
      ['employee', to('5220', 'standard')],
      ['self', to('5150', 'standard')],
    ),
  ),
  row(
    'cloudService',
    'expense',
    ['会計ソフト', 'クラウドサービス', 'オンラインサービス'],
    ['accounting software', 'cloud service', 'online service'],
    ['會計軟體', '雲端服務', '線上服務'],
    ask(
      'serviceKind',
      ['software', to('5150', 'standard', { note: 'foreignSupplier' })],
      ['books', to('5200', 'standard', { note: 'foreignSupplier' })],
      ['materials', to('5910', 'standard', { note: 'foreignSupplier' })],
    ),
  ),
  row(
    'subscription',
    'expense',
    ['サブスク', '月額ソフト'],
    ['subscription', 'monthly software'],
    ['訂閱', '月費軟體'],
    ask(
      'serviceKind',
      ['software', to('5150', 'standard', { note: 'foreignSupplier' })],
      ['books', to('5200', 'standard', { note: 'foreignSupplier' })],
      ['materials', to('5910', 'standard', { note: 'foreignSupplier' })],
    ),
  ),
  row(
    'stationery',
    'expense',
    ['文房具', '文具', '事務用品'],
    ['stationery', 'office supplies'],
    ['文具', '辦公用品'],
    to('5200', 'standard'),
  ),
  row(
    'writingSupplies',
    'expense',
    ['ペン', 'ボールペン', 'ノート', 'ファイル', '封筒'],
    ['pens', 'notebooks', 'envelopes'],
    ['原子筆', '筆記本', '信封'],
    to('5200', 'standard'),
  ),
  row(
    'paper',
    'expense',
    ['コピー用紙', '用紙', '領収書用紙'],
    ['copy paper', 'receipt paper'],
    ['影印紙', '收據紙'],
    to('5200', 'standard'),
  ),
  row(
    'ink',
    'expense',
    ['インク', 'トナー', 'インクカートリッジ'],
    ['ink', 'toner', 'ink cartridge'],
    ['墨水', '碳粉', '墨水匣'],
    to('5200', 'standard'),
  ),
  row(
    'copying',
    'expense',
    ['コピー代', 'プリント代'],
    ['photocopies', 'printing'],
    ['影印費', '列印費'],
    to('5200', 'standard'),
  ),
  row(
    'computer',
    'expense',
    ['パソコン', 'ノートパソコン', 'PC', '仕事用パソコン'],
    ['computer', 'laptop', 'PC'],
    ['電腦', '筆電'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'tablet',
    'expense',
    ['タブレット', 'プリンター', 'モニター'],
    ['tablet', 'printer', 'monitor'],
    ['平板', '印表機', '螢幕'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'phoneDevice',
    'expense',
    ['スマホ本体', '携帯電話本体', '機種変更'],
    ['smartphone handset', 'new phone'],
    ['手機本體', '換手機'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'peripherals',
    'expense',
    ['キーボード', 'マウス', 'USBメモリ', 'ケーブル'],
    ['keyboard', 'mouse', 'USB cable'],
    ['鍵盤', '滑鼠', '隨身碟'],
    to('5200', 'standard'),
  ),
  row(
    'deskChair',
    'expense',
    ['机', 'デスク', '椅子', 'いす', 'オフィスチェア'],
    ['desk', 'chair', 'office chair'],
    ['書桌', '椅子', '辦公椅'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'shelving',
    'expense',
    ['棚', '本棚', 'ロッカー', '家具'],
    ['shelf', 'locker', 'furniture'],
    ['層架', '置物櫃', '家具'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'camera',
    'expense',
    ['カメラ', 'レンズ', 'マイク'],
    ['camera', 'lens', 'microphone'],
    ['相機', '鏡頭', '麥克風'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'tools',
    'expense',
    ['工具', '道具', '作業道具'],
    ['tools', 'work tools'],
    ['工具', '作業工具'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'bicycle',
    'expense',
    ['自転車'],
    ['bicycle'],
    ['腳踏車', '自行車'],
    to('1514', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'appliances',
    'expense',
    ['電子レンジ', '冷蔵庫', '掃除機'],
    ['microwave', 'refrigerator', 'vacuum cleaner'],
    ['微波爐', '冰箱', '吸塵器'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'cashRegister',
    'expense',
    ['レジ', 'レジスター'],
    ['cash register'],
    ['收銀機'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'software',
    'expense',
    ['ソフト', 'ソフトウェア', '買い切りソフト'],
    ['software', 'software licence'],
    ['軟體', '買斷軟體'],
    to('1516', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'app',
    'expense',
    ['アプリ', 'アプリ代'],
    ['app', 'app purchase'],
    ['應用程式', 'App 費用'],
    to('5200', 'standard', { note: 'foreignSupplier' }),
  ),
  row(
    'batteries',
    'expense',
    ['電池', '電球', '蛍光灯'],
    ['batteries', 'light bulbs'],
    ['電池', '燈泡', '燈管'],
    to('5200', 'standard'),
  ),
  row(
    'cleaningSupplies',
    'expense',
    ['掃除用品', '洗剤', 'ゴミ袋', 'ティッシュ', '日用品'],
    ['cleaning supplies', 'detergent', 'bin bags'],
    ['清潔用品', '洗劑', '垃圾袋'],
    ask(
      'split',
      ['businessOnly', to('5200', 'standard')],
      ['shared', to('5200', 'standard', { shared: true })],
    ),
  ),
  row(
    'tableware',
    'expense',
    ['食器', 'コーヒーカップ'],
    ['tableware', 'coffee cups'],
    ['餐具', '咖啡杯'],
    to('5200', 'standard'),
  ),
  row(
    'keys',
    'expense',
    ['合鍵', '鍵の交換'],
    ['spare key', 'lock replacement'],
    ['備份鑰匙', '換鎖'],
    to('5200', 'standard'),
  ),
  row(
    'businessCards',
    'expense',
    ['名刺', '名刺代'],
    ['business cards'],
    ['名片'],
    to('5200', 'standard'),
  ),
  row(
    'seal',
    'expense',
    ['印鑑', 'はんこ', '屋号印'],
    ['name seal', 'company stamp'],
    ['印章', '商號章'],
    ask('own', ['yes', to('5200', 'standard')], ['no', PRIVATE_USE]),
  ),
  row(
    'books',
    'expense',
    ['本', '書籍', '本代', '専門書', '雑誌', '参考書'],
    ['books', 'magazines', 'reference books'],
    ['書籍', '雜誌', '參考書'],
    ask('job', ['yes', to('5200', 'standard')], ['no', PRIVATE_USE]),
  ),
  row(
    'ebooks',
    'expense',
    ['電子書籍'],
    ['e-books'],
    ['電子書'],
    ask('job', ['yes', to('5200', 'standard', { note: 'foreignSupplier' })], ['no', PRIVATE_USE]),
  ),
  row(
    'newspaper',
    'expense',
    ['新聞', '新聞代', '新聞購読'],
    ['newspaper', 'newspaper subscription'],
    ['報紙', '訂報'],
    ask('news', ['paper', to('5200', 'newspaper')], ['digital', to('5200', 'standard')]),
  ),
  row(
    'petrol',
    'expense',
    ['ガソリン', 'ガソリン代', '給油'],
    ['petrol', 'gasoline', 'refuelling'],
    ['汽油', '加油'],
    ask(
      'split',
      ['businessOnly', to('5200', 'standard')],
      ['shared', to('5200', 'standard', { shared: true })],
    ),
  ),
  row(
    'diesel',
    'expense',
    ['軽油', '軽油代'],
    ['diesel'],
    ['柴油'],
    ask(
      'split',
      ['businessOnly', to('5200', 'standard', { untaxedPart: true })],
      ['shared', to('5200', 'standard', { shared: true, untaxedPart: true })],
    ),
  ),
  row(
    'workClothes',
    'expense',
    ['作業着', '作業服', 'ユニフォーム', '制服'],
    ['work clothes', 'uniform'],
    ['工作服', '制服'],
    ask('who', ['employee', to('5220', 'standard')], ['self', to('5200', 'standard')]),
  ),
  row(
    'shoppingBags',
    'expense',
    ['レジ袋', 'ショップバッグ'],
    ['shopping bags', 'carrier bags'],
    ['購物袋', '手提袋'],
    to('5200', 'standard'),
  ),
  row(
    'officeTea',
    'expense',
    ['お茶(事務所用)', 'コーヒー豆', 'お茶菓子'],
    ['office tea', 'coffee beans', 'snacks for guests'],
    ['辦公室茶水', '咖啡豆', '待客茶點'],
    ask('guest', ['client', to('5170', 'food')], ['self', to('5200', 'food')]),
  ),
  row(
    'train',
    'expense',
    ['電車代', '電車賃', '地下鉄'],
    ['train fare', 'subway'],
    ['電車費', '捷運', '地鐵'],
    to('5140', 'standard', { invoiceFree: 'transport' }),
  ),
  row(
    'bus',
    'expense',
    ['バス代'],
    ['bus fare'],
    ['公車費'],
    to('5140', 'standard', { invoiceFree: 'transport' }),
  ),
  row(
    'taxi',
    'expense',
    ['タクシー', 'タクシー代'],
    ['taxi'],
    ['計程車', '計程車費'],
    ask('guest', ['client', to('5170', 'standard')], ['self', to('5140', 'standard')]),
  ),
  row(
    'bulletTrain',
    'expense',
    ['新幹線', '特急券'],
    ['bullet train', 'express ticket'],
    ['新幹線', '特急券'],
    to('5140', 'standard', { invoiceFree: 'transport' }),
  ),
  row(
    'flight',
    'expense',
    ['飛行機代', '航空券'],
    ['flight', 'airfare', 'plane ticket'],
    ['機票', '飛機票'],
    ask('abroad', ['domestic', to('5140', 'standard')], ['overseas', to('5140', 'none')]),
  ),
  row(
    'hotel',
    'expense',
    ['ホテル', 'ホテル代', '宿泊費', '宿代'],
    ['hotel', 'accommodation'],
    ['飯店', '住宿費'],
    ask('abroad', ['domestic', to('5140', 'standard')], ['overseas', to('5140', 'none')]),
  ),
  row(
    'businessTrip',
    'expense',
    ['出張', '出張費', '交通費'],
    ['business trip', 'travel expenses'],
    ['出差', '出差費', '交通費'],
    ask('abroad', ['domestic', to('5140', 'standard')], ['overseas', to('5140', 'none')]),
  ),
  row(
    'tolls',
    'expense',
    ['高速代', '高速道路', 'ETC', '有料道路'],
    ['motorway toll', 'ETC', 'toll road'],
    ['過路費', '高速公路', '收費道路'],
    to('5140', 'standard'),
  ),
  row(
    'parking',
    'expense',
    ['駐車場', '駐車場代', '駐車料金'],
    ['parking', 'parking fee'],
    ['停車場', '停車費'],
    ask('monthly', ['monthly', to('5260', 'standard')], ['once', to('5140', 'standard')]),
  ),
  row(
    'coinParking',
    'expense',
    ['コインパーキング', 'パーキング'],
    ['coin parking', 'pay-by-the-hour parking'],
    ['投幣停車場', '計時停車'],
    to('5140', 'standard'),
  ),
  row(
    'carRental',
    'expense',
    ['レンタカー', 'カーシェア'],
    ['rental car', 'car sharing'],
    ['租車', '共享汽車'],
    to('5140', 'standard'),
  ),
  row(
    'commuting',
    'expense',
    ['定期代', '通勤手当', '従業員の交通費'],
    ['commuter pass', 'commuting allowance'],
    ['月票', '通勤津貼', '員工交通費'],
    to('5140', 'standard'),
  ),
  row(
    'visa',
    'expense',
    ['ビザ', '査証'],
    ['visa'],
    ['簽證'],
    to('5140', 'none', { note: 'visaAgentFee' }),
  ),
  row(
    'airportFee',
    'expense',
    ['空港使用料'],
    ['airport fee', 'airport charge'],
    ['機場使用費', '機場稅'],
    ask('abroad', ['domestic', to('5140', 'standard')], ['overseas', to('5140', 'none')]),
  ),
  row(
    'entertaining',
    'expense',
    ['接待', '会食', '取引先との食事', '取引先と飲み会'],
    ['client entertainment', 'dinner with a client', 'drinks with a client'],
    ['招待客戶', '聚餐', '應酬'],
    ask('whoAte', ['yes', to('5170', 'askFood')], ['no', PRIVATE_USE]),
  ),
  row(
    'meetingCoffee',
    'expense',
    ['打ち合わせのコーヒー', 'カフェ代', '喫茶店', '打ち合わせ'],
    ['meeting coffee', 'cafe', 'meeting'],
    ['開會咖啡', '咖啡店', '洽談'],
    ask('whoAte', ['yes', to('5170', 'askFood')], ['no', PRIVATE_USE]),
  ),
  row(
    'lunchMeeting',
    'expense',
    ['ランチミーティング', '打ち合わせのランチ'],
    ['lunch meeting', 'business lunch'],
    ['午餐會議', '商務午餐'],
    ask('whoAte', ['yes', to('5170', 'askFood')], ['no', PRIVATE_USE]),
  ),
  row(
    'meetingBento',
    'expense',
    ['会議の弁当', '弁当代(打ち合わせ)'],
    ['meeting lunch box', 'bento for a meeting'],
    ['會議便當'],
    ask('whoAte', ['yes', to('5170', 'askFood')], ['no', PRIVATE_USE]),
  ),
  row(
    'seasonalGift',
    'expense',
    ['お中元', 'お歳暮'],
    ['midsummer gift', 'year-end gift'],
    ['中元禮', '年節禮品', '歲末禮'],
    ask('food', ['food', to('5170', 'food')], ['other', to('5170', 'standard')]),
  ),
  row(
    'present',
    'expense',
    ['手土産', 'お土産', '菓子折り', '贈り物'],
    ['gift', 'souvenir', 'box of sweets'],
    ['伴手禮', '禮盒', '禮物'],
    ask('food', ['food', to('5170', 'food')], ['other', to('5170', 'standard')]),
  ),
  row(
    'condolence',
    'expense',
    ['香典', 'お悔やみ'],
    ['condolence money'],
    ['奠儀', '白包'],
    ask('who', ['client', to('5170', 'none')], ['employee', to('5220', 'none')]),
  ),
  row(
    'celebrationMoney',
    'expense',
    ['ご祝儀', '結婚祝い', '開店祝い', 'お見舞い', '餞別'],
    ['celebration money', 'congratulatory gift', 'get-well money'],
    ['紅包', '禮金', '慰問金'],
    ask('who', ['client', to('5170', 'none')], ['employee', to('5220', 'none')]),
  ),
  row(
    'flowers',
    'expense',
    ['花代', '供花', 'お祝いの花'],
    ['flowers', 'funeral flowers', 'celebration flowers'],
    ['鮮花', '花籃', '弔唁花'],
    ask('who', ['client', to('5170', 'standard')], ['employee', to('5220', 'standard')]),
  ),
  row(
    'giftVoucher',
    'expense',
    ['商品券', 'ギフト券'],
    ['gift voucher', 'gift card'],
    ['商品券', '禮券'],
    to('5170', 'none'),
  ),
  row(
    'golf',
    'expense',
    ['ゴルフ', 'ゴルフ代'],
    ['golf'],
    ['高爾夫', '球敘'],
    to('5170', 'standard'),
  ),
  row(
    'networking',
    'expense',
    ['懇親会', '交流会', '忘年会(取引先)'],
    ['networking party', 'social gathering'],
    ['聯誼會', '交流會', '客戶尾牙'],
    ask('who', ['client', to('5170', 'standard')], ['employee', to('5220', 'standard')]),
  ),
  row(
    'referralFee',
    'expense',
    ['紹介料', '紹介のお礼'],
    ['referral fee', 'thanks for an introduction'],
    ['介紹費', '介紹謝禮'],
    to('5170', 'standard'),
  ),
  row(
    'advertising',
    'expense',
    ['広告', '広告費', '広告代'],
    ['advertising', 'advertisement'],
    ['廣告', '廣告費'],
    to('5160', 'standard'),
  ),
  row(
    'onlineAds',
    'expense',
    ['ネット広告', 'リスティング広告', 'SNS広告', 'バナー広告'],
    ['online ads', 'search ads', 'social media ads'],
    ['網路廣告', '關鍵字廣告', '社群廣告'],
    to('5160', 'standard', { note: 'reverseCharge' }),
  ),
  row(
    'flyers',
    'expense',
    ['チラシ', 'ポスター', 'パンフレット', 'カタログ'],
    ['flyers', 'posters', 'brochures'],
    ['傳單', '海報', '型錄'],
    to('5160', 'standard'),
  ),
  row(
    'signboard',
    'expense',
    ['看板', '看板代'],
    ['signboard', 'shop sign'],
    ['招牌'],
    to('1510', 'standard', { asset: { below: '5160' } }),
  ),
  row(
    'website',
    'expense',
    ['ホームページ制作', 'ホームページ', 'ウェブサイト制作', 'サイト制作'],
    ['website production', 'homepage', 'web design'],
    ['網站製作', '官方網站', '網頁設計'],
    to('1516', 'standard', { asset: { below: '5160' } }),
  ),
  row(
    'novelties',
    'expense',
    ['ノベルティ', '景品', '粗品', '名入りカレンダー'],
    ['promotional goods', 'giveaways'],
    ['贈品', '宣傳品', '廣告月曆'],
    to('5160', 'standard'),
  ),
  row(
    'recruiting',
    'expense',
    ['求人広告', '求人'],
    ['job advertisement', 'recruiting'],
    ['徵才廣告', '招募'],
    to('5160', 'standard'),
  ),
  row(
    'exhibition',
    'expense',
    ['展示会', '出展料'],
    ['exhibition', 'booth fee'],
    ['展覽', '參展費'],
    ask('abroad', ['domestic', to('5160', 'standard')], ['overseas', to('5160', 'none')]),
  ),
  row(
    'samples',
    'expense',
    ['サンプル', '試供品', '見本品'],
    ['samples', 'testers'],
    ['樣品', '試用品'],
    to('5160', 'standard'),
  ),
  row(
    'shipping',
    'expense',
    ['送料', '発送費', '宅配便', '宅配便代', '配送料'],
    ['shipping', 'courier', 'delivery charge'],
    ['運費', '宅配費', '寄送費'],
    ask('incoming', ['sent', to('5120', 'standard')], ['purchased', to('5020', 'standard')]),
  ),
  row('parcel', 'expense', ['小包'], ['parcel'], ['包裹'], to('5120', 'standard')),
  row(
    'overseasShipping',
    'expense',
    ['海外発送', '国際宅配便'],
    ['overseas shipping', 'international courier'],
    ['海外寄送', '國際快遞'],
    to('5120', 'none'),
  ),
  row(
    'packaging',
    'expense',
    ['段ボール', 'ダンボール', '梱包材', '緩衝材', 'ガムテープ'],
    ['cardboard boxes', 'packing material', 'packing tape'],
    ['紙箱', '包材', '膠帶'],
    ask('goods', ['yes', to('5120', 'standard')], ['no', to('5200', 'standard')]),
  ),
  row(
    'moving',
    'expense',
    ['引っ越し', '引越し代', '事務所の引っ越し'],
    ['moving costs', 'office move'],
    ['搬家費', '辦公室搬遷'],
    ask(
      'split',
      ['businessOnly', to('5910', 'standard')],
      ['shared', to('5910', 'standard', { shared: true })],
    ),
  ),
  row(
    'electricity',
    'expense',
    ['電気代', '電気料金'],
    ['electricity bill', 'power'],
    ['電費'],
    ask(
      'split',
      ['businessOnly', to('5130', 'standard')],
      ['shared', to('5130', 'standard', { shared: true })],
    ),
  ),
  row(
    'gas',
    'expense',
    ['ガス代', 'プロパンガス'],
    ['gas bill', 'propane'],
    ['瓦斯費', '桶裝瓦斯'],
    ask(
      'split',
      ['businessOnly', to('5130', 'standard')],
      ['shared', to('5130', 'standard', { shared: true })],
    ),
  ),
  row(
    'water',
    'expense',
    ['水道代', '下水道'],
    ['water bill', 'sewerage'],
    ['水費', '下水道費'],
    ask(
      'split',
      ['businessOnly', to('5130', 'standard')],
      ['shared', to('5130', 'standard', { shared: true })],
    ),
  ),
  row(
    'heatingOil',
    'expense',
    ['灯油', '灯油代'],
    ['kerosene', 'heating oil'],
    ['煤油'],
    ask(
      'split',
      ['businessOnly', to('5130', 'standard')],
      ['shared', to('5130', 'standard', { shared: true })],
    ),
  ),
  row(
    'revenueStamps',
    'expense',
    ['収入印紙', '印紙', '印紙代'],
    ['revenue stamps'],
    ['印花', '印花稅票'],
    to('5110', 'none', { note: 'ticketShop' }),
  ),
  row(
    'sealCertificate',
    'expense',
    ['印鑑証明', '印鑑登録証明書'],
    ['seal registration certificate'],
    ['印鑑證明'],
    to('5110', 'none'),
  ),
  row(
    'residentRecord',
    'expense',
    ['住民票', '戸籍', '証明書発行'],
    ['resident record', 'family register', 'certificate fee'],
    ['戶籍謄本', '居住證明', '證明書規費'],
    ask('job', ['yes', to('5110', 'none')], ['no', PRIVATE_USE]),
  ),
  row(
    'businessTax',
    'expense',
    ['個人事業税', '事業税'],
    ['business tax', 'enterprise tax'],
    ['個人事業稅', '營業稅金'],
    to('5110', 'none'),
  ),
  row(
    'propertyTax',
    'expense',
    ['固定資産税', '償却資産税'],
    ['property tax', 'depreciable assets tax'],
    ['固定資產稅', '房屋稅'],
    ask(
      'split',
      ['businessOnly', to('5110', 'none')],
      ['shared', to('5110', 'none', { shared: true })],
      ['privateOnly', PRIVATE_USE],
    ),
  ),
  row(
    'carTax',
    'expense',
    ['自動車税', '軽自動車税'],
    ['car tax', 'light vehicle tax'],
    ['汽車稅', '牌照稅'],
    ask(
      'split',
      ['businessOnly', to('5110', 'none')],
      ['shared', to('5110', 'none', { shared: true })],
    ),
  ),
  row(
    'weightTax',
    'expense',
    ['重量税', '自動車重量税'],
    ['weight tax', 'vehicle weight tax'],
    ['重量稅', '汽車重量稅'],
    ask(
      'split',
      ['businessOnly', to('5110', 'none')],
      ['shared', to('5110', 'none', { shared: true })],
    ),
  ),
  row(
    'consumptionTaxPayment',
    'expense',
    ['消費税の納付', '消費税'],
    ['consumption tax payment'],
    ['繳消費稅', '消費稅'],
    ask(
      'taxMethod',
      ['inclusive', to('5110', 'none')],
      ['exclusive', { goto: 'detailed', reason: 'taxExclusive' }],
    ),
  ),
  row(
    'registrationTax',
    'expense',
    ['登録免許税', '不動産取得税'],
    ['registration tax', 'real estate acquisition tax'],
    ['登記規費', '不動產取得稅'],
    to('5110', 'none'),
  ),
  row(
    'chamberDues',
    'expense',
    ['商工会費', '商工会議所の会費', '商店会費', '組合費', '同業者組合'],
    ['chamber of commerce dues', 'trade association fee'],
    ['商工會會費', '公會會費'],
    to('5110', 'none'),
  ),
  row(
    'blueReturnDues',
    'expense',
    ['青色申告会の会費'],
    ['blue return association dues'],
    ['青色申告會會費'],
    to('5110', 'none'),
  ),
  row(
    'customs',
    'expense',
    ['関税'],
    ['customs duty', 'import duty'],
    ['關稅'],
    ask('incoming', ['sent', to('5110', 'none')], ['purchased', to('5020', 'none')]),
  ),
  row(
    'fireInsurance',
    'expense',
    ['火災保険', '地震保険'],
    ['fire insurance', 'earthquake insurance'],
    ['火災保險', '地震險'],
    ask('years', ['yes', { goto: 'detailed', reason: 'prepaidYears' }], ['no', to('5180', 'none')]),
  ),
  row(
    'carInsurance',
    'expense',
    ['自動車保険', '任意保険', '自賠責', '車の保険'],
    ['car insurance', 'compulsory liability insurance'],
    ['汽車保險', '車險', '強制險'],
    ask(
      'split',
      ['businessOnly', to('5180', 'none')],
      ['shared', to('5180', 'none', { shared: true })],
    ),
  ),
  row(
    'liabilityInsurance',
    'expense',
    ['賠償責任保険', '盗難保険'],
    ['liability insurance', 'theft insurance'],
    ['責任險', '竊盜險'],
    to('5180', 'none'),
  ),
  row(
    'repair',
    'expense',
    ['修理', '修理代', 'パソコン修理', 'スマホ修理'],
    ['repair', 'computer repair', 'phone repair'],
    ['修理費', '電腦維修', '手機維修'],
    to('5190', 'standard'),
  ),
  row(
    'carRepair',
    'expense',
    ['車の修理', 'パンク修理', 'タイヤ交換', 'オイル交換'],
    ['car repair', 'tyre change', 'oil change'],
    ['汽車維修', '換輪胎', '換機油'],
    ask(
      'split',
      ['businessOnly', to('5190', 'standard')],
      ['shared', to('5190', 'standard', { shared: true })],
    ),
  ),
  row(
    'shopRepair',
    'expense',
    ['店の修理', '壁の修理', '水道の修理'],
    ['shop repair', 'wall repair', 'plumbing repair'],
    ['店面修繕', '牆面修補', '水管維修'],
    ask(
      'improve',
      ['restore', to('5190', 'standard')],
      ['upgrade', to('1511', 'standard', { asset: { below: '5190' } })],
    ),
  ),
  row(
    'renovation',
    'expense',
    ['リフォーム', '改装', '改修'],
    ['renovation', 'refurbishment'],
    ['翻修', '改裝', '整修'],
    ask(
      'improve',
      ['restore', to('5190', 'standard')],
      ['upgrade', to('1511', 'standard', { asset: { below: '5190' } })],
    ),
  ),
  row(
    'maintenance',
    'expense',
    ['保守料', 'メンテナンス', '点検'],
    ['maintenance', 'inspection'],
    ['保養費', '維護', '檢修'],
    to('5190', 'standard'),
  ),
  row(
    'carWash',
    'expense',
    ['洗車', '洗車代'],
    ['car wash'],
    ['洗車'],
    ask(
      'split',
      ['businessOnly', to('5190', 'standard')],
      ['shared', to('5190', 'standard', { shared: true })],
    ),
  ),
  row(
    'vehicleInspection',
    'expense',
    ['車検', '車検代'],
    ['vehicle inspection', 'shaken'],
    ['驗車', '車檢'],
    { goto: 'detailed', reason: 'breakdown' },
  ),
  row(
    'employeeInsurance',
    'expense',
    ['従業員の社会保険', '雇用保険', '労災保険', '労働保険', '厚生年金(従業員分)'],
    ["employees' social insurance", 'employment insurance', 'workers accident insurance'],
    ['員工社會保險', '雇用保險', '勞災保險'],
    to('5220', 'none'),
  ),
  row(
    'healthCheck',
    'expense',
    ['従業員の健康診断'],
    ["employees' health check"],
    ['員工健康檢查'],
    to('5220', 'standard'),
  ),
  row(
    'staffParty',
    'expense',
    ['従業員の忘年会', '従業員と飲み会', '社員旅行'],
    ['staff party', 'company trip'],
    ['員工尾牙', '員工聚餐', '員工旅遊'],
    to('5220', 'standard'),
  ),
  row(
    'staffCelebration',
    'expense',
    ['従業員のお祝い', '従業員への香典'],
    ['gift money to employees'],
    ['員工紅包', '員工奠儀'],
    to('5220', 'none'),
  ),
  row(
    'uniformCleaning',
    'expense',
    ['制服のクリーニング'],
    ['uniform cleaning'],
    ['制服送洗'],
    ask('who', ['employee', to('5220', 'standard')], ['self', to('5910', 'standard')]),
  ),
  row(
    'salary',
    'expense',
    ['給料', '給与', '従業員の給料', '残業代'],
    ['salary', 'wages', 'overtime pay'],
    ['薪水', '薪資', '加班費'],
    PAY_TO_STAFF,
  ),
  row(
    'partTimePay',
    'expense',
    ['バイト代', 'アルバイト代', 'パート代'],
    ['part-time wages'],
    ['工讀費', '兼職薪資', '計時人員薪水'],
    PAY_TO_STAFF,
  ),
  row('bonus', 'expense', ['ボーナス', '賞与'], ['bonus'], ['獎金', '年終獎金'], PAY_TO_STAFF),
  // 同じ生計の親族への支払は経費にならず、例外は給与だけなので、退職金は専従者給与にしない
  // （所得税法56条・57条）
  row(
    'severancePay',
    'expense',
    ['退職金'],
    ['severance pay', 'retirement pay'],
    ['退職金'],
    ask('family', ['yes', PRIVATE_USE], ['no', unlessWithheld(to('5230', 'none'))]),
  ),
  row(
    'familyPay',
    'expense',
    ['家族への給料', '専従者給与', '妻の給料', '夫の給料'],
    ['pay to family members', "spouse's salary"],
    ['家人薪水', '配偶薪水'],
    ask('notice', ['yes', to('5820', 'none')], ['no', PRIVATE_USE]),
  ),
  row(
    'outsourcing',
    'expense',
    ['外注', '外注費', '下請け', '加工賃'],
    ['outsourcing', 'subcontracting', 'processing fee'],
    ['外包', '外包費', '加工費'],
    unlessWithheld(to('5240', 'standard')),
  ),
  row(
    'contractWork',
    'expense',
    ['業務委託', '業務委託費', '手伝ってもらった謝礼'],
    ['service contract', 'fee for helping out'],
    ['業務委託', '幫忙的謝禮'],
    ask(
      'employ',
      [
        'completion',
        ask(
          'withhold',
          ['yes', { goto: 'detailed', reason: 'withholding' }],
          ['no', to('5240', 'standard')],
        ),
      ],
      [
        'directed',
        ask(
          'withhold',
          ['yes', { goto: 'detailed', reason: 'withholding' }],
          ['no', to('5230', 'none')],
        ),
      ],
    ),
  ),
  row(
    'designOrder',
    'expense',
    ['デザイン料', 'ロゴ制作', 'イラスト依頼', 'プログラミング外注'],
    ['design fee', 'logo design', 'illustration order'],
    ['設計費', '標誌設計', '插畫委託'],
    unlessWithheld(to('5240', 'standard')),
  ),
  row(
    'dispatchStaff',
    'expense',
    ['派遣', '人材派遣'],
    ['temporary staff', 'agency staff'],
    ['派遣', '派遣人力'],
    to('5240', 'standard'),
  ),
  row(
    'loanInterest',
    'expense',
    ['利息', '借入の利息', 'ローンの利息', '支払利息'],
    ['loan interest', 'interest paid'],
    ['貸款利息', '借款利息'],
    ask('job', ['yes', to('5250', 'none')], ['no', PRIVATE_USE]),
  ),
  row(
    'instalmentFee',
    'expense',
    ['リボ手数料', '分割払いの手数料'],
    ['revolving fee', 'instalment fee'],
    ['循環利息手續費', '分期手續費'],
    ask('job', ['yes', to('5250', 'none')], ['no', PRIVATE_USE]),
  ),
  row(
    'billDiscount',
    'expense',
    ['手形割引料'],
    ['bill discount fee'],
    ['票據貼現費'],
    to('5250', 'none'),
  ),
  row(
    'officeRent',
    'expense',
    ['家賃', '事務所家賃', '店舗家賃', 'テナント料'],
    ['rent', 'office rent', 'shop rent'],
    ['房租', '辦公室租金', '店租'],
    ask(
      'homeRent',
      ['home', to('5260', 'none', { shared: true })],
      ['office', to('5260', 'standard')],
    ),
  ),
  row(
    'homeRent',
    'expense',
    ['自宅の家賃', '自宅兼事務所の家賃'],
    ['home rent', 'home office rent'],
    ['自家房租', '住家兼辦公室房租'],
    ask(
      'split',
      ['businessOnly', to('5260', 'none')],
      ['shared', to('5260', 'none', { shared: true })],
      ['privateOnly', PRIVATE_USE],
    ),
  ),
  row(
    'serviceCharge',
    'expense',
    ['共益費', '管理費'],
    ['common service charge', 'management fee'],
    ['公共費用', '管理費'],
    ask(
      'homeRent',
      ['home', to('5260', 'none', { shared: true })],
      ['office', to('5260', 'standard')],
    ),
  ),
  row(
    'monthlyParking',
    'expense',
    ['月極駐車場', '月ぎめ駐車場'],
    ['monthly parking'],
    ['月租停車位', '月租車位'],
    ask(
      'split',
      ['businessOnly', to('5260', 'standard')],
      ['shared', to('5260', 'standard', { shared: true })],
    ),
  ),
  row(
    'warehouse',
    'expense',
    ['倉庫', '倉庫代', 'トランクルーム'],
    ['warehouse', 'storage unit'],
    ['倉庫', '倉庫租金', '迷你倉'],
    to('5260', 'standard'),
  ),
  row(
    'rentalOffice',
    'expense',
    ['レンタルオフィス', 'シェアオフィス'],
    ['rental office', 'shared office'],
    ['出租辦公室', '共享辦公室'],
    to('5260', 'standard'),
  ),
  row(
    'meetingRoom',
    'expense',
    ['会議室', 'レンタルスペース'],
    ['meeting room', 'rental space'],
    ['會議室', '場地租借'],
    to('5910', 'standard'),
  ),
  row(
    'landRent',
    'expense',
    ['地代', '土地を借りる'],
    ['land rent', 'leasing land'],
    ['地租', '租用土地'],
    to('5260', 'none', { note: 'shortLandRent' }),
  ),
  row(
    'keyMoney',
    'expense',
    ['礼金', '更新料'],
    ['key money', 'renewal fee'],
    ['禮金（租屋）', '續約費'],
    ask(
      'homeRent',
      [
        'home',
        ask(
          'deposit20',
          ['yes', { goto: 'detailed', reason: 'longTermDeposit' }],
          ['no', to('5260', 'none', { shared: true })],
        ),
      ],
      [
        'office',
        ask(
          'deposit20',
          ['yes', { goto: 'detailed', reason: 'longTermDeposit' }],
          ['no', to('5260', 'standard')],
        ),
      ],
    ),
  ),
  row(
    'badDebt',
    'expense',
    ['貸し倒れ', '回収できない売掛金', '未払いのまま倒産'],
    ['bad debt', 'uncollectible receivable'],
    ['呆帳', '收不回的貨款', '客戶倒閉'],
    { goto: 'detailed', reason: 'badDebt' },
  ),
  row(
    'bankFees',
    'expense',
    ['振込手数料', 'ATM手数料', '銀行手数料'],
    ['bank transfer fee', 'ATM fee', 'bank charges'],
    ['轉帳手續費', 'ATM 手續費', '銀行手續費'],
    to('5910', 'standard'),
  ),
  row(
    'codFees',
    'expense',
    ['代引き手数料', 'コンビニ決済手数料'],
    ['cash-on-delivery fee', 'convenience store payment fee'],
    ['貨到付款手續費', '超商代收手續費'],
    to('5910', 'standard'),
  ),
  row(
    'paymentFees',
    'expense',
    ['決済手数料', 'カード決済手数料', '加盟店手数料'],
    ['payment processing fee', 'card fee', 'merchant fee'],
    ['金流手續費', '刷卡手續費'],
    ask('taxed', ['yes', to('5910', 'standard')], ['no', to('5910', 'none')]),
  ),
  row(
    'sellingFees',
    'expense',
    ['販売手数料', '出店料', 'モール手数料'],
    ['sales commission', 'marketplace fee'],
    ['銷售手續費', '上架費', '平台抽成'],
    to('5910', 'standard'),
  ),
  row(
    'taxAccountant',
    'expense',
    ['税理士', '税理士報酬', '顧問料'],
    ['tax accountant', 'advisory fee'],
    ['稅理士費用', '記帳士費用', '顧問費'],
    ask(
      'withhold',
      ['yes', { goto: 'detailed', reason: 'withholding' }],
      ['no', to('5910', 'standard')],
    ),
  ),
  row(
    'professionalFees',
    'expense',
    ['弁護士', '司法書士', '行政書士', '社労士', '専門家への報酬'],
    ['lawyer', 'judicial scrivener', 'professional fee'],
    ['律師費', '代書費', '專家報酬'],
    ask(
      'withhold',
      ['yes', { goto: 'detailed', reason: 'withholding' }],
      ['no', to('5910', 'standard')],
    ),
  ),
  row(
    'brokerage',
    'expense',
    ['仲介手数料', '不動産屋の手数料'],
    ['brokerage fee', "estate agent's fee"],
    ['仲介費', '房仲服務費'],
    to('5910', 'standard'),
  ),
  row(
    'seminar',
    'expense',
    ['セミナー', 'セミナー代', '講座', '勉強会', '研修'],
    ['seminar', 'course', 'training'],
    ['研討會', '課程費', '研習'],
    ask('job', ['yes', to('5910', 'standard')], ['no', PRIVATE_USE]),
  ),
  row(
    'exam',
    'expense',
    ['資格試験', '受験料', '検定料'],
    ['qualification exam', 'exam fee'],
    ['證照考試', '考試報名費'],
    ask(
      'job',
      ['yes', ask('taxed', ['yes', to('5910', 'standard')], ['no', to('5910', 'none')])],
      ['no', PRIVATE_USE],
    ),
  ),
  row(
    'garbage',
    'expense',
    ['ゴミ処理', '粗大ごみ', 'ゴミ回収'],
    ['rubbish disposal', 'bulky waste'],
    ['垃圾處理費', '大型垃圾清運'],
    to('5910', 'standard'),
  ),
  row(
    'laundry',
    'expense',
    ['クリーニング', 'クリーニング代'],
    ['dry cleaning', 'laundry'],
    ['洗衣費', '送洗'],
    ask('own', ['yes', to('5910', 'standard')], ['no', PRIVATE_USE]),
  ),
  row(
    'cleaningService',
    'expense',
    ['掃除代', '清掃代', '清掃業者'],
    ['cleaning service', 'cleaner'],
    ['打掃費', '清潔公司'],
    ask(
      'split',
      ['businessOnly', to('5910', 'standard')],
      ['shared', to('5910', 'standard', { shared: true })],
    ),
  ),
  row(
    'cancellation',
    'expense',
    ['キャンセル料', '解約料'],
    ['cancellation fee', 'termination fee'],
    ['取消費', '解約金'],
    ask('taxed', ['yes', to('5910', 'standard')], ['no', to('5910', 'none')]),
  ),
  row(
    'cardAnnualFee',
    'expense',
    ['カード年会費'],
    ['card annual fee'],
    ['信用卡年費'],
    ask('ownCard', ['yes', to('5910', 'standard')], ['no', PRIVATE_USE]),
  ),
  row(
    'rental',
    'expense',
    ['レンタル', 'レンタル料', '機材レンタル'],
    ['rental', 'equipment rental'],
    ['租借費', '器材租借'],
    to('5910', 'standard'),
  ),
  row(
    'lease',
    'expense',
    ['リース', 'リース料', 'コピー機のリース'],
    ['lease', 'copier lease'],
    ['租賃費', '影印機租賃'],
    to('5910', 'standard'),
  ),
  row(
    'admission',
    'expense',
    ['入場券(展示会)'],
    ['exhibition admission ticket'],
    ['展覽門票'],
    to('5910', 'standard'),
  ),
  row(
    'goodsPurchase',
    'expense',
    ['仕入', '仕入れ', '商品の仕入れ'],
    ['purchases', 'stock purchase'],
    ['進貨', '採購商品'],
    ask('food', ['food', to('5020', 'food')], ['other', to('5020', 'standard')]),
  ),
  row(
    'materials',
    'expense',
    ['材料', '材料費', '原材料', '資材'],
    ['materials', 'raw materials'],
    ['材料', '材料費', '原料'],
    to('5020', 'standard'),
  ),
  row(
    'ingredients',
    'expense',
    ['食材', '食材費'],
    ['ingredients', 'food supplies'],
    ['食材', '食材費'],
    ask(
      'job',
      ['yes', ask('food', ['food', to('5020', 'food')], ['other', to('5020', 'standard')])],
      ['no', PRIVATE_USE],
    ),
  ),
  row(
    'inboundFreight',
    'expense',
    ['仕入れの送料', '着払い'],
    ['freight on purchases', 'cash on delivery'],
    ['進貨運費', '到付運費'],
    to('5020', 'standard'),
  ),
  row(
    'car',
    'expense',
    ['車', '自動車', '車の購入', 'トラック', 'バイク'],
    ['car', 'truck', 'motorcycle'],
    ['汽車', '貨車', '機車'],
    to('1514', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'airConditioner',
    'expense',
    ['エアコン'],
    ['air conditioner'],
    ['冷氣', '空調'],
    to('1510', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'interiorWork',
    'expense',
    ['内装工事', '店の工事', '電気工事'],
    ['interior work', 'shop fit-out', 'electrical work'],
    ['裝潢工程', '店面工程', '水電工程'],
    ask(
      'improve',
      ['restore', to('5190', 'standard')],
      ['upgrade', to('1512', 'standard', { asset: { below: '5190' } })],
    ),
  ),
  row(
    'machinery',
    'expense',
    ['機械', '製造機械'],
    ['machinery', 'manufacturing machine'],
    ['機器', '生產機械'],
    to('1513', 'standard', { asset: { below: '5200' } }),
  ),
  row(
    'land',
    'expense',
    ['土地', '土地の購入'],
    ['land', 'land purchase'],
    ['土地', '購置土地'],
    to('1515', 'none'),
  ),
  row(
    'building',
    'expense',
    ['建物', '店舗の購入'],
    ['building', 'shop purchase'],
    ['建築物', '購置店面'],
    to('1511', 'standard'),
  ),
  row(
    'systemDevelopment',
    'expense',
    ['システム開発', 'アプリ開発を依頼'],
    ['system development', 'app development order'],
    ['系統開發', '委託開發應用程式'],
    to('1516', 'standard', { asset: { below: '5240' } }),
  ),
  row(
    'trademark',
    'expense',
    ['商標登録', '特許'],
    ['trademark registration', 'patent'],
    ['商標註冊', '專利'],
    ask(
      'taxed',
      ['yes', to('1516', 'standard', { asset: { below: '5910' } })],
      ['no', to('1516', 'none', { asset: { below: '5910' } })],
    ),
  ),
  row(
    'preOpening',
    'expense',
    ['開業前の費用', '開業準備'],
    ['pre-opening costs', 'start-up preparation'],
    ['開業前費用', '開業準備'],
    ask(
      'opened',
      ['yes', { goto: 'openingSetup', reason: 'beforeOpening' }],
      ['no', { noEntry: 'searchAgain' }],
    ),
  ),
  row(
    'sales',
    'income',
    ['売上', '売り上げ', '販売', 'お客さんからの入金'],
    ['sales', 'payment from a customer'],
    ['銷售', '營業收入', '客戶付款'],
    ask(
      'salesFood',
      ['food', to('4110', 'food', { note: 'exportSales' })],
      ['other', to('4110', 'standard', { note: 'exportSales' })],
    ),
  ),
  row(
    'fees',
    'income',
    ['報酬', '原稿料', '講演料', 'デザイン料をもらった'],
    ['fee income', 'manuscript fee', 'lecture fee'],
    ['報酬', '稿費', '講師費'],
    to('4110', 'standard'),
  ),
  row(
    'lessonFees',
    'income',
    ['レッスン料', '授業料収入', '施術代', '工事代金'],
    ['lesson fees', 'treatment fees', 'construction work payment'],
    ['學費收入', '療程費', '工程款'],
    to('4110', 'standard'),
  ),
  row(
    'subsidy',
    'income',
    ['補助金', '助成金', '給付金'],
    ['subsidy', 'grant', 'benefit payment'],
    ['補助金', '獎助金', '給付金'],
    to('4910', 'none'),
  ),
  row(
    'consumptionTaxRefund',
    'income',
    ['消費税の還付'],
    ['consumption tax refund'],
    ['消費稅退稅'],
    ask(
      'taxMethod',
      ['inclusive', to('4910', 'none')],
      ['exclusive', { goto: 'detailed', reason: 'taxExclusive' }],
    ),
  ),
  row(
    'supplierRebate',
    'income',
    ['リベートをもらった'],
    ['supplier rebate', 'rebate received'],
    ['收到回扣', '進貨折讓'],
    ask(
      'food',
      ['food', { refundOf: '5020', rate: 'food' }],
      ['other', { refundOf: '5020', rate: 'standard' }],
    ),
  ),
  row(
    'scrapSales',
    'income',
    ['空き箱の売却', '作業くずの売却'],
    ['sale of empty boxes', 'scrap sales'],
    ['賣空紙箱', '廢料變賣'],
    to('4910', 'standard'),
  ),
  row(
    'vendingCommission',
    'income',
    ['自販機の手数料収入'],
    ['vending machine commission'],
    ['自動販賣機佣金'],
    to('4910', 'standard'),
  ),
  row(
    'points',
    'income',
    ['ポイント', 'キャッシュバック', 'ポイント還元'],
    ['points', 'cashback'],
    ['點數', '現金回饋'],
    ask('ownCard', ['yes', to('4910', 'none')], ['no', { noEntry: 'personalCard' }]),
  ),
  row(
    'insurancePayout',
    'income',
    ['保険金(店の事故)'],
    ['insurance payout'],
    ['保險理賠'],
    to('4910', 'none'),
  ),
  row(
    'cashOver',
    'income',
    ['現金が合わない(多い)'],
    ['cash over'],
    ['現金多出', '現金盤盈'],
    to('4910', 'none'),
  ),
  row(
    'advanceReceived',
    'income',
    ['前金', '手付金', '内金をもらった', '予約金'],
    ['advance payment received', 'deposit from a customer', 'booking fee'],
    ['預收款', '訂金', '預約金'],
    to('2150', 'none'),
  ),
  row(
    'bankInterest',
    'income',
    ['利息がついた', '預金利息'],
    ['interest received', 'deposit interest'],
    ['利息收入', '存款利息'],
    to('3120', 'none'),
  ),
  row(
    'employmentSalary',
    'income',
    ['勤め先の給料', '給与が振り込まれた'],
    ['salary from an employer'],
    ['公司薪水入帳', '本業以外的薪水'],
    to('3120', 'none'),
  ),
  row(
    'incomeTaxRefund',
    'income',
    ['所得税の還付', '税金の還付'],
    ['income tax refund', 'tax refund'],
    ['所得稅退稅', '退稅'],
    ask(
      'whichTax',
      ['incomeTax', to('3120', 'none')],
      [
        'consumptionTax',
        ask(
          'taxMethod',
          ['inclusive', to('4910', 'none')],
          ['exclusive', { goto: 'detailed', reason: 'taxExclusive' }],
        ),
      ],
    ),
  ),
  row(
    'ownMoneyIn',
    'income',
    ['自分のお金を入れた', '個人から入金'],
    ['my own money put in', 'deposit from personal funds'],
    ['存入自己的錢', '私人資金'],
    to('3120', 'none'),
  ),
  row(
    'loanReceived',
    'income',
    ['借りたお金', '融資', '借入'],
    ['loan received', 'borrowing'],
    ['借款', '貸款撥款'],
    to('2160', 'none'),
  ),
  row(
    'ownUse',
    'income',
    ['商品を自分で使った', '自家消費'],
    ['own use of goods', 'private consumption'],
    ['自己使用商品', '自家消費'],
    ask(
      'food',
      ['food', { ownUse: true, rate: 'food' }],
      ['other', { ownUse: true, rate: 'standard' }],
    ),
  ),
  row(
    'nationalHealthInsurance',
    'expense',
    ['国民健康保険', '国保', '健康保険料(自分)'],
    ['national health insurance'],
    ['國民健康保險', '健保費'],
    to('1610', 'none', { note: 'socialInsuranceDeduction' }),
  ),
  row(
    'nationalPension',
    'expense',
    ['国民年金', '年金', '国民年金基金'],
    ['national pension'],
    ['國民年金'],
    to('1610', 'none', { note: 'socialInsuranceDeduction' }),
  ),
  row(
    'careInsurance',
    'expense',
    ['介護保険料(自分)'],
    ['nursing care insurance premium'],
    ['長照保險費'],
    to('1610', 'none', { note: 'socialInsuranceDeduction' }),
  ),
  row(
    'ownerAccidentInsurance',
    'expense',
    ['労災保険の特別加入(自分)'],
    ['special workers accident insurance'],
    ['雇主勞災保險特別加入'],
    to('1610', 'none', { note: 'socialInsuranceDeduction' }),
  ),
  row(
    'mutualAid',
    'expense',
    ['小規模企業共済', '個人型確定拠出年金', 'イデコ'],
    ['small business mutual aid', 'iDeCo'],
    ['小規模企業共濟', '個人年金提撥', 'iDeCo'],
    to('1610', 'none', { note: 'mutualAidDeduction' }),
  ),
  row(
    'lifeInsurance',
    'expense',
    ['生命保険', '医療保険', '個人年金保険'],
    ['life insurance', 'medical insurance', 'private pension insurance'],
    ['人壽保險', '醫療保險', '年金保險'],
    to('1610', 'none', { note: 'lifeInsuranceDeduction' }),
  ),
  row(
    'incomeTax',
    'expense',
    ['所得税', '予定納税', '確定申告の税金'],
    ['income tax', 'prepayment of income tax'],
    ['所得稅', '預繳稅款'],
    to('1610', 'none'),
  ),
  row(
    'residentTax',
    'expense',
    ['住民税', '市民税', '県民税'],
    ['resident tax'],
    ['住民稅'],
    to('1610', 'none'),
  ),
  row(
    'inheritanceTax',
    'expense',
    ['相続税', '贈与税'],
    ['inheritance tax', 'gift tax'],
    ['遺產稅', '贈與稅'],
    to('1610', 'none'),
  ),
  row(
    'trafficFine',
    'expense',
    ['交通違反', '反則金', '駐車違反', '罰金'],
    ['traffic fine', 'parking ticket', 'penalty'],
    ['交通罰單', '違停罰款', '罰金'],
    to('1610', 'none'),
  ),
  row(
    'delinquencyTax',
    'expense',
    ['延滞税', '加算税', '延滞金'],
    ['delinquency tax', 'additional tax'],
    ['滯納金', '加徵稅款'],
    to('1610', 'none'),
  ),
  row(
    'donation',
    'expense',
    ['ふるさと納税', '寄付', '寄附金', '募金'],
    ['donation', 'hometown tax'],
    ['捐款', '故鄉納稅', '募款'],
    to('1610', 'none', { note: 'donationDeduction' }),
  ),
  row(
    'livingCosts',
    'expense',
    ['生活費', '食費', '自分のごはん', '自分の昼食'],
    ['living expenses', 'own meals', 'my own lunch'],
    ['生活費', '伙食費', '自己的午餐'],
    to('1610', 'none'),
  ),
  row(
    'privateShopping',
    'expense',
    ['私用の買い物', '個人的な支払い', 'プライベート'],
    ['private shopping', 'personal payment'],
    ['私人購物', '私人付款'],
    to('1610', 'none'),
  ),
  row(
    'ownerPay',
    'expense',
    ['自分の給料', '事業主の給料'],
    ["owner's own salary"],
    ['自己的薪水', '老闆的薪水'],
    to('1610', 'none'),
  ),
  row(
    'medicalCosts',
    'expense',
    ['自分の医療費', '病院代', '薬代'],
    ['my medical costs', 'hospital', 'medicine'],
    ['自己的醫療費', '看病', '藥費'],
    to('1610', 'none', { note: 'medicalDeduction' }),
  ),
  row(
    'familyRent',
    'expense',
    ['同居の親への家賃', '家族に払う家賃'],
    ['rent paid to family'],
    ['付給家人的房租'],
    to('1610', 'none'),
  ),
  realEstateRow(
    'rentIncome',
    'income',
    ['家賃収入', '地代収入'],
    ['rent income', 'land rent received'],
    ['房租收入', '地租收入'],
    ask(
      'rentUse',
      ['residential', to('4210', 'none')],
      ['business', to('4210', 'standard')],
      ['land', to('4210', 'none')],
    ),
  ),
  realEstateRow(
    'parkingIncome',
    'income',
    ['駐車場収入'],
    ['parking income'],
    ['停車場收入'],
    to('4210', 'standard', { note: 'bareLandParking' }),
  ),
  realEstateRow(
    'keyMoneyIncome',
    'income',
    ['礼金収入', '更新料収入', '権利金'],
    ['key money received', 'renewal fee received'],
    ['收取禮金', '收取續約費', '權利金收入'],
    ask('rentUse', ['residential', to('4220', 'none')], ['business', to('4220', 'standard')]),
  ),
  realEstateRow(
    'tenantPayments',
    'income',
    ['水道代をもらった(借主)', '名義書換料', '返さない敷金'],
    ['utilities from tenants', 'transfer fee from tenant', 'retained deposit'],
    ['房客付的水費', '過戶手續費收入', '不退還的押金'],
    ask('rentUse', ['residential', to('4920', 'none')], ['business', to('4920', 'standard')]),
  ),
  realEstateRow(
    'rentalPropertyTax',
    'expense',
    ['物件の固定資産税'],
    ['property tax on rental property'],
    ['出租物件的固定資產稅'],
    to('5310', 'none'),
  ),
  realEstateRow(
    'rentalFireInsurance',
    'expense',
    ['物件の火災保険'],
    ['fire insurance on rental property'],
    ['出租物件火災保險'],
    to('5320', 'none'),
  ),
  realEstateRow(
    'rentalRepair',
    'expense',
    ['物件の修理', '原状回復', '給湯器の交換'],
    ['rental property repair', 'restoration', 'water heater replacement'],
    ['出租物件修繕', '回復原狀', '更換熱水器'],
    ask(
      'improve',
      ['restore', to('5330', 'standard')],
      ['upgrade', to('1512', 'standard', { asset: { below: '5330' } })],
    ),
  ),
  realEstateRow(
    'rentalLoanInterest',
    'expense',
    ['物件のローン利息', 'アパートローン'],
    ['interest on rental property loan', 'apartment loan'],
    ['出租物件貸款利息', '公寓貸款'],
    { amounts: 'principalInterest', principal: '2160', interest: '5350' },
  ),
  realEstateRow(
    'rentalGroundRent',
    'expense',
    ['物件の地代'],
    ['ground rent for rental property'],
    ['出租物件地租'],
    to('5360', 'none'),
  ),
  realEstateRow(
    'propertyManagement',
    'expense',
    ['管理会社の手数料', '物件の管理費'],
    ['property management fee', 'management company fee'],
    ['代管費', '物件管理費'],
    to('5390', 'standard'),
  ),
];
