// 収益・費用の科目の平易な説明と例。画面は表示言語、AI への指示は ja を使う。
export type DescriptionLocale = 'ja' | 'en' | 'zh-TW';
export interface AccountDescription {
  description: string;
  examples: string;
}

export const ACCOUNT_DESCRIPTIONS: Readonly<
  Record<string, Readonly<Record<DescriptionLocale, AccountDescription>>>
> = {
  '4110': {
    ja: {
      description: '仕事や商品の販売で受け取るお金',
      examples: '商品の代金、制作の報酬、レッスン料、施術代',
    },
    en: {
      description: 'Money earned from your main work',
      examples: 'goods sold, project fees, lesson fees, treatments',
    },
    'zh-TW': { description: '本業賺到的錢', examples: '商品貨款、接案報酬、課程費、服務費' },
  },
  '4910': {
    ja: {
      description: '本業のついでに入ったお金',
      examples: '助成金、リベート、空き箱の売却代金、自販機の手数料',
    },
    en: {
      description: 'Side income connected with the business',
      examples: 'grants, rebates, scrap sales, vending-machine commission',
    },
    'zh-TW': {
      description: '跟事業有關的額外收入',
      examples: '補助金、回扣、廢紙箱變賣、自動販賣機佣金',
    },
  },
  '4120': {
    ja: { description: '前年の貸倒引当金を戻した額', examples: '決算のときだけ使う' },
    en: { description: "Last year's bad-debt allowance put back", examples: 'year-end only' },
    'zh-TW': { description: '把去年提列的呆帳準備轉回', examples: '只在年度結算時使用' },
  },
  '4210': {
    ja: {
      description: '貸している物件の家賃や地代',
      examples: 'アパートの家賃、駐車場代、土地の地代',
    },
    en: {
      description: 'Rent received from property you let',
      examples: 'apartment rent, parking fees, land rent',
    },
    'zh-TW': { description: '出租房地產收到的租金', examples: '公寓房租、停車位租金、土地租金' },
  },
  '4220': {
    ja: { description: '借主から受け取り、返さないお金', examples: '礼金、権利金、更新料' },
    en: {
      description: 'Non-refundable money from tenants',
      examples: 'key money, premium, renewal fee',
    },
    'zh-TW': { description: '向房客收取且不退還的錢', examples: '禮金、權利金、續約費' },
  },
  '4230': {
    ja: { description: '前年の貸倒引当金を戻した額（賃貸）', examples: '決算のときだけ使う' },
    en: { description: "Last year's allowance put back (rental)", examples: 'year-end only' },
    'zh-TW': { description: '把去年提列的呆帳準備轉回（出租）', examples: '只在年度結算時使用' },
  },
  '4920': {
    ja: {
      description: '賃貸で家賃のほかに入ったお金',
      examples: '借主が払う水道代、名義書換料、返さない敷金',
    },
    en: {
      description: 'Other money from letting property',
      examples: 'utilities paid by tenants, name-change fees, retained deposits',
    },
    'zh-TW': {
      description: '出租時房租以外的收入',
      examples: '房客付的水費、過戶手續費、不退的押金',
    },
  },
  '5010': {
    ja: { description: '年の初めにあった在庫の金額', examples: '1月1日の商品、材料' },
    en: {
      description: 'Stock on hand at the start of the year',
      examples: 'goods and materials on 1 January',
    },
    'zh-TW': { description: '年初的庫存金額', examples: '1 月 1 日的商品、材料' },
  },
  '5020': {
    ja: { description: '売るための商品や材料の代金', examples: '商品、食材、原材料、仕入れの送料' },
    en: {
      description: 'Goods and materials bought to sell',
      examples: 'goods, ingredients, raw materials, inbound shipping',
    },
    'zh-TW': { description: '為了販售而買的商品或材料', examples: '商品、食材、原料、進貨運費' },
  },
  '5030': {
    ja: { description: '年の終わりに残った在庫の金額', examples: '12月31日の商品、材料' },
    en: {
      description: 'Stock left at the end of the year',
      examples: 'goods and materials on 31 December',
    },
    'zh-TW': { description: '年底剩下的庫存金額', examples: '12 月 31 日的商品、材料' },
  },
  '5110': {
    ja: {
      description: '事業にかかる税金や公的な手数料',
      examples: '収入印紙、個人事業税、固定資産税、商工会の会費',
    },
    en: {
      description: 'Business taxes and public fees',
      examples: 'revenue stamps, business tax, property tax, chamber dues',
    },
    'zh-TW': {
      description: '事業的稅金與公家規費',
      examples: '印花、個人事業稅、固定資產稅、商工會會費',
    },
  },
  '5120': {
    ja: { description: '商品を送るための費用', examples: '宅配便、段ボール、梱包材、小包' },
    en: {
      description: 'Cost of packing and shipping goods',
      examples: 'courier, boxes, packing material, parcels',
    },
    'zh-TW': { description: '寄送商品的費用', examples: '宅配、紙箱、包材、包裹' },
  },
  '5130': {
    ja: {
      description: '仕事で使う電気、ガス、水道の料金',
      examples: '電気代、ガス代、水道代、灯油',
    },
    en: {
      description: 'Electricity, gas and water for work',
      examples: 'electricity, gas, water, heating oil',
    },
    'zh-TW': { description: '工作用的水電瓦斯費', examples: '電費、瓦斯費、水費、煤油' },
  },
  '5140': {
    ja: { description: '仕事の移動や宿泊の費用', examples: '電車、バス、タクシー、ホテル、高速代' },
    en: { description: 'Work travel and lodging', examples: 'train, bus, taxi, hotel, tolls' },
    'zh-TW': { description: '工作的交通與住宿費', examples: '電車、公車、計程車、飯店、過路費' },
  },
  '5150': {
    ja: {
      description: '電話、ネット、郵便の料金',
      examples: 'スマホ代、ネット代、切手、サーバー代',
    },
    en: {
      description: 'Phone, internet and postage',
      examples: 'mobile bill, internet, stamps, server hosting',
    },
    'zh-TW': { description: '電話、網路、郵寄的費用', examples: '手機月租、網路費、郵票、主機費' },
  },
  '5160': {
    ja: {
      description: '商品や店を広く知らせる費用',
      examples: 'チラシ、ネット広告、看板、ホームページ制作',
    },
    en: {
      description: 'Cost of advertising to the public',
      examples: 'flyers, online ads, signs, website production',
    },
    'zh-TW': {
      description: '對外宣傳商品或店家的費用',
      examples: '傳單、網路廣告、招牌、網站製作',
    },
  },
  '5170': {
    ja: { description: '取引先との食事や贈り物の費用', examples: '会食、お歳暮、手土産、香典' },
    en: {
      description: 'Meals and gifts for business contacts',
      examples: 'client meals, seasonal gifts, souvenirs, condolence money',
    },
    'zh-TW': { description: '與客戶用餐、送禮的費用', examples: '聚餐、年節禮品、伴手禮、奠儀' },
  },
  '5180': {
    ja: { description: '店や車など事業用の保険料', examples: '火災保険、自動車保険、賠償責任保険' },
    en: {
      description: 'Insurance for business property and risks',
      examples: 'fire, car, liability insurance',
    },
    'zh-TW': { description: '店面、車輛等事業用保險費', examples: '火險、車險、責任險' },
  },
  '5190': {
    ja: {
      description: '仕事で使う物の修理や点検の費用',
      examples: '店の修理、パソコン修理、タイヤ交換',
    },
    en: {
      description: 'Repair and upkeep of business items',
      examples: 'shop repairs, computer repair, tyre change',
    },
    'zh-TW': { description: '工作用物品的維修保養費', examples: '店面修繕、電腦維修、換輪胎' },
  },
  '5200': {
    ja: {
      description: '10万円未満の道具や日用品の代金',
      examples: '文房具、インク、椅子、ガソリン',
    },
    en: {
      description: 'Supplies and tools under 100,000 yen',
      examples: 'stationery, ink, chair, petrol',
    },
    'zh-TW': { description: '未滿 10 萬日圓的用具與耗材', examples: '文具、墨水、椅子、汽油' },
  },
  '5210': {
    ja: {
      description: '高い物の代金を年ごとに分けた費用',
      examples: '車、10万円以上のパソコン、店の内装',
    },
    en: {
      description: 'Cost of large items spread over years',
      examples: 'car, computer of 100,000 yen or more, shop fit-out',
    },
    'zh-TW': {
      description: '把高價物品的成本分多年攤提',
      examples: '汽車、10 萬日圓以上的電腦、店面裝潢',
    },
  },
  '5220': {
    ja: { description: '従業員のための費用', examples: '社会保険の事業主負担、健康診断、忘年会' },
    en: {
      description: 'Cost of benefits for employees',
      examples: "employer's social insurance, health checks, staff party",
    },
    'zh-TW': { description: '為員工支出的費用', examples: '雇主負擔的社會保險、健康檢查、尾牙' },
  },
  '5230': {
    ja: { description: '従業員に払う給料', examples: '月給、アルバイト代、賞与、退職金' },
    en: { description: 'Pay for employees', examples: 'salary, part-time wages, bonus, severance' },
    'zh-TW': { description: '付給員工的薪水', examples: '月薪、工讀薪資、獎金、退職金' },
  },
  '5240': {
    ja: {
      description: '外の人や会社に頼んだ仕事の代金',
      examples: 'デザインの発注、下請け、加工、人材派遣',
    },
    en: {
      description: 'Work ordered from outside people',
      examples: 'design work, subcontracting, processing, temp agency',
    },
    'zh-TW': { description: '外包給別人的工作費用', examples: '設計外包、下包、加工、派遣人力' },
  },
  '5250': {
    ja: {
      description: '事業の借入金の利息',
      examples: '銀行の利息、カードの分割手数料、手形の割引料',
    },
    en: {
      description: 'Interest on business loans',
      examples: 'bank interest, card instalment fees, bill discount',
    },
    'zh-TW': { description: '事業貸款的利息', examples: '銀行利息、信用卡分期手續費、票據貼現息' },
  },
  '5260': {
    ja: {
      description: '仕事で使う場所や駐車場の賃料',
      examples: '事務所の家賃、店の家賃、月極駐車場、倉庫',
    },
    en: {
      description: 'Rent for work space and parking',
      examples: 'office rent, shop rent, monthly parking, storage',
    },
    'zh-TW': { description: '工作場所與車位的租金', examples: '辦公室租金、店租、月租車位、倉庫' },
  },
  '5270': {
    ja: {
      description: '受け取れなくなった売上代金の損',
      examples: '取引先の倒産で回収できない代金',
    },
    en: {
      description: 'Sales money you can no longer collect',
      examples: 'a client went bankrupt',
    },
    'zh-TW': { description: '收不回來的貨款損失', examples: '客戶倒閉而收不到的款項' },
  },
  '5280': {
    ja: {
      description: '使わなくなった設備を捨てた損',
      examples: '壊れた機械の廃棄、店の内装の取り壊し',
    },
    en: {
      description: 'Loss from scrapping equipment',
      examples: 'broken machine discarded, fit-out torn down',
    },
    'zh-TW': { description: '報廢設備的損失', examples: '丟棄故障機器、拆除店面裝潢' },
  },
  '5910': {
    ja: {
      description: 'ほかの科目に当てはまらない少額の費用',
      examples: '振込手数料、ごみの処理代、クリーニング代',
    },
    en: {
      description: 'Small costs that fit nowhere else',
      examples: 'bank transfer fee, rubbish disposal, cleaning',
    },
    'zh-TW': {
      description: '無法歸入其他科目的小額費用',
      examples: '轉帳手續費、垃圾處理費、洗衣費',
    },
  },
  '5810': {
    ja: { description: '売掛金の貸倒れに備えて見込む額', examples: '決算のときだけ使う' },
    en: { description: 'Allowance for possible bad debts (by rate)', examples: 'year-end only' },
    'zh-TW': { description: '依比率預估的呆帳準備', examples: '只在年度結算時使用' },
  },
  '5811': {
    ja: { description: '特定の相手の貸倒れに備えて見込む額', examples: '決算のときだけ使う' },
    en: { description: 'Allowance for one debtor in trouble', examples: 'year-end only' },
    'zh-TW': { description: '針對特定對象預估的呆帳準備', examples: '只在年度結算時使用' },
  },
  '5820': {
    ja: { description: '届け出た家族従業員への給料', examples: '事業を手伝う配偶者や子の給料' },
    en: {
      description: 'Pay for registered family workers',
      examples: 'spouse or child working full-time in the business',
    },
    'zh-TW': { description: '付給已申報家族員工的薪水', examples: '專職幫忙的配偶或子女的薪水' },
  },
  '5310': {
    ja: {
      description: '貸している物件にかかる税金',
      examples: '物件の固定資産税、不動産取得税、収入印紙',
    },
    en: {
      description: 'Taxes on property you let',
      examples: 'property tax, acquisition tax, revenue stamps',
    },
    'zh-TW': { description: '出租物件的稅金', examples: '物件的固定資產稅、不動產取得稅、印花' },
  },
  '5320': {
    ja: { description: '貸している物件の保険料', examples: '火災保険、地震保険' },
    en: { description: 'Insurance on property you let', examples: 'fire and earthquake insurance' },
    'zh-TW': { description: '出租物件的保險費', examples: '火險、地震險' },
  },
  '5330': {
    ja: { description: '貸している物件の修理代', examples: '雨漏りの修理、壁紙の張り替え' },
    en: { description: 'Repairs to property you let', examples: 'roof leak, new wallpaper' },
    'zh-TW': { description: '出租物件的修繕費', examples: '漏水修理、更換壁紙' },
  },
  '5340': {
    ja: {
      description: '貸している建物の代金を年ごとに分けた費用',
      examples: 'アパートの建物、給湯設備',
    },
    en: {
      description: 'Cost of let buildings spread over years',
      examples: 'apartment building, water heater',
    },
    'zh-TW': { description: '把出租建物的成本分多年攤提', examples: '公寓建物、熱水設備' },
  },
  '5350': {
    ja: { description: '貸している物件のローンの利息', examples: 'アパートローンの利息' },
    en: {
      description: 'Interest on loans for let property',
      examples: 'interest on an apartment loan',
    },
    'zh-TW': { description: '出租物件的貸款利息', examples: '公寓貸款利息' },
  },
  '5360': {
    ja: { description: '貸している建物の土地などの賃料', examples: '借りている土地の地代' },
    en: { description: 'Rent you pay for the land under it', examples: 'ground rent' },
    'zh-TW': { description: '出租建物所用土地的租金', examples: '承租土地的地租' },
  },
  '5370': {
    ja: { description: '物件の管理を任せた従業員の給料', examples: '管理人の給料、集金担当の給料' },
    en: {
      description: 'Pay for staff who manage the property',
      examples: 'caretaker, rent collector',
    },
    'zh-TW': { description: '管理出租物件的員工薪水', examples: '管理員薪水、收租人員薪水' },
  },
  '5380': {
    ja: { description: '賃貸の仕事をする家族従業員の給料', examples: '届け出た配偶者や子の給料' },
    en: {
      description: 'Pay for registered family workers (rental)',
      examples: 'registered spouse or child',
    },
    'zh-TW': {
      description: '付給已申報家族員工的薪水（出租）',
      examples: '已申報的配偶或子女的薪水',
    },
  },
  '5390': {
    ja: {
      description: '賃貸でほかの科目に当てはまらない費用',
      examples: '管理会社の手数料、振込手数料',
    },
    en: {
      description: 'Other small rental costs',
      examples: "managing agent's fee, bank transfer fee",
    },
    'zh-TW': { description: '出租業務中無法歸類的費用', examples: '管理公司手續費、轉帳手續費' },
  },
  '5400': {
    ja: { description: '受け取れなくなった家賃の損', examples: '退去した借主の未払い家賃' },
    en: {
      description: 'Rent you can no longer collect',
      examples: 'unpaid rent of a tenant who left',
    },
    'zh-TW': { description: '收不回來的房租損失', examples: '搬走房客欠繳的房租' },
  },
  '5410': {
    ja: { description: '家賃の貸倒れに備えて見込む額', examples: '決算のときだけ使う' },
    en: { description: 'Allowance for unpaid rent', examples: 'year-end only' },
    'zh-TW': { description: '為可能收不到的房租提列的準備', examples: '只在年度結算時使用' },
  },
};
// 固定資産として記帳するときに選ぶ資産の科目の説明と例
export const ASSET_DESCRIPTIONS: Readonly<
  Record<string, Readonly<Record<DescriptionLocale, AccountDescription>>>
> = {
  '1510': {
    ja: { description: '仕事で長く使う機械や道具', examples: 'パソコン、机、カメラ' },
    en: { description: 'Machines and tools used for years', examples: 'computer, desk, camera' },
    'zh-TW': { description: '長期使用的機器與工具', examples: '電腦、桌子、相機' },
  },
  '1511': {
    ja: { description: '仕事に使う建物', examples: '店舗、事務所、倉庫' },
    en: { description: 'Buildings used for the business', examples: 'shop, office, warehouse' },
    'zh-TW': { description: '事業使用的建築物', examples: '店面、辦公室、倉庫' },
  },
  '1512': {
    ja: { description: '建物に取り付けた設備', examples: '内装、電気設備、給排水設備' },
    en: {
      description: 'Fittings built into a building',
      examples: 'interior work, wiring, plumbing',
    },
    'zh-TW': { description: '裝設在建築物上的設備', examples: '室內裝修、電氣設備、給排水設備' },
  },
  '1513': {
    ja: { description: '製造や作業に使う機械', examples: '工作機械、製造設備' },
    en: {
      description: 'Machinery used for production',
      examples: 'machine tools, production equipment',
    },
    'zh-TW': { description: '製造或作業用的機械', examples: '工具機、生產設備' },
  },
  '1514': {
    ja: { description: '仕事で使う乗り物', examples: '自動車、バイク、台車' },
    en: { description: 'Vehicles used for work', examples: 'car, motorcycle, cart' },
    'zh-TW': { description: '工作使用的交通工具', examples: '汽車、機車、推車' },
  },
  '1515': {
    ja: { description: '仕事に使う土地', examples: '店舗や事務所の敷地' },
    en: { description: 'Land used for the business', examples: 'site of a shop or office' },
    'zh-TW': { description: '事業使用的土地', examples: '店面或辦公室的用地' },
  },
  '1516': {
    ja: {
      description: '形のない、長く使う権利やソフト',
      examples: '購入したソフトウェア、商標権、特許権',
    },
    en: {
      description: 'Long-lived rights and software without physical form',
      examples: 'bought software, trademarks, patents',
    },
    'zh-TW': {
      description: '沒有實體、長期使用的權利或軟體',
      examples: '購入的軟體、商標權、專利權',
    },
  },
};
// 決算のときだけ使い、記帳の一覧や候補に出さない科目
export const CLOSING_ONLY_ACCOUNT_CODES: ReadonlySet<string> = new Set([
  '4120',
  '4230',
  '5010',
  '5030',
  '5210',
  '5280',
  '5340',
  '5410',
  '5810',
  '5811',
]);
