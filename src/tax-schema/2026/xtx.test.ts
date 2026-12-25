import { describe, expect, test, vi } from 'vitest';
import {
  buildXtx2026,
  INCOME_TAX_XTX_LAST_YEAR,
  IncomeTaxXtxYearUnsupportedError,
  personalDeductionsToCtx,
  RealEstateIncomeInputMissingError,
  xtxDetailOverflow,
  type XtxContext,
} from './xtx';
import { buildFormFragment } from './xtx-document';
import koa210 from './xtx-schema-koa210.generated.json';
import type { XtxSchema } from './xtx-schema';
import type { BSReport, MonthlyReport, PLReport } from '../../domain/reports';
import type { PersonalDeductionInput } from '../../db/types';
import { D } from '../../lib/decimal';
import type { RealEstateIncomeCtx } from './real-estate-income';
import {
  XtxFilingNoticeTextTooLongError,
  type XtxFilingNotices,
  type XtxMethodApplication,
} from './xtx-filing-notices';
// personalDeductions は各種 IncomeDeductionInput 系の必須項目を含む交差型のため、
// realEstateIncome だけの部分オブジェクトは型を満たさない（xtx-mapping-koa220.test.ts と同じ事情）。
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

function makeCtx(): XtxContext {
  const monthly: MonthlyReport = {
    year: 2026,
    months: Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      sales: '0',
      expense: '0',
      purchases: '0',
    })),
    totalSales: '0',
    totalExpense: '0',
  };
  const pl: PLReport = {
    year: 2026,
    revenue: [],
    expense: [],
    totalRevenue: '0',
    totalExpense: '0',
    netIncome: '0',
    entryCount: 0,
  };
  const bs: BSReport = {
    year: 2026,
    asOf: '2026-12-31',
    assets: [],
    liabilities: [],
    equity: [],
    netIncome: '0',
    totalAssets: '0',
    totalLiabilitiesAndEquity: '0',
    balanced: true,
  };
  return {
    year: 2026,
    businessName: 'aoikoウェブ事務所',
    invoiceNumber: 'T1234567890123',
    monthly,
    pl,
    bs,
    filer: {
      riyoshaId: '1234567890123456',
      name: '青井 太郎',
      zip: '1800001',
      address: '東京都武蔵野市〇〇1-2-3',
      zeimushoCode: '01101',
      zeimushoName: '麹町',
    },
    filingType: 'blue',
    aoiroDeductionKind: 'electronic',
    fixedAssets: [],
  };
}

describe('buildXtx2026 (KOA020+KOA210 併載 / 2 段式モデル駆動)', () => {
  test('エンベロープ骨格を持つ（手続 RKO0010）', () => {
    const x = buildXtx2026(makeCtx());
    expect(x).toMatch(/^<\?xml version="1\.0" encoding="UTF-8" standalone="no" \?>/);
    expect(x).toContain('<DATA id="DATA" xmlns="http://xml.e-tax.nta.go.jp/XSD/shotoku"');
    expect(x).toContain('<RKO0010 VR="26.0.0" id="RKO0010">');
    expect(x).toContain('<CONTENTS id="CONTENTS">');
    expect(x).toContain('<IT VR="1.5" id="IT">');
  });

  test('エンベロープに CATALOG(RDF)・送信票 SOFUSHO・名前空間が揃う（参照ファイル準拠）', () => {
    const x = buildXtx2026(makeCtx());
    // DATA の 5 名前空間
    expect(x).toContain('xmlns:gen="http://xml.e-tax.nta.go.jp/XSD/general"');
    expect(x).toContain('xmlns:kyo="http://xml.e-tax.nta.go.jp/XSD/kyotsu"');
    expect(x).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"');
    expect(x).toContain('xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"');
    // CATALOG は RDF マニフェスト（空ではない）
    expect(x).toContain('<CATALOG id="CATALOG"><rdf:RDF');
    expect(x).toContain('<IT_SEC><rdf:description about="#IT"/></IT_SEC>');
    expect(x).toContain('<rdf:description about="#KOA020-1"/>');
    expect(x).toContain('<rdf:description about="#KOA210-1"/>');
    expect(x).toContain('<SOFUSHO_SEC><rdf:description about="#TEA060-1"/></SOFUSHO_SEC>');
    // 送信票 SOFUSHO（kyotsu ns で空要素タグ）
    expect(x).toMatch(
      /<SOFUSHO VR="16\.0" fid="TEA060" id="TEA060-1" page="1" [^>]*xmlns="http:\/\/xml\.e-tax\.nta\.go\.jp\/XSD\/kyotsu"\/>/,
    );
    // IT部の構造項目（手続・申告区分）
    expect(x).toContain(
      '<TETSUZUKI ID="TETSUZUKI"><procedure_CD>RKO0010</procedure_CD><procedure_NM>所得税及び復興特別所得税申告</procedure_NM></TETSUZUKI>',
    );
    expect(x).toContain('<SHINKOKU_KBN ID="SHINKOKU_KBN"><kubun_CD>1</kubun_CD></SHINKOKU_KBN>');
  });

  test('1 エンベロープに申告書 KOA020 と決算書 KOA210 を併載', () => {
    const x = buildXtx2026(makeCtx());
    expect(x).toMatch(/<KOA020 VR="24\.0"/);
    expect(x).toMatch(/<KOA210 VR="12\.0"/);
    // CONTENTS / IT部は 1 つだけ
    expect(x.match(/<CONTENTS id="CONTENTS">/g)).toHaveLength(1);
    expect(x.match(/<IT VR="1\.5" id="IT">/g)).toHaveLength(1);
  });

  test('年分が令和（2026→8）で定義側 NENBUN が複合型で入る', () => {
    const x = buildXtx2026(makeCtx());
    expect(x).toContain('<NENBUN ID="NENBUN"><gen:era>5</gen:era><gen:yy>8</gen:yy></NENBUN>');
  });

  test('屋号が businessName から NOZEISHA_YAGO に入る', () => {
    const x = buildXtx2026(makeCtx());
    expect(x).toContain('<NOZEISHA_YAGO ID="NOZEISHA_YAGO">aoikoウェブ事務所</NOZEISHA_YAGO>');
  });

  test('参照側ルートは様式インスタンスID＋page＋FormAttribute（参照ファイル順）', () => {
    const x = buildXtx2026(makeCtx());
    expect(x).toMatch(
      /<KOA020 VR="24\.0" id="KOA020-1" page="1" sakuseiDay="\d{4}-\d{2}-\d{2}" sakuseiNM="aoikoウェブ事務所" softNM="aoiko">/,
    );
    // ページ子要素は page 属性を持つ
    expect(x).toContain('<KOA020-1 page="1">');
    expect(x).toContain('<KOA210-1 page="1">');
  });

  test('KOA210 の年分は 3 ページ目の見出し（AMK00000）が指し、2 ページ目には無い', () => {
    // makeCtx には固定資産が無く 3 ページ目が出ないため、様式側に値を渡して 3 ページ目を出す
    const x = buildFormFragment(koa210 as XtxSchema, { NENBUN: '08' }, {}, { AMF02300: '100' });
    const page3 = /<KOA210-3 page="3">[\s\S]*?<\/KOA210-3>/.exec(x);
    expect(page3).not.toBeNull();
    expect(page3![0]).toContain('<AMK00000 IDREF="NENBUN"/>');
    expect(x).not.toContain('AMF00538');
  });

  test('参照側 IDREF が定義側 ID に解決する', () => {
    const x = buildXtx2026(makeCtx());
    const ids = new Set([...x.matchAll(/\sID="([A-Z_0-9]+)"/g)].map((m) => m[1]));
    const idrefs = [...x.matchAll(/\sIDREF="([A-Z_0-9]+)"/g)].map((m) => m[1]);
    expect(idrefs.length).toBeGreaterThan(0);
    for (const r of idrefs) {
      expect(ids.has(r)).toBe(true);
    }
  });

  test('申告者情報が IT部の必須項目（税務署・利用者識別番号・氏名・納税地）に入る', () => {
    const x = buildXtx2026(makeCtx());
    expect(x).toContain(
      '<ZEIMUSHO ID="ZEIMUSHO"><gen:zeimusho_CD>01101</gen:zeimusho_CD><gen:zeimusho_NM>麹町</gen:zeimusho_NM></ZEIMUSHO>',
    );
    expect(x).toContain('<NOZEISHA_ID ID="NOZEISHA_ID">1234567890123456</NOZEISHA_ID>');
    expect(x).toContain('<NOZEISHA_NM ID="NOZEISHA_NM">青井 太郎</NOZEISHA_NM>');
    expect(x).toContain('<NOZEISHA_ADR ID="NOZEISHA_ADR">東京都武蔵野市〇〇1-2-3</NOZEISHA_ADR>');
  });

  test('青色控除区分から事業所得（控除後）と青色申告特別控除額が第一表に入る', () => {
    const ctx = makeCtx();
    ctx.pl = { ...ctx.pl, totalRevenue: '5000000', netIncome: '5000000' };
    ctx.aoiroDeductionKind = 'electronic';
    const x = buildXtx2026(ctx);
    // 営業等収入=500万・青色控除=65万・事業所得=435万
    expect(x).toContain('>5000000<');
    expect(x).toContain('>650000<');
    expect(x).toContain('>4350000<');
  });

  test('整形式 XML（パース可能）', () => {
    const x = buildXtx2026(makeCtx());
    const doc = new DOMParser().parseFromString(x, 'text/xml');
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
  });

  test('XML 特殊文字をエスケープ', () => {
    const ctx = makeCtx();
    ctx.businessName = 'A & B <Co>';
    const x = buildXtx2026(ctx);
    expect(x).toContain('<NOZEISHA_YAGO ID="NOZEISHA_YAGO">A &amp; B &lt;Co&gt;</NOZEISHA_YAGO>');
  });

  test('屋号未設定なら NOZEISHA_YAGO は出力されない', () => {
    const ctx = makeCtx();
    ctx.businessName = '';
    const x = buildXtx2026(ctx);
    expect(x).not.toContain('NOZEISHA_YAGO');
  });
});

describe('buildXtx2026（年分の防護）', () => {
  test('令和9年分は未対応として拒否する', () => {
    const ctx = makeCtx();
    ctx.year = 2027;
    expect(() => buildXtx2026(ctx)).toThrow(IncomeTaxXtxYearUnsupportedError);
  });

  test('令和8年分と令和7年分（実機検証用）は出力する', () => {
    for (const year of [INCOME_TAX_XTX_LAST_YEAR, 2025]) {
      const ctx = makeCtx();
      ctx.year = year;
      expect(buildXtx2026(ctx)).toContain('<?xml');
    }
  });
});

describe('buildXtx2026（filingType: white → KOA020+KOA110 併載）', () => {
  test('1 エンベロープに申告書 KOA020 と収支内訳書 KOA110 を併載（KOA210 は含まない）', () => {
    const ctx = makeCtx();
    ctx.filingType = 'white';
    const x = buildXtx2026(ctx);
    expect(x).toMatch(/<KOA020 VR="24\.0"/);
    expect(x).toMatch(/<KOA110 VR="13\.0"/);
    expect(x).not.toContain('<KOA210 ');
  });

  test('白色申告は青色申告特別控除額を出力せず、事業所得＝収入−経費計そのまま', () => {
    const ctx = makeCtx();
    ctx.filingType = 'white';
    ctx.pl = { ...ctx.pl, totalRevenue: '5000000', totalExpense: '1000000', netIncome: '4000000' };
    const x = buildXtx2026(ctx);
    // 事業所得（控除無し）＝400万。青色申告特別控除額（65万）は出ない
    expect(x).toContain('>4000000<');
    expect(x).not.toContain('>650000<');
  });
});

describe('buildXtx2026（issue #292: 不動産所得の入力欠落時の拒否）', () => {
  function realEstatePl(overrides: Partial<PLReport> = {}): PLReport {
    return {
      year: 2026,
      revenue: [],
      expense: [],
      totalRevenue: '0',
      totalExpense: '0',
      netIncome: '0',
      entryCount: 0,
      ...overrides,
    };
  }

  test('realEstatePl はあるが personalDeductions.realEstateIncome が無ければ例外を投げる（青色）', () => {
    const ctx = makeCtx();
    ctx.realEstatePl = realEstatePl({ netIncome: '2800000' });
    expect(() => buildXtx2026(ctx)).toThrow(RealEstateIncomeInputMissingError);
  });

  test('realEstatePl はあるが personalDeductions.realEstateIncome が無ければ例外を投げる（白色 KOA130）', () => {
    const ctx = makeCtx();
    ctx.filingType = 'white';
    ctx.realEstatePl = realEstatePl({ netIncome: '2800000' });
    expect(() => buildXtx2026(ctx)).toThrow(RealEstateIncomeInputMissingError);
  });

  test('両方揃っていれば共有枠で配分した控除額を出力する（賃貸料300万・租税公課20万・事業所得100万の回帰確認）', () => {
    const ctx = makeCtx();
    ctx.pl = { ...ctx.pl, totalRevenue: '1000000', netIncome: '1000000' };
    ctx.realEstatePl = realEstatePl({
      revenue: [
        {
          accountCode: '4210',
          accountName: '賃貸料（不動産）',
          category: 'revenue',
          amount: '3000000',
          displayOrder: 210,
        },
      ],
      expense: [
        {
          accountCode: '5310',
          accountName: '租税公課（不動産）',
          category: 'expense',
          amount: '200000',
          displayOrder: 1310,
        },
      ],
      totalRevenue: '3000000',
      totalExpense: '200000',
      netIncome: '2800000',
    });
    ctx.personalDeductions = withRealEstate({ businessScale: false });
    const x = buildXtx2026(ctx);
    // 共有枠65万を不動産所得から優先配分すると控除額は65万（不動産所得280万の全額ではない）
    expect(x).toContain('<ANF00260>650000</ANF00260>');
    expect(x).not.toContain('<ANF00260>2800000</ANF00260>');
  });

  test('realEstatePl が無ければ従来どおり例外を投げず出力する', () => {
    const ctx = makeCtx();
    expect(() => buildXtx2026(ctx)).not.toThrow();
  });
});

describe('personalDeductionsToCtx（issue #183: 空文字・空白は例外を投げず 0 扱い、全角数字は値として読む）', () => {
  function makeStored(): Omit<PersonalDeductionInput, 'year' | 'updatedAt'> {
    return {
      socialInsurancePaid: '',
      smallBusinessMutualAidPaid: '  ',
      lifeInsurance: { newGeneral: '１２３４' },
      earthquakeInsurancePaid: '',
      oldLongTermInsurancePaid: '',
      medicalExpensePaid: '',
      medicalInsuranceReimbursement: '',
      donationAmount: '',
      casualtyLossDeduction: '',
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      spouse: { totalIncome: '', age: 40 },
      dependents: [{ id: '1', name: 'テスト 子', age: 20, totalIncome: '' }],
      salaryIncome: { paidAmount: '', withholdingTax: '' },
      miscIncome: { publicPensionAmount: '', otherIncome: '', otherExpenses: '' },
      realEstateIncome: { businessScale: false, landLoanInterestAmount: '' },
    };
  }

  test('空文字・空白は例外を投げず 0 として扱われ、全角数字は値として読まれる', () => {
    const ctx = personalDeductionsToCtx(makeStored());
    expect(ctx.socialInsurancePaid.toString()).toBe('0');
    expect(ctx.smallBusinessMutualAidPaid.toString()).toBe('0');
    expect(ctx.lifeInsurance.newGeneral?.toString()).toBe('1234');
    expect(ctx.spouse?.totalIncome.toString()).toBe('0');
    expect(ctx.dependents[0]?.totalIncome.toString()).toBe('0');
    expect(ctx.salaryIncome?.paidAmount.toString()).toBe('0');
    expect(ctx.miscIncome?.publicPensionAmount?.toString()).toBe('0');
    expect(ctx.realEstateIncome?.landLoanInterestAmount?.toString()).toBe('0');
  });
});

describe('personalDeductionsToCtx（配偶者・扶養親族の障害の区分）', () => {
  function storedWithRelatives(
    spouseDisability: 'special' | undefined,
    dependentDisability: 'specialCohabiting' | undefined,
  ): Omit<PersonalDeductionInput, 'year' | 'updatedAt'> {
    return {
      socialInsurancePaid: '0',
      smallBusinessMutualAidPaid: '0',
      lifeInsurance: {},
      earthquakeInsurancePaid: '0',
      oldLongTermInsurancePaid: '0',
      medicalExpensePaid: '0',
      medicalInsuranceReimbursement: '0',
      donationAmount: '0',
      casualtyLossDeduction: '0',
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      spouse: {
        totalIncome: '0',
        age: 40,
        ...(spouseDisability ? { disability: spouseDisability } : {}),
      },
      dependents: [
        {
          id: 'd1',
          name: '子',
          age: 15,
          totalIncome: '0',
          ...(dependentDisability ? { disability: dependentDisability } : {}),
        },
      ],
    };
  }

  test('disability が ctx の配偶者と扶養親族に渡る', () => {
    const ctx = personalDeductionsToCtx(storedWithRelatives('special', 'specialCohabiting'));
    expect(ctx.spouse?.disability).toBe('special');
    expect(ctx.dependents[0]?.disability).toBe('specialCohabiting');
  });

  test('未設定なら ctx にキーが現れない', () => {
    const ctx = personalDeductionsToCtx(storedWithRelatives(undefined, undefined));
    expect(ctx.spouse).toBeDefined();
    expect('disability' in ctx.spouse!).toBe(false);
    expect('disability' in ctx.dependents[0]!).toBe(false);
    expect('claimedByOther' in ctx.dependents[0]!).toBe(false);
  });

  test('claimedByOther が ctx の扶養親族に渡る', () => {
    const stored = storedWithRelatives(undefined, undefined);
    const ctx = personalDeductionsToCtx({
      ...stored,
      dependents: stored.dependents.map((d) => ({ ...d, claimedByOther: true })),
    });
    expect(ctx.dependents[0]?.claimedByOther).toBe(true);
  });
});

describe('personalDeductionsToCtx（issue #307: 事業専従者との相互排他）', () => {
  test('配偶者を事業専従者にすると spouse が構造的に落ちる（配偶者控除が0になる）', () => {
    const ctx = personalDeductionsToCtx({
      socialInsurancePaid: '0',
      smallBusinessMutualAidPaid: '0',
      lifeInsurance: {},
      earthquakeInsurancePaid: '0',
      oldLongTermInsurancePaid: '0',
      medicalExpensePaid: '0',
      medicalInsuranceReimbursement: '0',
      donationAmount: '0',
      casualtyLossDeduction: '0',
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      spouse: { totalIncome: '0', age: 40 },
      dependents: [],
      familyEmployees: [
        { id: 'f1', name: '配偶者花子', relation: 'spouse', age: 40, monthsWorked: 12 },
      ],
    });
    expect(ctx.spouse).toBeUndefined();
    expect(ctx.familyEmployees).toHaveLength(1);
  });

  test('氏名が一致する扶養親族は dependents から除外される', () => {
    const ctx = personalDeductionsToCtx({
      socialInsurancePaid: '0',
      smallBusinessMutualAidPaid: '0',
      lifeInsurance: {},
      earthquakeInsurancePaid: '0',
      oldLongTermInsurancePaid: '0',
      medicalExpensePaid: '0',
      medicalInsuranceReimbursement: '0',
      donationAmount: '0',
      casualtyLossDeduction: '0',
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      dependents: [
        { id: 'd1', name: '山田花子', age: 20, totalIncome: '0' },
        { id: 'd2', name: '山田次郎', age: 18, totalIncome: '0' },
      ],
      familyEmployees: [
        { id: 'f1', name: '山田花子', relation: 'other', age: 20, monthsWorked: 12 },
      ],
    });
    expect(ctx.dependents.map((d) => d.id)).toEqual(['d2']);
  });

  test('要件を満たさない事業専従者（従事月数6か月）は除外を発生させない', () => {
    const ctx = personalDeductionsToCtx({
      socialInsurancePaid: '0',
      smallBusinessMutualAidPaid: '0',
      lifeInsurance: {},
      earthquakeInsurancePaid: '0',
      oldLongTermInsurancePaid: '0',
      medicalExpensePaid: '0',
      medicalInsuranceReimbursement: '0',
      donationAmount: '0',
      casualtyLossDeduction: '0',
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      spouse: { totalIncome: '0', age: 40 },
      dependents: [],
      familyEmployees: [
        { id: 'f1', name: '配偶者花子', relation: 'spouse', age: 40, monthsWorked: 6 },
      ],
    });
    expect(ctx.spouse).toBeDefined();
  });
});

describe('personalDeductionsToCtx（前々年分収入・家内労働者等の特例・給与の新旧表フラグ）', () => {
  function makeStored(): Omit<PersonalDeductionInput, 'year' | 'updatedAt'> {
    return {
      socialInsurancePaid: '0',
      smallBusinessMutualAidPaid: '0',
      lifeInsurance: {},
      earthquakeInsurancePaid: '0',
      oldLongTermInsurancePaid: '0',
      medicalExpensePaid: '0',
      medicalInsuranceReimbursement: '0',
      donationAmount: '0',
      casualtyLossDeduction: '0',
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      dependents: [],
      priorPriorBusinessRevenue: '12000000',
      priorPriorRealEstateRevenue: '500000',
      homeWorker: true,
      salaryIncome: { paidAmount: '1000000', withholdingTax: '0', lastPaymentBeforeDecember: true },
    };
  }

  test('新フィールドが Decimal／そのまま渡る', () => {
    const ctx = personalDeductionsToCtx(makeStored());
    expect(ctx.priorPriorBusinessRevenue?.toString()).toBe('12000000');
    expect(ctx.priorPriorRealEstateRevenue?.toString()).toBe('500000');
    expect(ctx.homeWorker).toBe(true);
    expect(ctx.salaryIncome?.lastPaymentBeforeDecember).toBe(true);
  });

  test('新フィールドが無い旧バックアップは undefined のまま（既存データ不変原則）', () => {
    const { priorPriorBusinessRevenue, priorPriorRealEstateRevenue, homeWorker, ...rest } =
      makeStored();
    const ctx = personalDeductionsToCtx({
      ...rest,
      salaryIncome: { paidAmount: '1000000', withholdingTax: '0' },
    });
    expect(ctx.priorPriorBusinessRevenue).toBeUndefined();
    expect(ctx.priorPriorRealEstateRevenue).toBeUndefined();
    expect(ctx.homeWorker).toBeUndefined();
    expect(ctx.salaryIncome?.lastPaymentBeforeDecember).toBeUndefined();
  });
});

describe('所得控除画面の金額（全角・カンマ・負の値）', () => {
  function storedWith(
    overrides: Partial<Omit<PersonalDeductionInput, 'year' | 'updatedAt'>>,
  ): Omit<PersonalDeductionInput, 'year' | 'updatedAt'> {
    return {
      socialInsurancePaid: '0',
      smallBusinessMutualAidPaid: '0',
      lifeInsurance: {},
      earthquakeInsurancePaid: '0',
      oldLongTermInsurancePaid: '0',
      medicalExpensePaid: '0',
      medicalInsuranceReimbursement: '0',
      donationAmount: '0',
      casualtyLossDeduction: '0',
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      dependents: [],
      ...overrides,
    };
  }

  function realEstateRows(): Omit<PersonalDeductionInput, 'year' | 'updatedAt'> {
    return storedWith({
      realEstateIncome: {
        businessScale: true,
        landLoanInterestAmount: '-5000',
        rentPaid: [{ payeeName: '地主', amount: '５，０００', deductibleAmount: '-5000' }],
        loanInterestPaid: [
          {
            payeeName: '銀行',
            amount: '-5000',
            deductibleAmount: '',
            yearEndBalance: '１２３，４５６',
          },
        ],
        professionalFeesPaid: [
          {
            payeeName: '税理士',
            amount: ' 3,000 ',
            withholdingTax: '－306',
            deductibleAmount: 'abc',
          },
        ],
      },
    });
  }

  function realEstateCtx(filingType: 'blue' | 'white'): XtxContext {
    const ctx = makeCtx();
    ctx.filingType = filingType;
    ctx.realEstatePl = {
      year: 2026,
      revenue: [
        {
          accountCode: '4210',
          accountName: '賃貸料（不動産）',
          category: 'revenue',
          amount: '1000000',
          displayOrder: 210,
        },
      ],
      expense: [],
      totalRevenue: '1000000',
      totalExpense: '0',
      netIncome: '1000000',
      entryCount: 1,
    };
    ctx.personalDeductions = personalDeductionsToCtx(realEstateRows());
    return ctx;
  }

  test('全角・カンマ付き・前後の空白付きの金額は値どおりに試算へ渡る', () => {
    const ctx = personalDeductionsToCtx(
      storedWith({
        socialInsurancePaid: '５，０００',
        spouse: { totalIncome: '　２０００　', age: 40 },
        dependents: [{ id: '1', name: 'テスト 子', age: 20, totalIncome: '1,000' }],
        miscIncome: { publicPensionAmount: '５，０００' },
        realEstateIncome: { businessScale: false, landLoanInterestAmount: '１２，０００' },
      }),
    );
    expect(ctx.socialInsurancePaid.toString()).toBe('5000');
    expect(ctx.spouse?.totalIncome.toString()).toBe('2000');
    expect(ctx.dependents[0]?.totalIncome.toString()).toBe('1000');
    expect(ctx.miscIncome?.publicPensionAmount?.toString()).toBe('5000');
    expect(ctx.realEstateIncome?.landLoanInterestAmount?.toString()).toBe('12000');
  });

  test('負の金額は 0 として試算へ渡る', () => {
    const ctx = personalDeductionsToCtx(
      storedWith({
        smallBusinessMutualAidPaid: '-5000',
        medicalExpensePaid: '－5000',
        miscIncome: { otherIncome: '-1', otherExpenses: '0' },
        realEstateIncome: { businessScale: false, landLoanInterestAmount: '-5000' },
      }),
    );
    expect(ctx.smallBusinessMutualAidPaid.toString()).toBe('0');
    expect(ctx.medicalExpensePaid.toString()).toBe('0');
    expect(ctx.miscIncome?.otherIncome?.toString()).toBe('0');
    expect(ctx.realEstateIncome?.landLoanInterestAmount?.toString()).toBe('0');
  });

  test('申告書 KOA020 に全角の金額が値どおりに載る', () => {
    const ctx = makeCtx();
    ctx.personalDeductions = personalDeductionsToCtx(
      storedWith({ socialInsurancePaid: '５，０００' }),
    );
    expect(buildXtx2026(ctx)).toContain('<ABB00450>5000</ABB00450>');
  });

  test('申告書 KOA020 に負の金額は負のまま載らない', () => {
    const ctx = makeCtx();
    ctx.personalDeductions = personalDeductionsToCtx(storedWith({ socialInsurancePaid: '-5000' }));
    expect(buildXtx2026(ctx)).not.toMatch(/<ABB00450>-/);
  });

  test('不動産所得の支払先明細は半角にそろい、負・読めない値は 0、空欄は空欄のまま渡る', () => {
    const re = personalDeductionsToCtx(realEstateRows()).realEstateIncome;
    expect(re?.rentPaid?.[0]).toEqual({ payeeName: '地主', amount: '5000', deductibleAmount: '0' });
    expect(re?.loanInterestPaid?.[0]).toEqual({
      payeeName: '銀行',
      amount: '0',
      deductibleAmount: '',
      yearEndBalance: '123456',
    });
    expect(re?.professionalFeesPaid?.[0]).toEqual({
      payeeName: '税理士',
      amount: '3000',
      withholdingTax: '0',
      deductibleAmount: '0',
    });
  });

  test('青色の不動産所得用 KOA220 に全角・カンマ付きの明細の金額が値どおりに載る', () => {
    const x = buildXtx2026(realEstateCtx('blue'));
    expect(x).toContain('<ANF01240>5000</ANF01240>');
    expect(x).toContain('<ANF01300>123456</ANF01300>');
    expect(x).toContain('<ANF01370>3000</ANF01370>');
  });

  test('KOA220 の年分は 3 ページ目の見出し（ANJ00000）が指し、2 ページ目には無い', () => {
    const x = buildXtx2026(realEstateCtx('blue'));
    const page3 = /<KOA220-3 page="3">[\s\S]*?<\/KOA220-3>/.exec(x);
    expect(page3).not.toBeNull();
    expect(page3![0]).toContain('<ANJ00000 IDREF="NENBUN"/>');
    expect(x).not.toContain('ANF00288');
  });

  test('青色の不動産所得用 KOA220 に負・読めない明細の金額は 0 で載り、負の値は載らない', () => {
    const x = buildXtx2026(realEstateCtx('blue'));
    expect(x).not.toMatch(/<ANF0\d{4}>-/);
    expect(x).toContain('<ANF01250>0</ANF01250>');
    expect(x).toContain('<ANF01310>0</ANF01310>');
    expect(x).toContain('<ANF01390>0</ANF01390>');
  });

  test('白色の不動産所得用 KOA130 に全角・カンマ付きの明細の金額が値どおりに載る', () => {
    const x = buildXtx2026(realEstateCtx('white'));
    expect(x).toContain('<AKO00080>5000</AKO00080>');
    expect(x).toContain('<AKL00040>123456</AKL00040>');
    expect(x).toContain('<AKP00040>3000</AKP00040>');
  });

  test('白色の不動産所得用 KOA130 に負・読めない明細の金額は 0 で載り、負の値は載らない', () => {
    const x = buildXtx2026(realEstateCtx('white'));
    expect(x).not.toMatch(/<AK[A-Z]\d{5}>-/);
    expect(x).toContain('<AKO00090>0</AKO00090>');
    expect(x).toContain('<AKL00050>0</AKL00050>');
    expect(x).toContain('<AKP00060>0</AKP00060>');
  });

  test('公的年金等が負・読めない値なら、未記入と同じ .xtx になり ABB01060 は出ない', () => {
    const build = (miscIncome: PersonalDeductionInput['miscIncome']) => {
      const ctx = makeCtx();
      ctx.personalDeductions = personalDeductionsToCtx(
        storedWith({ miscIncome: { ...miscIncome, otherIncome: '0', otherExpenses: '0' } }),
      );
      return buildXtx2026(ctx);
    };
    const blank = build({});
    expect(blank).not.toContain('ABB01060');
    for (const bad of ['-5000', 'abc', '5,000円']) {
      expect(build({ publicPensionAmount: bad })).toBe(blank);
    }
    expect(build({ publicPensionAmount: '5,000' })).toContain('<ABB01060>5000</ABB01060>');
  });

  test('公的年金等を収入金額から計算する方式：収入と65歳以上の区分を渡し、確定額は渡さない', () => {
    const misc = (m: NonNullable<PersonalDeductionInput['miscIncome']>) =>
      personalDeductionsToCtx(storedWith({ miscIncome: m })).miscIncome;
    const r = misc({
      publicPensionInputMode: 'revenue',
      publicPensionRevenue: '3,000,000',
      publicPensionAge65OrOver: true,
      publicPensionAmount: '999',
    });
    expect(r?.publicPensionRevenue?.toString()).toBe('3000000');
    expect(r?.publicPensionAge65OrOver).toBe(true);
    expect(r?.publicPensionAmount).toBeUndefined();
    expect(
      misc({ publicPensionInputMode: 'revenue', publicPensionRevenue: '1000000' })
        ?.publicPensionAge65OrOver,
    ).toBe(false);
  });

  test('公的年金等の収入が読めない・負・0 なら未入力と同じ', () => {
    for (const bad of ['abc', '-5000', '0', '']) {
      const r = personalDeductionsToCtx(
        storedWith({
          miscIncome: {
            publicPensionInputMode: 'revenue',
            publicPensionRevenue: bad,
            publicPensionAge65OrOver: true,
          },
        }),
      ).miscIncome;
      expect(r?.publicPensionRevenue).toBeUndefined();
      expect(r?.publicPensionAge65OrOver).toBeUndefined();
      expect(r?.publicPensionAmount).toBeUndefined();
    }
  });

  test('方式の指定が無い既存データは直接入力方式として読む', () => {
    const r = personalDeductionsToCtx(
      storedWith({ miscIncome: { publicPensionAmount: '5,000', publicPensionRevenue: '9' } }),
    ).miscIncome;
    expect(r?.publicPensionAmount?.toString()).toBe('5000');
    expect(r?.publicPensionRevenue).toBeUndefined();
  });

  test('公的年金等が 100 兆円以上でも読める値は未記入に戻さない：16 桁は出力を止め、15 桁は ABB01060 に値のまま載る', () => {
    const build = (publicPensionAmount: string) => {
      const ctx = makeCtx();
      ctx.personalDeductions = personalDeductionsToCtx(
        storedWith({ miscIncome: { publicPensionAmount, otherIncome: '0', otherExpenses: '0' } }),
      );
      return buildXtx2026(ctx);
    };
    expect(() => build('1234567890123456')).toThrow();
    expect(build('123456789012345')).toContain('<ABB01060>123456789012345</ABB01060>');
  });

  test.each([
    ['5000.9', '5000'],
    ['5000.1', '5000'],
    ['1234.56', '1234'],
  ])(
    '読める小数の公的年金等 %s は小数点以下を切り捨てた %s で出力し、止まらない',
    (publicPensionAmount, expected) => {
      const ctx = makeCtx();
      ctx.personalDeductions = personalDeductionsToCtx(
        storedWith({ miscIncome: { publicPensionAmount, otherIncome: '0', otherExpenses: '0' } }),
      );
      expect(buildXtx2026(ctx)).toContain(`<ABB01060>${expected}</ABB01060>`);
    },
  );

  test('文字列以外の支払先明細の金額が保存されていても、試算用の変換は例外を投げない', () => {
    const rentPaid = [{ payeeName: '地主', amount: 600000 as unknown as string }];
    expect(() =>
      personalDeductionsToCtx(
        storedWith({
          realEstateIncome: { businessScale: false, landLoanInterestAmount: '0', rentPaid },
        }),
      ),
    ).not.toThrow();
  });
});

describe('xtxDetailOverflow（不動産の届出事項。不動産用の様式を出さないとき画面へ提示する）', () => {
  const realEstateNotices: XtxFilingNotices = {
    closureDate: '2026-03-31',
    blueReturnWithdrawalYear: 2027,
    methodApplications: [
      {
        kind: 'notice',
        assetType: 'inventory',
        businessOrAssetType: '賃貸業',
        assetClass: '区分A',
        newMethod: '最終仕入原価法',
      },
      {
        kind: 'notice',
        assetType: 'depreciable',
        businessOrAssetType: '賃貸業',
        assetClass: '区分B',
        newMethod: '定額法',
      },
    ],
  };
  const noticeRows = (ctx: XtxContext) =>
    xtxDetailOverflow(ctx).filter((r) => r.section === 'filingNotice');

  test.each([
    ['white', 'KOA130'],
    ['blue', 'KOA220'],
  ] as const)(
    '不動産用の様式が無いとき（%s）、廃業・取りやめ・番号・明細を %s の行として全部提示する',
    (filingType, formId) => {
      const ctx = makeCtx();
      ctx.filingType = filingType;
      ctx.filingNotices = { realEstate: realEstateNotices };
      expect(noticeRows(ctx)).toEqual([
        { formId, section: 'filingNotice', label: '廃業（2026.03.31）' },
        { formId, section: 'filingNotice', label: '青色申告の取りやめ（2027年分）' },
        { formId, section: 'filingNotice', label: '棚卸資産の評価方法の届出' },
        { formId, section: 'filingNotice', label: '減価償却資産の償却方法の届出' },
        { formId, section: 'filingNotice', label: '区分A' },
        { formId, section: 'filingNotice', label: '区分B' },
      ]);
    },
  );

  test.each(['white', 'blue'] as const)(
    '不動産用の様式を出すとき（%s）は提示しない',
    (filingType) => {
      const ctx = makeCtx();
      ctx.filingType = filingType;
      ctx.realEstatePl = {
        year: 2026,
        revenue: [],
        expense: [],
        totalRevenue: '0',
        totalExpense: '0',
        netIncome: '0',
        entryCount: 0,
      };
      ctx.personalDeductions = withRealEstate({ businessScale: false });
      ctx.filingNotices = { realEstate: realEstateNotices };
      expect(noticeRows(ctx)).toEqual([]);
    },
  );

  test('事業用の届出事項は提示しない', () => {
    const ctx = makeCtx();
    ctx.filingNotices = { business: realEstateNotices };
    expect(noticeRows(ctx)).toEqual([]);
  });
});

describe('buildXtx2026（届出事項を様式へ書く）', () => {
  const businessNotices: XtxFilingNotices = {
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
        currentAdoptedYear: 2015,
        memo: '備考あり',
      },
      {
        kind: 'notice',
        assetType: 'depreciable',
        businessOrAssetType: '飲食業',
        assetClass: '機械装置',
        newMethod: '定額法',
      },
    ],
  };
  const realEstateNotices: XtxFilingNotices = {
    closureDate: '2026-09-30',
    methodApplications: [
      {
        kind: 'notice',
        assetType: 'securities',
        businessOrAssetType: '賃貸業',
        assetClass: '上場株式',
        newMethod: '移動平均法',
      },
      {
        kind: 'notice',
        assetType: 'inventory',
        businessOrAssetType: '賃貸業',
        assetClass: '販売用不動産',
        newMethod: '個別法',
      },
    ],
  };
  const forms = [
    {
      filingType: 'white',
      business: {
        page1: 'KOA110-1',
        page2: 'KOA110-2',
        head: 'AIS000',
        block: 'AIT00000',
        item: 'AIT000',
      },
      realEstate: {
        page1: 'KOA130-1',
        page2: 'KOA130-2',
        head: 'AKS000',
        block: 'AKT00000',
        item: 'AKT000',
      },
    },
    {
      filingType: 'blue',
      business: {
        page1: 'KOA210-1',
        page2: 'KOA210-4',
        head: 'AMJ000',
        block: 'AMM00000',
        item: 'AMM000',
      },
      realEstate: {
        page1: 'KOA220-1',
        page2: 'KOA220-4',
        head: 'ANI000',
        block: 'ANG00700',
        item: 'ANG007',
      },
    },
  ] as const;
  type FormTags = { page1: string; page2: string; head: string; block: string; item: string };

  function withRealEstateForm(filingType: 'white' | 'blue', notices: XtxContext['filingNotices']) {
    const ctx = makeCtx();
    ctx.filingType = filingType;
    ctx.aoiroDeductionKind = filingType === 'blue' ? 'electronic' : 'none';
    ctx.realEstatePl = {
      year: 2026,
      revenue: [],
      expense: [],
      totalRevenue: '0',
      totalExpense: '0',
      netIncome: '0',
      entryCount: 0,
    };
    ctx.personalDeductions = withRealEstate({ businessScale: false });
    if (notices) {
      ctx.filingNotices = notices;
    }
    return ctx;
  }

  function pageOf(xml: string, id: string): string {
    const page = new RegExp(`<${id} page="\\d+">[\\s\\S]*?</${id}>`).exec(xml);
    expect(page, `${id} not found`).not.toBeNull();
    return page![0];
  }

  function blocksOf(xml: string, tag: string): string[] {
    return xml.match(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'g')) ?? [];
  }

  function detailTexts(
    item: string,
    kind: number,
    assetType: number,
    texts: [string, string, string],
  ): string[] {
    return [
      `<${item}10><kubun_CD>${kind}</kubun_CD></${item}10>`,
      `<${item}20><kubun_CD>${assetType}</kubun_CD></${item}20>`,
      ...[30, 40, 50].map((n, i) => `<${item}${n}>${texts[i]}</${item}${n}>`),
    ];
  }

  function expectNotices(
    xml: string,
    tags: FormTags,
    closureDay: string,
    expectedDetails: string[][],
  ): string {
    const page1 = pageOf(xml, tags.page1);
    expect(page1).toContain(`<${tags.head}10><kubun_CD>1</kubun_CD></${tags.head}10>`);
    expect(page1).toContain(`<${tags.head}20>${closureDay}</${tags.head}20>`);
    const details = blocksOf(pageOf(xml, tags.page2), tags.block);
    expect(details).toHaveLength(expectedDetails.length);
    expectedDetails.forEach((texts, i) => {
      for (const text of texts) {
        expect(details[i], text).toContain(text);
      }
    });
    return page1;
  }

  const businessClosure =
    '<gen:era>5</gen:era><gen:yy>8</gen:yy><gen:mm>6</gen:mm><gen:dd>30</gen:dd>';
  const realEstateClosure =
    '<gen:era>5</gen:era><gen:yy>8</gen:yy><gen:mm>9</gen:mm><gen:dd>30</gen:dd>';

  test.each(forms)('事業用と不動産用の届出事項を各様式の欄へ書く（$filingType）', (form) => {
    const xml = buildXtx2026(
      withRealEstateForm(form.filingType, {
        business: businessNotices,
        realEstate: realEstateNotices,
      }),
    );
    const b = form.business;
    const bPage1 = expectNotices(xml, b, businessClosure, [
      detailTexts(b.item, 2, 1, ['飲食業', '食材', '最終仕入原価法']),
      detailTexts(b.item, 1, 4, ['飲食業', '機械装置', '定額法']),
    ]);
    expect(bPage1).toContain(
      `<${b.head}30><kubun_CD>1</kubun_CD></${b.head}30><${b.head}40><gen:era>5</gen:era><gen:yy>9</gen:yy></${b.head}40>`,
    );
    const bPage2 = pageOf(xml, b.page2);
    const bDetails = blocksOf(bPage2, b.block);
    expect(bDetails[0]).toContain(
      `<${b.item}60><${b.item}70>総平均法</${b.item}70><${b.item}80><gen:era>4</gen:era><gen:yy>27</gen:yy></${b.item}80></${b.item}60>`,
    );
    expect(bDetails[0]).toContain(`<${b.item}90>備考あり</${b.item}90>`);
    const numbers = blocksOf(bPage1, `${b.head}50`).map((n) => /<kubun_CD>(\d)</.exec(n)![1]);
    expect(numbers).toEqual(['4', '5']);

    const r = form.realEstate;
    const rPage1 = expectNotices(xml, r, realEstateClosure, [
      detailTexts(r.item, 1, 2, ['賃貸業', '上場株式', '移動平均法']),
      detailTexts(r.item, 1, 1, ['賃貸業', '販売用不動産', '個別法']),
    ]);
    expect(rPage1).not.toContain(`<${r.head}30>`);
    expect(blocksOf(rPage1, `${r.head}50`).map((n) => /<kubun_CD>(\d)</.exec(n)![1])).toEqual([
      '1',
      '2',
    ]);
  });

  test.each(forms)('出さない様式の届出事項は書かない（$filingType）', (form) => {
    const ctx = makeCtx();
    ctx.filingType = form.filingType;
    ctx.aoiroDeductionKind = form.filingType === 'blue' ? 'electronic' : 'none';
    ctx.filingNotices = { realEstate: realEstateNotices };
    const xml = buildXtx2026(ctx);
    expect(xml).not.toContain(`<${form.realEstate.head}10>`);
    expect(xml).not.toContain(`<${form.realEstate.block}>`);
    expect(xml).not.toContain('賃貸業');
  });

  test.each(forms)('届出事項が無いときは出力が変わらない（$filingType）', (form) => {
    // 作成日は実時計から入るので、2 回の呼び出しの間に日付が変わらないよう固定する
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-01-04T12:00:00Z'));
      const without = buildXtx2026(withRealEstateForm(form.filingType, undefined));
      expect(buildXtx2026(withRealEstateForm(form.filingType, {}))).toBe(without);
      expect(
        buildXtx2026(
          withRealEstateForm(form.filingType, {
            business: { methodApplications: [] },
            realEstate: { methodApplications: [] },
          }),
        ),
      ).toBe(without);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('上限を超えたとき', () => {
    const apps: XtxMethodApplication[] = [
      ['inventory', 'notice', 'ア'],
      ['securities', 'notice', 'イ'],
      ['crypto', 'notice', 'ウ'],
      ['depreciable', 'notice', 'エ'],
      ['inventory', 'change', 'オ'],
    ].map(([assetType, kind, assetClass]) => ({
      kind: kind as XtxMethodApplication['kind'],
      assetType: assetType as XtxMethodApplication['assetType'],
      businessOrAssetType: '事業',
      assetClass: assetClass!,
      newMethod: '方法',
    }));

    test.each(forms)('番号は4件・明細は3件だけ書き、残りを提示行にする（$filingType）', (form) => {
      const ctx = withRealEstateForm(form.filingType, {
        business: { methodApplications: apps },
        realEstate: { methodApplications: apps },
      });
      const xml = buildXtx2026(ctx);
      for (const f of [form.business, form.realEstate]) {
        expect(blocksOf(pageOf(xml, f.page1), `${f.head}50`)).toHaveLength(4);
        expect(blocksOf(pageOf(xml, f.page2), f.block)).toHaveLength(3);
      }
      const rows = xtxDetailOverflow(ctx).filter((r) => r.section === 'filingNotice');
      const forEach = (formId: string) => [
        { formId, section: 'filingNotice', label: '棚卸資産の評価方法の変更承認申請' },
        { formId, section: 'filingNotice', label: 'エ' },
        { formId, section: 'filingNotice', label: 'オ' },
      ];
      expect(rows).toEqual([
        ...forEach(form.filingType === 'white' ? 'KOA110' : 'KOA210'),
        ...forEach(form.filingType === 'white' ? 'KOA130' : 'KOA220'),
      ]);
    });
  });

  test.each(forms)('文字数が上限を超えると例外を投げる（$filingType）', (form) => {
    const tooLong: XtxFilingNotices = {
      methodApplications: [
        {
          kind: 'notice',
          assetType: 'inventory',
          businessOrAssetType: 'あ'.repeat(21),
          assetClass: '区分',
          newMethod: '方法',
        },
      ],
    };
    expect(() => buildXtx2026(withRealEstateForm(form.filingType, { business: tooLong }))).toThrow(
      XtxFilingNoticeTextTooLongError,
    );
    expect(() =>
      buildXtx2026(withRealEstateForm(form.filingType, { realEstate: tooLong })),
    ).toThrow(XtxFilingNoticeTextTooLongError);
  });
});
