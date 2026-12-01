// 実 W3C XSD 検証テスト。
// 生成した参照側（帳票個別部分）サブツリーを、国税庁公式 xsd
// （docs/xtx-spec/shotoku/KOA0NN-0NN.xsd）へ非公式 include ラッパ経由で
// xmllint --schema により検証する。
//
// xmllint（libxml2）が無い環境では省略（CI は libxml2-utils を導入し強制）。
// 注：IT部 + 参照側を結合した IDREF 整合まで含む完全検証は ITdefinition.xsd の
// 名前空間/型解決が複雑なため Sub E（実エンベロープ・e-Tax 実機）で扱う。
// 本テストは Sub C/D の mapping 誤りが集中する参照側の構造・型・FormAttribute を
// 公式 xsd で担保する。
/// <reference types="node" />
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { D } from '../../lib/decimal';
import { buildXtx2026 } from './xtx';
import { buildFormFragment, type XtxLeafValues } from './xtx-document';
import {
  mapKoa020LeafValues,
  mapKoa020RepeatedValues,
  mapKoa020Values,
} from './xtx-mapping-koa020';
import { mapKoa210RepeatedValues, mapKoa210Values } from './xtx-mapping-koa210';
import { mapKoa110RepeatedValues, mapKoa110Values } from './xtx-mapping-koa110';
import { mapKoa220RepeatedValues, mapKoa220Values } from './xtx-mapping-koa220';
import { mapKoa130RepeatedValues, mapKoa130Values } from './xtx-mapping-koa130';
import koa020 from './xtx-schema-koa020.generated.json';
import koa210 from './xtx-schema-koa210.generated.json';
import koa110 from './xtx-schema-koa110.generated.json';
import koa220 from './xtx-schema-koa220.generated.json';
import koa130 from './xtx-schema-koa130.generated.json';
import type { XtxSchema } from './xtx-schema';
import type { BSReport, MonthlyReport, PLReport } from '../../domain/reports';
import type { FixedAsset } from '../../db/types';
import type { XtxContext } from './xtx';
import type { RealEstateIncomeCtx } from './real-estate-income';
import type { XtxFilingNotices } from './xtx-filing-notices';
// personalDeductions は Omit<IncomeDeductionInput,'totalIncome'> & TaxCreditInput &
// OtherIncomeInput & { realEstateIncome? } の交差型のため、realEstateIncome だけの
// 部分オブジェクトは型を満たさない。IncomeDeductionInput 側の必須項目を補ったヘルパー。
function withRealEstate(
  realEstateIncome: RealEstateIncomeCtx,
): NonNullable<XtxContext['personalDeductions']> {
  return {
    socialInsurancePaid: D(0),
    smallBusinessMutualAidPaid: D(0),
    lifeInsurance: {},
    earthquakeInsurancePaid: D(0),
    oldLongTermInsurancePaid: D(0),
    medicalExpensePaid: D(0),
    medicalInsuranceReimbursement: D(0),
    donationAmount: D(0),
    casualtyLossDeduction: D(0),
    isDisabled: false,
    isSpecialDisabled: false,
    isSingleParent: false,
    isWidow: false,
    isWorkingStudent: false,
    dependents: [],
    realEstateIncome,
  };
}

const NS = 'http://xml.e-tax.nta.go.jp/XSD/shotoku';
const HERE = dirname(fileURLToPath(import.meta.url));
const SPEC_DIR = resolve(HERE, '../../../docs/xtx-spec/shotoku');

function xmllintAvailable(): boolean {
  const r = spawnSync('xmllint', ['--version']);
  return r.error === undefined && r.status === 0;
}
// 第一ページの最初の直接値 leaf に値を入れる（様式出力ゲート通過用）。
function firstPageLeaf(s: XtxSchema): XtxLeafValues {
  let pages = 0;
  let inFirstPage = false;
  for (const e of s.refTree) {
    if (e.level === 1) {
      pages += 1;
      inFirstPage = pages === 1;
      if (pages > 1) {
        break;
      }
    }
    if (inFirstPage && e.kind === 'leaf' && !e.idref) {
      return { [e.tag]: '100' };
    }
  }
  return {};
}

function runXmllint(schemaPath: string, xml: string): SpawnSyncReturns<string> {
  const dir = mkdtempSync(join(tmpdir(), 'aoiko-xtx-'));
  try {
    const xmlPath = join(dir, 'doc.xml');
    writeFileSync(xmlPath, xml, 'utf8');
    return spawnSync('xmllint', ['--noout', '--schema', schemaPath, xmlPath], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function validate(
  schema: XtxSchema,
  wrapper: string,
): {
  ok: boolean;
  out: string;
} {
  const frag = buildFormFragment(
    schema,
    { NENBUN: '08', ZEIMUSHO: '渋谷' },
    { creatorName: '青井事務所', creationDate: '2026-05-13' },
    firstPageLeaf(schema),
  );
  const doc =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
  const r = runXmllint(join(SPEC_DIR, wrapper), doc);
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const hasXmllint = xmllintAvailable();
const maybe = hasXmllint ? test : test.skip;

describe('実 XSD 検証（公式 xsd / xmllint）', () => {
  if (!hasXmllint) {
    test('xmllint が無いため省略（CI は libxml2-utils 導入で強制）', () => {
      expect(hasXmllint).toBe(false);
    });
  }

  maybe('gen:kingaku は 15 桁まで公式 xsd に適合し、16 桁は拒否される', () => {
    const schema = koa020 as XtxSchema;
    const tag = schema.refTree.find(
      (e) => e.kind === 'leaf' && !e.idref && e.refType === 'gen:kingaku',
    )!.tag;
    const run = (v: string) => {
      const frag = buildFormFragment(
        schema,
        { NENBUN: '08', ZEIMUSHO: '渋谷' },
        { creatorName: '青井事務所', creationDate: '2026-05-13' },
        { [tag]: v },
      );
      const doc =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
      return runXmllint(join(SPEC_DIR, '_valwrap-KOA020.xsd'), doc);
    };
    expect(run('999999999999999').status).toBe(0);
    expect(run('1000000000000000').status).not.toBe(0);
  });

  maybe('KOA210 参照側が公式 xsd に適合する', () => {
    const { ok, out } = validate(koa210 as XtxSchema, '_valwrap-KOA210.xsd');
    expect(out).not.toContain('Schemas parser error');
    expect(ok, out).toBe(true);
  });

  maybe('KOA110 参照側が公式 xsd に適合する', () => {
    const { ok, out } = validate(koa110 as XtxSchema, '_valwrap-KOA110.xsd');
    expect(out).not.toContain('Schemas parser error');
    expect(ok, out).toBe(true);
  });

  maybe('KOA020 参照側が公式 xsd に適合する', () => {
    const { ok, out } = validate(koa020 as XtxSchema, '_valwrap-KOA020.xsd');
    expect(out).not.toContain('Schemas parser error');
    expect(ok, out).toBe(true);
  });

  maybe('KOA020 実 mapping 経路（年分・屋号・営業等収入）が公式 xsd に適合する', () => {
    const ctx = {
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: {
        year: 2026,
        months: [],
        totalSales: '0',
        totalExpense: '0',
      },
      pl: {
        year: 2026,
        revenue: [],
        expense: [],
        totalRevenue: '5000000',
        totalExpense: '0',
        netIncome: '5000000',
        entryCount: 0,
      },
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [],
        liabilities: [],
        equity: [],
        netIncome: '5000000',
        totalAssets: '0',
        totalLiabilitiesAndEquity: '0',
        balanced: true,
      },
      filer: { riyoshaId: '', name: '', zip: '', address: '', zeimushoCode: '', zeimushoName: '' },
      filingType: 'blue' as const,
      aoiroDeductionKind: 'electronic' as const,
      fixedAssets: [],
    };
    const values = mapKoa020Values(ctx);
    const frag = buildFormFragment(
      koa020 as XtxSchema,
      values,
      { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
      mapKoa020LeafValues(ctx),
    );
    const doc =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
    const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA020.xsd'), doc);
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(out).not.toContain('Schemas parser error');
    expect(r.status, out).toBe(0);
  });

  maybe('KOA020 実 mapping 経路（所得控除・税額控除入力あり）が公式 xsd に適合する', () => {
    const ctx = {
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
      pl: {
        year: 2026,
        revenue: [],
        expense: [],
        totalRevenue: '5000000',
        totalExpense: '0',
        netIncome: '5000000',
        entryCount: 0,
      },
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [],
        liabilities: [],
        equity: [],
        netIncome: '5000000',
        totalAssets: '0',
        totalLiabilitiesAndEquity: '0',
        balanced: true,
      },
      filer: { riyoshaId: '', name: '', zip: '', address: '', zeimushoCode: '', zeimushoName: '' },
      filingType: 'blue' as const,
      aoiroDeductionKind: 'electronic' as const,
      fixedAssets: [],
      personalDeductions: {
        socialInsurancePaid: D(400_000),
        smallBusinessMutualAidPaid: D(100_000),
        lifeInsurance: { newGeneral: D(50_000) },
        earthquakeInsurancePaid: D(30_000),
        oldLongTermInsurancePaid: D(0),
        medicalExpensePaid: D(200_000),
        medicalInsuranceReimbursement: D(0),
        donationAmount: D(20_000),
        casualtyLossDeduction: D(0),
        isDisabled: false,
        isSpecialDisabled: false,
        isSingleParent: false,
        isWidow: false,
        isWorkingStudent: false,
        spouse: { totalIncome: D(0), age: 40 },
        dependents: [{ id: 'd1', age: 17, totalIncome: D(0) }],
        dividendDeductionAmount: D(0),
        foreignTaxCreditAmount: D(1000),
        disasterExemptionAmount: D(500),
        salaryIncome: { paidAmount: D(1_000_000), withholdingTax: D(30_000) },
        miscIncome: {
          publicPensionAmount: D(300_000),
          otherIncome: D(200_000),
          otherExpenses: D(50_000),
        },
        otherWithholdingTax: D(5_000),
      },
    };
    const values = mapKoa020Values(ctx);
    const leafValues = mapKoa020LeafValues(ctx);
    expect(leafValues.ABB00080).toBe('1000000');
    expect(leafValues.ABB00710).toBe('35000');
    const frag = buildFormFragment(
      koa020 as XtxSchema,
      values,
      { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
      leafValues,
    );
    const doc =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
    const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA020.xsd'), doc);
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(out).not.toContain('Schemas parser error');
    expect(r.status, out).toBe(0);
  });

  maybe(
    'KOA020 実 mapping 経路（利子・配当・譲渡・一時所得、第二表 ABX・ABD）が公式 xsd に適合する',
    () => {
      const ctx = {
        year: 2026,
        businessName: 'aoikoウェブ事務所',
        invoiceNumber: '',
        monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
        pl: {
          year: 2026,
          revenue: [],
          expense: [],
          totalRevenue: '0',
          totalExpense: '0',
          netIncome: '0',
          entryCount: 0,
        },
        bs: {
          year: 2026,
          asOf: '2026-12-31',
          assets: [],
          liabilities: [],
          equity: [],
          netIncome: '0',
          totalAssets: '0',
          totalLiabilitiesAndEquity: '0',
          balanced: true,
        },
        filer: {
          riyoshaId: '',
          name: '',
          zip: '',
          address: '',
          zeimushoCode: '',
          zeimushoName: '',
        },
        filingType: 'blue' as const,
        aoiroDeductionKind: 'electronic' as const,
        fixedAssets: [],
        personalDeductions: {
          socialInsurancePaid: D(0),
          smallBusinessMutualAidPaid: D(0),
          lifeInsurance: {},
          earthquakeInsurancePaid: D(0),
          oldLongTermInsurancePaid: D(0),
          medicalExpensePaid: D(0),
          medicalInsuranceReimbursement: D(0),
          donationAmount: D(0),
          casualtyLossDeduction: D(0),
          isDisabled: false,
          isSpecialDisabled: false,
          isSingleParent: false,
          isWidow: false,
          isWorkingStudent: false,
          dependents: [],
          interestIncome: { amount: D(10_000), withholdingTax: D(1_531) },
          dividendIncome: {
            revenue: D(300_000),
            debtInterest: D(100_000),
            withholdingTax: D(61_260),
          },
          generalTransferIncome: [
            {
              term: 'short' as const,
              revenue: D(1_200_000),
              acquisitionCost: D(500_000),
              expenses: D(100_000),
              nonEssential: false,
            },
            {
              term: 'long' as const,
              revenue: D(800_000),
              acquisitionCost: D(0),
              expenses: D(0),
              nonEssential: false,
            },
          ],
          occasionalIncome: {
            revenue: D(1_500_000),
            expenses: D(0),
            withholdingTax: D(30_630),
            category: '生命保険の満期返戻金',
            payerName: '青空生命保険',
            payerAddress: '東京都千代田区1-1',
          },
        },
      };
      const leafValues = mapKoa020LeafValues(ctx);
      const repeats = mapKoa020RepeatedValues(ctx);
      expect(leafValues.ABB00230).toBe('1000000');
      expect(repeats.ABX00000).toHaveLength(2);
      expect(repeats.ABD00010).toHaveLength(1);
      const frag = buildFormFragment(
        koa020 as XtxSchema,
        mapKoa020Values(ctx),
        { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
        leafValues,
        repeats,
      );
      const doc =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
      const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA020.xsd'), doc);
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      expect(out).not.toContain('Schemas parser error');
      expect(r.status, out).toBe(0);
    },
  );

  maybe('KOA020 実 mapping 経路（年金を収入から計算、ABB00100 含む）が公式 xsd に適合する', () => {
    const pl: PLReport = {
      year: 2026,
      revenue: [],
      expense: [],
      totalRevenue: '0',
      totalExpense: '0',
      netIncome: '0',
      entryCount: 0,
    };
    const ctx = {
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
      pl,
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [],
        liabilities: [],
        equity: [],
        netIncome: '0',
        totalAssets: '0',
        totalLiabilitiesAndEquity: '0',
        balanced: true,
      },
      filer: { riyoshaId: '', name: '', zip: '', address: '', zeimushoCode: '', zeimushoName: '' },
      filingType: 'blue' as const,
      aoiroDeductionKind: 'electronic' as const,
      fixedAssets: [],
      personalDeductions: {
        socialInsurancePaid: D(400_000),
        smallBusinessMutualAidPaid: D(0),
        lifeInsurance: {},
        earthquakeInsurancePaid: D(0),
        oldLongTermInsurancePaid: D(0),
        medicalExpensePaid: D(0),
        medicalInsuranceReimbursement: D(0),
        donationAmount: D(0),
        casualtyLossDeduction: D(0),
        isDisabled: false,
        isSpecialDisabled: false,
        isSingleParent: false,
        isWidow: false,
        isWorkingStudent: false,
        dependents: [],
        salaryIncome: { paidAmount: D(1_000_000), withholdingTax: D(0) },
        miscIncome: { publicPensionRevenue: D(3_000_000), publicPensionAge65OrOver: true },
      },
    };
    const leafValues = mapKoa020LeafValues(ctx);
    expect(leafValues.ABB00100).toBe('3000000');
    expect(leafValues.ABB01060).toBe('1900000');
    const frag = buildFormFragment(
      koa020 as XtxSchema,
      mapKoa020Values(ctx),
      { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
      leafValues,
    );
    const doc =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
    const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA020.xsd'), doc);
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(out).not.toContain('Schemas parser error');
    expect(r.status, out).toBe(0);
  });

  maybe(
    'KOA210 実 mapping 経路（PL/BS/月別、貸倒引当金・追加科目含む）が公式 xsd に適合する',
    () => {
      const pl: PLReport = {
        year: 2026,
        revenue: [
          {
            accountCode: '4110',
            accountName: '売上高',
            category: 'revenue',
            amount: '5000000',
            displayOrder: 110,
          },
          // #380: 収益科目だが引当金ブロック（AMF00420）へ回るため売上から差し引かれる
          {
            accountCode: '4120',
            accountName: '貸倒引当金繰戻額',
            category: 'revenue',
            amount: '20000',
            displayOrder: 120,
          },
        ],
        expense: [
          {
            accountCode: '5130',
            accountName: '水道光熱費',
            category: 'expense',
            amount: '120000',
            displayOrder: 130,
          },
          {
            accountCode: '5150',
            accountName: '通信費',
            category: 'expense',
            amount: '88000',
            displayOrder: 150,
          },
          {
            accountCode: '5210',
            accountName: '減価償却費',
            category: 'expense',
            amount: '240000',
            displayOrder: 210,
          },
          // #380: 引当金ブロック（AMF00470・第2頁 AMF01010/01050/01060）へ回る
          {
            accountCode: '5810',
            accountName: '貸倒引当金繰入額（一括評価）',
            category: 'expense',
            amount: '50000',
            displayOrder: 280,
          },
          {
            accountCode: '5811',
            accountName: '貸倒引当金繰入額（個別評価）',
            category: 'expense',
            amount: '30000',
            displayOrder: 281,
          },
          // #380: 固定欄の無い経費 → 追加科目欄（AMF00355）
          {
            accountCode: '5280',
            accountName: '固定資産除却損',
            category: 'expense',
            amount: '12000',
            displayOrder: 282,
          },
        ],
        totalRevenue: '5020000',
        totalExpense: '540000',
        netIncome: '4480000',
        entryCount: 12,
      };
      const bs: BSReport = {
        year: 2026,
        asOf: '2026-12-31',
        assets: [
          {
            accountCode: '1110',
            accountName: '現金',
            category: 'asset',
            balance: '300000',
          },
          {
            accountCode: '1130',
            accountName: '普通預金',
            category: 'asset',
            balance: '4252000',
          },
        ],
        liabilities: [],
        equity: [
          {
            accountCode: '3110',
            accountName: '元入金',
            category: 'equity',
            balance: '4552000',
          },
        ],
        netIncome: '4480000',
        totalAssets: '4552000',
        totalLiabilitiesAndEquity: '4552000',
        balanced: true,
      };
      const monthly: MonthlyReport = {
        year: 2026,
        months: Array.from({ length: 12 }, (_, i) => ({
          month: i + 1,
          sales: String((i + 1) * 100000),
          expense: String((i + 1) * 10000),
          purchases: String((i + 1) * 3000),
        })),
        totalSales: '7800000',
        totalExpense: '780000',
      };
      const koa210Ctx = {
        year: 2026,
        businessName: 'aoikoウェブ事務所',
        invoiceNumber: '',
        monthly,
        pl,
        bs,
        filer: {
          riyoshaId: '',
          name: '',
          zip: '',
          address: '',
          zeimushoCode: '',
          zeimushoName: '',
        },
        filingType: 'blue' as const,
        aoiroDeductionKind: 'electronic' as const,
        fixedAssets: [],
      };
      const leafValues = mapKoa210Values(koa210Ctx);
      expect(Object.keys(leafValues).length).toBeGreaterThan(10);
      // #380: 貸倒引当金の引当金ブロック・追加科目欄も leaf として実際に出力されている
      expect(leafValues.AMF00100).toBe('5000000'); // 繰戻額分を差し引いた売上（収入）金額
      expect(leafValues.AMF00420).toBe('20000'); // 繰戻額等・貸倒引当金
      expect(leafValues.AMF00470).toBe('80000'); // 繰入額等・貸倒引当金
      expect(leafValues.AMF01010).toBe('30000'); // 個別評価による本年分繰入額
      expect(leafValues.AMF01050).toBe('50000'); // 一括評価による本年分繰入額
      expect(leafValues.AMF01060).toBe('80000'); // 本年分の貸倒引当金繰入額
      const repeatedValues = mapKoa210RepeatedValues(koa210Ctx);
      expect(repeatedValues.AMF00355).toEqual([{ AMF00060: '固定資産除却損', AMF00360: '12000' }]);
      const frag = buildFormFragment(
        koa210 as XtxSchema,
        {},
        { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
        leafValues,
        repeatedValues,
      );
      const doc =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
      const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA210.xsd'), doc);
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      expect(out).not.toContain('Schemas parser error');
      expect(r.status, out).toBe(0);
    },
  );

  maybe('KOA110 実 mapping 経路（PL、白色申告）が公式 xsd に適合する', () => {
    const pl: PLReport = {
      year: 2026,
      revenue: [
        {
          accountCode: '4110',
          accountName: '売上高',
          category: 'revenue',
          amount: '5000000',
          displayOrder: 110,
        },
      ],
      expense: [
        {
          accountCode: '5130',
          accountName: '水道光熱費',
          category: 'expense',
          amount: '120000',
          displayOrder: 130,
        },
        {
          accountCode: '5150',
          accountName: '通信費',
          category: 'expense',
          amount: '88000',
          displayOrder: 150,
        },
        {
          accountCode: '5210',
          accountName: '減価償却費',
          category: 'expense',
          amount: '240000',
          displayOrder: 210,
        },
      ],
      totalRevenue: '5000000',
      totalExpense: '448000',
      netIncome: '4552000',
      entryCount: 9,
    };
    const leafValues = mapKoa110Values({
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
      pl,
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [],
        liabilities: [],
        equity: [],
        netIncome: '4552000',
        totalAssets: '0',
        totalLiabilitiesAndEquity: '0',
        balanced: true,
      },
      filer: { riyoshaId: '', name: '', zip: '', address: '', zeimushoCode: '', zeimushoName: '' },
      filingType: 'white',
      aoiroDeductionKind: 'none',
      fixedAssets: [],
    });
    expect(Object.keys(leafValues).length).toBeGreaterThan(3);
    const frag = buildFormFragment(
      koa110 as XtxSchema,
      {},
      { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
      leafValues,
    );
    const doc =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
    const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA110.xsd'), doc);
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(out).not.toContain('Schemas parser error');
    expect(r.status, out).toBe(0);
  });

  maybe('KOA110 第2頁の減価償却資産の明細（繰り返しブロック）が公式 xsd に適合する', () => {
    const fixedAssets: FixedAsset[] = [
      {
        id: 'a1',
        name: 'ノートPC',
        acquisitionDate: '2024-06-01',
        acquisitionCost: '300000',
        usefulLifeYears: 4,
        depreciationMethod: 'straight-line',
        accountCode: '1510',
        disposedDate: '2026-06-30',
        disposalType: 'scrap',
      },
      {
        id: 'a2',
        name: 'プリンター',
        acquisitionDate: '2026-01-01',
        acquisitionCost: '150000',
        usefulLifeYears: 4,
        depreciationMethod: 'lump-sum',
        accountCode: '1510',
      },
    ];
    const repeats = mapKoa110RepeatedValues({
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
      pl: {
        year: 2026,
        revenue: [],
        expense: [],
        totalRevenue: '0',
        totalExpense: '0',
        netIncome: '0',
        entryCount: 0,
      },
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [],
        liabilities: [],
        equity: [],
        netIncome: '0',
        totalAssets: '0',
        totalLiabilitiesAndEquity: '0',
        balanced: true,
      },
      filer: { riyoshaId: '', name: '', zip: '', address: '', zeimushoCode: '', zeimushoName: '' },
      filingType: 'white',
      aoiroDeductionKind: 'none',
      fixedAssets,
    });
    expect(repeats.AIM00010).toHaveLength(2);
    const frag = buildFormFragment(
      koa110 as XtxSchema,
      {},
      { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
      {},
      repeats,
    );
    expect(frag.match(/<AIM00010>/g)).toHaveLength(2);
    // AIM00090（耐用年数）は simpleContent+AutoCalc 型。schema 生成側でこれを
    // 「子の無い branch」と誤判定すると renderNode() が値を握り潰して出力から
    // 消える（実際に発生した回帰）。実際に描画されることを直接確認する。
    expect(frag.match(/<AIM00090>4<\/AIM00090>/g)).toHaveLength(2);
    expect(frag).toContain('<AIM00210>除却</AIM00210>');
    const doc =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
    const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA110.xsd'), doc);
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(out).not.toContain('Schemas parser error');
    expect(r.status, out).toBe(0);
  });

  maybe('KOA210 第3頁の減価償却費の計算（繰り返しブロック）が公式 xsd に適合する', () => {
    const fixedAssets: FixedAsset[] = [
      {
        id: 'a1',
        name: 'ノートPC',
        acquisitionDate: '2024-06-01',
        acquisitionCost: '300000',
        usefulLifeYears: 4,
        depreciationMethod: 'straight-line',
        accountCode: '1510',
        disposedDate: '2026-06-30',
        disposalType: 'scrap',
      },
      {
        id: 'a2',
        name: 'プリンター',
        acquisitionDate: '2026-01-01',
        acquisitionCost: '150000',
        usefulLifeYears: 4,
        depreciationMethod: 'lump-sum',
        accountCode: '1510',
      },
    ];
    const repeats = mapKoa210RepeatedValues({
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
      pl: {
        year: 2026,
        revenue: [],
        expense: [],
        totalRevenue: '0',
        totalExpense: '0',
        netIncome: '0',
        entryCount: 0,
      },
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [],
        liabilities: [],
        equity: [],
        netIncome: '0',
        totalAssets: '0',
        totalLiabilitiesAndEquity: '0',
        balanced: true,
      },
      filer: { riyoshaId: '', name: '', zip: '', address: '', zeimushoCode: '', zeimushoName: '' },
      filingType: 'blue',
      aoiroDeductionKind: 'electronic',
      fixedAssets,
    });
    expect(repeats.AMF01600).toHaveLength(2);
    const frag = buildFormFragment(
      koa210 as XtxSchema,
      {},
      { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
      {},
      repeats,
    );
    expect(frag.match(/<AMF01600>/g)).toHaveLength(2);
    // AMF01670（耐用年数）は simpleContent+AutoCalc 型。schema 生成側でこれを
    // 「子の無い branch」と誤判定すると renderNode() が値を握り潰す（KOA110 と同種の回帰）。
    expect(frag.match(/<AMF01670>4<\/AMF01670>/g)).toHaveLength(2);
    expect(frag).toContain('<AMF01760>100</AMF01760>');
    expect(frag).toContain('<AMF01790>除却</AMF01790>');
    const doc =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
    const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA210.xsd'), doc);
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(out).not.toContain('Schemas parser error');
    expect(r.status, out).toBe(0);
  });

  maybe('措法28の2第3項明細（まとめ行）が公式 xsd に適合する', () => {
    const fixedAssets: FixedAsset[] = [
      {
        id: 'a',
        name: 'A',
        acquisitionDate: '2026-06-01',
        acquisitionCost: '150000',
        usefulLifeYears: 4,
        depreciationMethod: 'small-asset-special',
        accountCode: '1510',
      },
      {
        id: 'b',
        name: 'B',
        acquisitionDate: '2026-07-01',
        acquisitionCost: '200000',
        usefulLifeYears: 4,
        depreciationMethod: 'small-asset-special',
        accountCode: '1510',
      },
    ];
    const koa210Ctx: XtxContext = {
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
      pl: {
        year: 2026,
        revenue: [],
        expense: [],
        totalRevenue: '0',
        totalExpense: '0',
        netIncome: '0',
        entryCount: 0,
      },
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [],
        liabilities: [],
        equity: [],
        netIncome: '0',
        totalAssets: '0',
        totalLiabilitiesAndEquity: '0',
        balanced: true,
      },
      filer: { riyoshaId: '', name: '', zip: '', address: '', zeimushoCode: '', zeimushoName: '' },
      filingType: 'blue',
      aoiroDeductionKind: 'electronic',
      fixedAssets,
    };
    const repeats = mapKoa210RepeatedValues(koa210Ctx);
    expect(repeats.AMF01600).toHaveLength(1);
    const summary = repeats.AMF01600![0]!;
    expect(summary.AMF01610).toBe('A 他');
    expect(summary.AMF01790).toBe('措法28の2（明細は別途保管）');
    const frag = buildFormFragment(
      koa210 as XtxSchema,
      {},
      { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
      {},
      repeats,
    );
    expect(frag).toContain('措法28の2（明細は別途保管）');
    const doc =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
    const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA210.xsd'), doc);
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(out).not.toContain('Schemas parser error');
    expect(r.status, out).toBe(0);
  });

  maybe('組立済バンドル（buildXtx2026）の各様式が公式 xsd に適合する', () => {
    const ctx = {
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: {
        year: 2026,
        months: Array.from({ length: 12 }, (_, i) => ({
          month: i + 1,
          sales: String((i + 1) * 100000),
          expense: String((i + 1) * 10000),
          purchases: String((i + 1) * 3000),
        })),
        totalSales: '7800000',
        totalExpense: '780000',
      },
      pl: {
        year: 2026,
        revenue: [
          {
            accountCode: '4110',
            accountName: '売上高',
            category: 'revenue' as const,
            amount: '7800000',
            displayOrder: 110,
          },
        ],
        expense: [
          {
            accountCode: '5130',
            accountName: '水道光熱費',
            category: 'expense' as const,
            amount: '120000',
            displayOrder: 130,
          },
        ],
        totalRevenue: '7800000',
        totalExpense: '120000',
        netIncome: '7680000',
        entryCount: 4,
      },
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [
          {
            accountCode: '1110',
            accountName: '現金',
            category: 'asset' as const,
            balance: '7680000',
          },
        ],
        liabilities: [],
        equity: [
          {
            accountCode: '3110',
            accountName: '元入金',
            category: 'equity' as const,
            balance: '7680000',
          },
        ],
        netIncome: '7680000',
        totalAssets: '7680000',
        totalLiabilitiesAndEquity: '7680000',
        balanced: true,
      },
      filer: {
        riyoshaId: '1234567890123456',
        name: '青井 太郎',
        zip: '1800001',
        address: '東京都武蔵野市〇〇1-2-3',
        zeimushoCode: '01101',
        zeimushoName: '麹町',
      },
      filingType: 'blue' as const,
      aoiroDeductionKind: 'electronic' as const,
      fixedAssets: [],
    };
    const xtx = buildXtx2026(ctx);
    // バンドルから各様式サブツリーを抜き出し、各々を公式 xsd で検証
    const forms: Array<[string, string]> = [
      ['KOA020', '_valwrap-KOA020.xsd'],
      ['KOA210', '_valwrap-KOA210.xsd'],
    ];
    for (const [tag, wrapper] of forms) {
      const m = new RegExp(`<${tag} [\\s\\S]*?</${tag}>`).exec(xtx);
      expect(m, `${tag} subtree not found`).not.toBeNull();
      const doc =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<ValidationRoot xmlns="${NS}">\n${m![0]}\n</ValidationRoot>\n`;
      const r = runXmllint(join(SPEC_DIR, wrapper), doc);
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      expect(out).not.toContain('Schemas parser error');
      expect(r.status, `${tag}: ${out}`).toBe(0);
    }
  });

  maybe('組立済バンドル（buildXtx2026、白色申告）の各様式が公式 xsd に適合する', () => {
    const ctx = {
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: {
        year: 2026,
        months: Array.from({ length: 12 }, (_, i) => ({
          month: i + 1,
          sales: String((i + 1) * 100000),
          expense: String((i + 1) * 10000),
          purchases: String((i + 1) * 3000),
        })),
        totalSales: '7800000',
        totalExpense: '780000',
      },
      pl: {
        year: 2026,
        revenue: [
          {
            accountCode: '4110',
            accountName: '売上高',
            category: 'revenue' as const,
            amount: '7800000',
            displayOrder: 110,
          },
        ],
        // 貸倒引当金繰入額（個別評価）は KOA110 に固定欄が無いため追加科目欄
        // （AIG00325/AIG00010/AIG00330）へ転記される（issue#379）。実 mapping 経路
        // でも xmllint を通ることを確認する。
        expense: [
          {
            accountCode: '5130',
            accountName: '水道光熱費',
            category: 'expense' as const,
            amount: '120000',
            displayOrder: 130,
          },
          {
            accountCode: '5265',
            accountName: '貸倒引当金繰入額（個別評価）',
            category: 'expense' as const,
            amount: '400000',
            displayOrder: 265,
          },
        ],
        totalRevenue: '7800000',
        totalExpense: '520000',
        netIncome: '7280000',
        entryCount: 4,
      },
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [
          {
            accountCode: '1110',
            accountName: '現金',
            category: 'asset' as const,
            balance: '7680000',
          },
        ],
        liabilities: [],
        equity: [
          {
            accountCode: '3110',
            accountName: '元入金',
            category: 'equity' as const,
            balance: '7680000',
          },
        ],
        netIncome: '7680000',
        totalAssets: '7680000',
        totalLiabilitiesAndEquity: '7680000',
        balanced: true,
      },
      filer: {
        riyoshaId: '1234567890123456',
        name: '青井 太郎',
        zip: '1800001',
        address: '東京都武蔵野市〇〇1-2-3',
        zeimushoCode: '01101',
        zeimushoName: '麹町',
      },
      filingType: 'white' as const,
      aoiroDeductionKind: 'none' as const,
      fixedAssets: [],
    };
    const xtx = buildXtx2026(ctx);
    // 追加科目欄（AIG00325/AIG00010/AIG00330）が実際に埋まっていることを確認する
    // （issue#379。xmllint 検証だけでは空欄でも通ってしまうため、値そのものを見る）
    expect(xtx).toContain('<AIG00325>');
    expect(xtx).toContain('<AIG00010>貸倒引当金繰入額</AIG00010>');
    expect(xtx).toContain('<AIG00330>400000</AIG00330>');
    const forms: Array<[string, string]> = [
      ['KOA020', '_valwrap-KOA020.xsd'],
      ['KOA110', '_valwrap-KOA110.xsd'],
    ];
    for (const [tag, wrapper] of forms) {
      const m = new RegExp(`<${tag} [\\s\\S]*?</${tag}>`).exec(xtx);
      expect(m, `${tag} subtree not found`).not.toBeNull();
      const doc =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<ValidationRoot xmlns="${NS}">\n${m![0]}\n</ValidationRoot>\n`;
      const r = runXmllint(join(SPEC_DIR, wrapper), doc);
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      expect(out).not.toContain('Schemas parser error');
      expect(r.status, `${tag}: ${out}`).toBe(0);
    }
    // KOA210 は白色申告バンドルに含まれない
    expect(xtx).not.toContain('<KOA210 ');
  });

  maybe('KOA220 参照側が公式 xsd に適合する', () => {
    const { ok, out } = validate(koa220 as XtxSchema, '_valwrap-KOA220.xsd');
    expect(out).not.toContain('Schemas parser error');
    expect(ok, out).toBe(true);
  });

  maybe('KOA130 参照側が公式 xsd に適合する', () => {
    const { ok, out } = validate(koa130 as XtxSchema, '_valwrap-KOA130.xsd');
    expect(out).not.toContain('Schemas parser error');
    expect(ok, out).toBe(true);
  });

  maybe(
    'KOA220 実 mapping 経路（損益・物件明細・減価償却・地代家賃/借入金利子/税理士報酬の内訳）が公式 xsd に適合する',
    () => {
      const realEstatePl: PLReport = {
        year: 2026,
        revenue: [
          {
            accountCode: '4210',
            accountName: '賃貸料（不動産）',
            category: 'revenue',
            amount: '1200000',
            displayOrder: 210,
          },
        ],
        expense: [
          {
            accountCode: '5320',
            accountName: '損害保険料（不動産）',
            category: 'expense',
            amount: '50000',
            displayOrder: 1320,
          },
          {
            accountCode: '5400',
            accountName: '貸倒金（不動産）',
            category: 'expense',
            amount: '30000',
            displayOrder: 1385,
          },
          {
            accountCode: '5410',
            accountName: '貸倒引当金繰入額（不動産）',
            category: 'expense',
            amount: '20000',
            displayOrder: 1395,
          },
        ],
        totalRevenue: '1200000',
        totalExpense: '100000',
        netIncome: '1100000',
        entryCount: 6,
      };
      const fixedAssets: FixedAsset[] = [
        {
          id: 'a1',
          name: '賃貸マンション',
          acquisitionDate: '2020-01-01',
          acquisitionCost: '10000000',
          usefulLifeYears: 22,
          depreciationMethod: 'straight-line',
          accountCode: '1511',
          incomeType: 'realEstate',
          realEstateDetail: {
            propertyType: '貸家',
            isResidential: true,
            address: '東京都武蔵野市〇〇1-2-3',
            annualRent: '1200000',
          },
        },
      ];
      const ctx = {
        year: 2026,
        businessName: 'aoikoウェブ事務所',
        invoiceNumber: '',
        monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
        pl: {
          year: 2026,
          revenue: [],
          expense: [],
          totalRevenue: '0',
          totalExpense: '0',
          netIncome: '3000000',
          entryCount: 0,
        },
        bs: {
          year: 2026,
          asOf: '2026-12-31',
          assets: [],
          liabilities: [],
          equity: [],
          netIncome: '0',
          totalAssets: '0',
          totalLiabilitiesAndEquity: '0',
          balanced: true,
        },
        filer: {
          riyoshaId: '',
          name: '',
          zip: '',
          address: '',
          zeimushoCode: '',
          zeimushoName: '',
        },
        filingType: 'blue' as const,
        aoiroDeductionKind: 'electronic' as const,
        fixedAssets,
        realEstatePl,
        personalDeductions: withRealEstate({
          businessScale: true,
          landLoanInterestAmount: D(10000),
          rentPaid: [{ amount: '50000', payeeName: '地主 太郎', deductibleAmount: '50000' }],
          loanInterestPaid: [{ amount: '30000', payeeName: '〇〇銀行', yearEndBalance: '9000000' }],
          professionalFeesPaid: [
            { amount: '20000', payeeName: '〇〇税理士', withholdingTax: '2000' },
          ],
        }),
      };
      const leafValues = mapKoa220Values(ctx);
      const repeats = mapKoa220RepeatedValues(ctx);
      expect(Object.keys(leafValues).length).toBeGreaterThan(5);
      expect(repeats.ANF00340).toHaveLength(1);
      expect(repeats.ANF00890).toHaveLength(1);
      expect(repeats.ANF00195).toHaveLength(2);
      const frag = buildFormFragment(
        koa220 as XtxSchema,
        {},
        { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
        leafValues,
        repeats,
      );
      const doc =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
      const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA220.xsd'), doc);
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      expect(out).not.toContain('Schemas parser error');
      expect(r.status, out).toBe(0);
    },
  );

  maybe(
    'KOA130 実 mapping 経路（損益・物件明細・減価償却の内訳、白色申告）が公式 xsd に適合する',
    () => {
      const realEstatePl: PLReport = {
        year: 2026,
        revenue: [
          {
            accountCode: '4210',
            accountName: '賃貸料（不動産）',
            category: 'revenue',
            amount: '960000',
            displayOrder: 210,
          },
        ],
        // 事業的規模の貸倒引当金繰入額（不動産）は追加科目欄（AKG00010/AKG00190）
        // へ転記される（issue#379）。xmllint の実 mapping 経路でも通ることを確認する。
        expense: [
          {
            accountCode: '5410',
            accountName: '貸倒引当金繰入額（不動産）',
            category: 'expense',
            amount: '100000',
            displayOrder: 1395,
          },
        ],
        totalRevenue: '960000',
        totalExpense: '100000',
        netIncome: '860000',
        entryCount: 4,
      };
      const fixedAssets: FixedAsset[] = [
        {
          id: 'a1',
          name: '賃貸アパート',
          acquisitionDate: '2021-04-01',
          acquisitionCost: '8000000',
          usefulLifeYears: 22,
          depreciationMethod: 'straight-line',
          accountCode: '1511',
          incomeType: 'realEstate',
          realEstateDetail: {
            propertyType: '貸家',
            address: '東京都〇〇区',
            annualRent: '960000',
          },
        },
      ];
      const ctx = {
        year: 2026,
        businessName: 'aoikoウェブ事務所',
        invoiceNumber: '',
        monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
        pl: {
          year: 2026,
          revenue: [],
          expense: [],
          totalRevenue: '0',
          totalExpense: '0',
          netIncome: '0',
          entryCount: 0,
        },
        bs: {
          year: 2026,
          asOf: '2026-12-31',
          assets: [],
          liabilities: [],
          equity: [],
          netIncome: '0',
          totalAssets: '0',
          totalLiabilitiesAndEquity: '0',
          balanced: true,
        },
        filer: {
          riyoshaId: '',
          name: '',
          zip: '',
          address: '',
          zeimushoCode: '',
          zeimushoName: '',
        },
        filingType: 'white' as const,
        aoiroDeductionKind: 'none' as const,
        fixedAssets,
        realEstatePl,
        personalDeductions: withRealEstate({ businessScale: true }),
      };
      const leafValues = mapKoa130Values(ctx);
      const repeats = mapKoa130RepeatedValues(ctx);
      expect(Object.keys(leafValues).length).toBeGreaterThan(0);
      expect(repeats.AKH00010).toHaveLength(1);
      expect(repeats.AKK00010).toHaveLength(1);
      // 追加科目欄（AKG00010/AKG00190）が実際に埋まっていることを確認する（issue#379）
      expect(leafValues.AKG00010).toBe('貸倒引当金繰入額');
      expect(leafValues.AKG00190).toBe('100000');
      const frag = buildFormFragment(
        koa130 as XtxSchema,
        {},
        { creatorName: 'aoikoウェブ事務所', creationDate: '2026-05-13' },
        leafValues,
        repeats,
      );
      const doc =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<ValidationRoot xmlns="${NS}">\n${frag}\n</ValidationRoot>\n`;
      const r = runXmllint(join(SPEC_DIR, '_valwrap-KOA130.xsd'), doc);
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      expect(out).not.toContain('Schemas parser error');
      expect(r.status, out).toBe(0);
    },
  );

  maybe(
    '組立済バンドル（buildXtx2026、事業所得+不動産所得の同時申告）の各様式が公式 xsd に適合する',
    () => {
      const ctx = {
        year: 2026,
        businessName: 'aoikoウェブ事務所',
        invoiceNumber: '',
        monthly: {
          year: 2026,
          months: Array.from({ length: 12 }, (_, i) => ({
            month: i + 1,
            sales: String((i + 1) * 100000),
            expense: String((i + 1) * 10000),
            purchases: String((i + 1) * 3000),
          })),
          totalSales: '7800000',
          totalExpense: '780000',
        },
        pl: {
          year: 2026,
          revenue: [
            {
              accountCode: '4110',
              accountName: '売上高',
              category: 'revenue' as const,
              amount: '7800000',
              displayOrder: 110,
            },
          ],
          expense: [
            {
              accountCode: '5130',
              accountName: '水道光熱費',
              category: 'expense' as const,
              amount: '120000',
              displayOrder: 130,
            },
          ],
          totalRevenue: '7800000',
          totalExpense: '120000',
          netIncome: '7680000',
          entryCount: 4,
        },
        bs: {
          year: 2026,
          asOf: '2026-12-31',
          assets: [
            {
              accountCode: '1110',
              accountName: '現金',
              category: 'asset' as const,
              balance: '7680000',
            },
          ],
          liabilities: [],
          equity: [
            {
              accountCode: '3110',
              accountName: '元入金',
              category: 'equity' as const,
              balance: '7680000',
            },
          ],
          netIncome: '7680000',
          totalAssets: '7680000',
          totalLiabilitiesAndEquity: '7680000',
          balanced: true,
        },
        filer: {
          riyoshaId: '1234567890123456',
          name: '青井 太郎',
          zip: '1800001',
          address: '東京都武蔵野市〇〇1-2-3',
          zeimushoCode: '01101',
          zeimushoName: '麹町',
        },
        filingType: 'blue' as const,
        aoiroDeductionKind: 'electronic' as const,
        fixedAssets: [] as FixedAsset[],
        realEstatePl: {
          year: 2026,
          revenue: [
            {
              accountCode: '4210',
              accountName: '賃貸料（不動産）',
              category: 'revenue' as const,
              amount: '1200000',
              displayOrder: 210,
            },
          ],
          expense: [],
          totalRevenue: '1200000',
          totalExpense: '0',
          netIncome: '1200000',
          entryCount: 3,
        },
        personalDeductions: {
          socialInsurancePaid: D(0),
          smallBusinessMutualAidPaid: D(0),
          lifeInsurance: {},
          earthquakeInsurancePaid: D(0),
          oldLongTermInsurancePaid: D(0),
          medicalExpensePaid: D(0),
          medicalInsuranceReimbursement: D(0),
          donationAmount: D(0),
          casualtyLossDeduction: D(0),
          isDisabled: false,
          isSpecialDisabled: false,
          isSingleParent: false,
          isWidow: false,
          isWorkingStudent: false,
          dependents: [],
          realEstateIncome: { businessScale: true },
        },
      };
      const xtx = buildXtx2026(ctx);
      const forms: Array<[string, string]> = [
        ['KOA020', '_valwrap-KOA020.xsd'],
        ['KOA210', '_valwrap-KOA210.xsd'],
        ['KOA220', '_valwrap-KOA220.xsd'],
      ];
      for (const [tag, wrapper] of forms) {
        const m = new RegExp(`<${tag} [\\s\\S]*?</${tag}>`).exec(xtx);
        expect(m, `${tag} subtree not found`).not.toBeNull();
        const doc =
          `<?xml version="1.0" encoding="UTF-8"?>\n` +
          `<ValidationRoot xmlns="${NS}">\n${m![0]}\n</ValidationRoot>\n`;
        const r = runXmllint(join(SPEC_DIR, wrapper), doc);
        const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
        expect(out).not.toContain('Schemas parser error');
        expect(r.status, `${tag}: ${out}`).toBe(0);
      }
    },
  );

  describe('納税地・住所・事業所所在地（KOA020 ABA00095、KOA110/KOA210 の住所・事業所所在地）', () => {
    function taxPlaceCtx(
      filingType: 'blue' | 'white',
      filer: Partial<XtxContext['filer']>,
    ): XtxContext {
      return {
        year: 2026,
        businessName: 'aoikoウェブ事務所',
        invoiceNumber: '',
        monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
        pl: {
          year: 2026,
          revenue: [],
          expense: [],
          totalRevenue: '5000000',
          totalExpense: '0',
          netIncome: '5000000',
          entryCount: 0,
        },
        bs: {
          year: 2026,
          asOf: '2026-12-31',
          assets: [],
          liabilities: [],
          equity: [],
          netIncome: '5000000',
          totalAssets: '0',
          totalLiabilitiesAndEquity: '0',
          balanced: true,
        },
        filer: {
          riyoshaId: '1234567890123456',
          name: '青井 太郎',
          zip: '1000001',
          address: '京都府京都市中京区1-1',
          zeimushoCode: '01101',
          zeimushoName: '麹町',
          ...filer,
        },
        filingType,
        aoiroDeductionKind: filingType === 'blue' ? 'electronic' : 'none',
        fixedAssets: [],
      };
    }

    function validateForms(xtx: string, forms: Array<[string, string]>): void {
      for (const [tag, wrapper] of forms) {
        const m = new RegExp(`<${tag} [\\s\\S]*?</${tag}>`).exec(xtx);
        expect(m, `${tag} subtree not found`).not.toBeNull();
        const doc =
          `<?xml version="1.0" encoding="UTF-8"?>\n` +
          `<ValidationRoot xmlns="${NS}">\n${m![0]}\n</ValidationRoot>\n`;
        const r = runXmllint(join(SPEC_DIR, wrapper), doc);
        const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
        expect(out).not.toContain('Schemas parser error');
        expect(r.status, `${tag}: ${out}`).toBe(0);
      }
    }

    maybe('居所を納税地にした青色申告（住所・事業所所在地あり）が公式 xsd に適合する', () => {
      const xtx = buildXtx2026(
        taxPlaceCtx('blue', {
          taxPlaceKind: 'abode',
          domicileAddress: '大阪府大阪市北区1-1',
          businessPlaceAddress: '兵庫県神戸市中央区1-1',
        }),
      );
      expect(xtx).toContain('<ABA00070><kubun_CD>5</kubun_CD></ABA00070>');
      expect(xtx).toContain('<ABA00095>大阪府大阪市北区1-1</ABA00095>');
      expect(xtx).toContain('<AMB00010>大阪府大阪市北区1-1</AMB00010>');
      expect(xtx).toContain('<AMB00050>兵庫県神戸市中央区1-1</AMB00050>');
      validateForms(xtx, [
        ['KOA020', '_valwrap-KOA020.xsd'],
        ['KOA210', '_valwrap-KOA210.xsd'],
      ]);
    });

    maybe('事業所等を納税地にした白色申告が公式 xsd に適合する', () => {
      const xtx = buildXtx2026(
        taxPlaceCtx('white', {
          taxPlaceKind: 'businessPlace',
          domicileAddress: '大阪府大阪市北区1-1',
        }),
      );
      expect(xtx).toContain('<ABA00070><kubun_CD>6</kubun_CD></ABA00070>');
      expect(xtx).toContain('<ABA00095>大阪府大阪市北区1-1</ABA00095>');
      expect(xtx).toContain('<AIB00010>大阪府大阪市北区1-1</AIB00010>');
      expect(xtx).toContain('<AIB00050>京都府京都市中京区1-1</AIB00050>');
      validateForms(xtx, [
        ['KOA020', '_valwrap-KOA020.xsd'],
        ['KOA110', '_valwrap-KOA110.xsd'],
      ]);
    });

    maybe('住所地を納税地にした青色申告・白色申告が公式 xsd に適合する', () => {
      const blue = buildXtx2026(taxPlaceCtx('blue', {}));
      expect(blue).not.toContain('<ABA00095>');
      expect(blue).not.toContain('ABA00070');
      expect(blue).toContain('<AMB00010>京都府京都市中京区1-1</AMB00010>');
      validateForms(blue, [
        ['KOA020', '_valwrap-KOA020.xsd'],
        ['KOA210', '_valwrap-KOA210.xsd'],
      ]);
      const white = buildXtx2026(taxPlaceCtx('white', {}));
      expect(white).toContain('<AIB00010>京都府京都市中京区1-1</AIB00010>');
      validateForms(white, [
        ['KOA020', '_valwrap-KOA020.xsd'],
        ['KOA110', '_valwrap-KOA110.xsd'],
      ]);
    });
  });
});

describe('届出事項を書いた様式の実 XSD 検証（公式 xsd / xmllint）', () => {
  const notices: XtxFilingNotices = {
    closureDate: '2026-06-30',
    blueReturnWithdrawalYear: 2027,
    methodApplications: [
      {
        kind: 'change',
        assetType: 'inventory',
        businessOrAssetType: '飲食業',
        assetClass: '食材',
        newMethod: '最終仕入原価法',
        currentMethod: '総平均法',
        currentAdoptedYear: 1985,
        memo: '備考あり',
      },
      {
        kind: 'notice',
        assetType: 'depreciable',
        businessOrAssetType: '飲食業',
        assetClass: '機械装置',
        newMethod: '定額法',
      },
      {
        kind: 'change',
        assetType: 'securities',
        businessOrAssetType: '飲食業',
        assetClass: '',
        newMethod: '移動平均法',
        currentMethod: '総平均法',
        currentAdoptedYear: 1995,
      },
    ],
  };

  function ctxOf(filingType: 'blue' | 'white'): XtxContext {
    return {
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      invoiceNumber: '',
      monthly: { year: 2026, months: [], totalSales: '0', totalExpense: '0' },
      pl: {
        year: 2026,
        revenue: [],
        expense: [],
        totalRevenue: '0',
        totalExpense: '0',
        netIncome: '0',
        entryCount: 0,
      },
      bs: {
        year: 2026,
        asOf: '2026-12-31',
        assets: [],
        liabilities: [],
        equity: [],
        netIncome: '0',
        totalAssets: '0',
        totalLiabilitiesAndEquity: '0',
        balanced: true,
      },
      filer: {
        riyoshaId: '1234567890123456',
        name: '青井 太郎',
        zip: '1000001',
        address: '京都府京都市中京区1-1',
        zeimushoCode: '01101',
        zeimushoName: '麹町',
      },
      filingType,
      aoiroDeductionKind: filingType === 'blue' ? 'electronic' : 'none',
      fixedAssets: [],
      realEstatePl: {
        year: 2026,
        revenue: [],
        expense: [],
        totalRevenue: '0',
        totalExpense: '0',
        netIncome: '0',
        entryCount: 0,
      },
      personalDeductions: withRealEstate({ businessScale: false }),
      filingNotices: { business: notices, realEstate: notices },
    };
  }

  const cases = [
    ['blue', ['KOA210', 'KOA220']],
    ['white', ['KOA110', 'KOA130']],
  ] as const;
  for (const [filingType, formIds] of cases) {
    maybe(`届出事項つきの ${filingType} の様式 ${formIds.join('・')} が公式 xsd に適合する`, () => {
      const xtx = buildXtx2026(ctxOf(filingType));
      for (const tag of formIds) {
        const m = new RegExp(`<${tag} [\\s\\S]*?</${tag}>`).exec(xtx);
        expect(m, `${tag} subtree not found`).not.toBeNull();
        expect(m![0]).toContain('<gen:era>3</gen:era><gen:yy>60</gen:yy>');
        expect(m![0]).toContain('<gen:era>4</gen:era><gen:yy>7</gen:yy>');
        const doc =
          `<?xml version="1.0" encoding="UTF-8"?>\n` +
          `<ValidationRoot xmlns="${NS}" xmlns:gen="http://xml.e-tax.nta.go.jp/XSD/general">\n${m![0]}\n</ValidationRoot>\n`;
        const r = runXmllint(join(SPEC_DIR, `_valwrap-${tag}.xsd`), doc);
        const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
        expect(out).not.toContain('Schemas parser error');
        expect(r.status, `${tag}: ${out}`).toBe(0);
      }
    });
  }
});
