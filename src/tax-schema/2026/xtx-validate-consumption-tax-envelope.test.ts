// 消費税 .xtx の「エンベロープ全体」を実 W3C XSD で検証するテスト。
//
// xtx-validate-consumption-tax.test.ts は様式（SHA020/SHB070等）の参照側フラグメントを
// 個別に検証するのみで、手続（RSH0010/RSH0030）の CONTENTS がその様式を実際に
// 許可しているかは検証していなかった。2026-07-05、実機での取込で
// 「不明な要素 'SHA020'」エラーが発生し発覚：RSH0010（一般・個人）の CONTENTS 型は
// SHA010 系統の xsd:group のみを許可し、SHA020 系統は許可しない
// （SHA020 系統は RSH0030＝簡易課税・個人が正しい）。
//
// 本テストは手続の xsd（RSH0010・RSH0030 の 232／261）が公開しているグローバル要素 <DATA> に
// 対して、buildTwoWariXtx 等が実際に組み立てた完全な .xtx 文字列をそのまま
// xmllint 検証する。ValidationRoot ラッパは不要（DATA 自体が public element のため）。
/// <reference types="node" />
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { buildGeneralXtx, buildSimplifiedXtx, buildTwoWariXtx } from './xtx-consumption-tax';
import { D } from '../../lib/decimal';

const HERE = dirname(fileURLToPath(import.meta.url));
const SPEC_DIR = resolve(HERE, '../../../docs/xtx-spec/shohi');

function xmllintAvailable(): boolean {
  const r = spawnSync('xmllint', ['--version']);
  return r.error === undefined && r.status === 0;
}

function runXmllint(schemaPath: string, xml: string): SpawnSyncReturns<string> {
  const dir = mkdtempSync(join(tmpdir(), 'aoiko-xtx-envelope-'));
  try {
    const xmlPath = join(dir, 'doc.xml');
    writeFileSync(xmlPath, xml, 'utf8');
    return spawnSync('xmllint', ['--noout', '--schema', schemaPath, xmlPath], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function validateAgainstSchema(schemaFile: string, xml: string): { ok: boolean; out: string } {
  const r = runXmllint(join(SPEC_DIR, schemaFile), xml);
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const hasXmllint = xmllintAvailable();
const maybe = hasXmllint ? test : test.skip;

const filer = {
  riyoshaId: '1234567890123456',
  name: '青井 太郎',
  zip: '1800001',
  address: '東京都武蔵野市〇〇1-2-3',
  zeimushoCode: '01101',
  zeimushoName: '麹町',
};
// 課税売上割合100%（免税・非課税売上なし）を前提とするテスト用の既定値
function zeroExtras() {
  return {
    exportExemptSalesBase: D('0'),
    nonTaxableSalesBase: D('0'),
    inputCommon10: D('0'),
    inputCommon8: D('0'),
    inputNonTaxableOnly10: D('0'),
    inputNonTaxableOnly8: D('0'),
    importTax10: D('0'),
    importTax8: D('0'),
    reverseChargeBase: D('0'),
    reverseChargeTax: D('0'),
    reverseChargeCommonTax: D('0'),
    reverseChargeNonTaxableOnlyTax: D('0'),
    attributionMethod: 'proportional' as const,
    ...badDebtZeroExtras(),
  };
}
// 貸倒れ・貸倒回収なしを前提とするテスト用の既定値（mapTwoWari/mapSimplified 共通）
function badDebtZeroExtras() {
  return {
    badDebtTax10: D('0'),
    badDebtTax8: D('0'),
    badDebtRecoveryTax10: D('0'),
    badDebtRecoveryTax8: D('0'),
  };
}

describe('消費税 .xtx エンベロープ全体の実 XSD 検証（手続レベル、xmllint）', () => {
  if (!hasXmllint) {
    test('xmllint が無いため省略（CI は libxml2-utils 導入で強制）', () => {
      expect(hasXmllint).toBe(false);
    });
  }

  maybe('buildTwoWariXtx（手続 RSH0030）のエンベロープ全体が公式 xsd に適合する', () => {
    const xml = buildTwoWariXtx({
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      filer,
      taxableBase10: D('6008481'),
      taxableBase8: D('0'),
      ...badDebtZeroExtras(),
    });
    const { ok, out } = validateAgainstSchema('RSH0030-232.xsd', xml);
    expect(out).not.toContain('Schemas parser error');
    expect(ok, out).toBe(true);
  });

  maybe('buildSimplifiedXtx（手続 RSH0030）のエンベロープ全体が公式 xsd に適合する', () => {
    const xml = buildSimplifiedXtx({
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      filer,
      taxableBase10: D('2000000'),
      taxableBase8: D('0'),
      category: 5,
      deemedInputRate: 0.5,
      ...badDebtZeroExtras(),
    });
    const { ok, out } = validateAgainstSchema('RSH0030-232.xsd', xml);
    expect(out).not.toContain('Schemas parser error');
    expect(ok, out).toBe(true);
  });

  maybe('buildGeneralXtx（手続 RSH0010）のエンベロープ全体が公式 xsd に適合する', () => {
    const xml = buildGeneralXtx({
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      filer,
      taxableBase10: D('3000000'),
      taxableBase8: D('0'),
      input10: D('100000'),
      input8: D('0'),
      ...zeroExtras(),
    });
    const { ok, out } = validateAgainstSchema('RSH0010-232.xsd', xml);
    expect(out).not.toContain('Schemas parser error');
    expect(ok, out).toBe(true);
  });
  // 逆検証：SHA020 系統を RSH0010（一般・個人）に流し込むと拒否されることを確認する。
  // 今回の実機不具合（procedure_CD の取り違え）を二度と作り込まないための回帰テスト。
  maybe('buildTwoWariXtx を誤って RSH0010 の xsd で検証すると失敗する（回帰確認）', () => {
    const xml = buildTwoWariXtx({
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      filer,
      taxableBase10: D('6008481'),
      taxableBase8: D('0'),
      ...badDebtZeroExtras(),
    });
    const wrongXml = xml.replace(/RSH0030/g, 'RSH0010');
    const { ok } = validateAgainstSchema('RSH0010-232.xsd', wrongXml);
    expect(ok).toBe(false);
  });

  test('手続 VR は 23.2.0（RSH0010・RSH0030 とも）', () => {
    const twoWari = buildTwoWariXtx({
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      filer,
      taxableBase10: D('6008481'),
      taxableBase8: D('0'),
      ...badDebtZeroExtras(),
    });
    const general = buildGeneralXtx({
      year: 2026,
      businessName: 'aoikoウェブ事務所',
      filer,
      taxableBase10: D('3000000'),
      taxableBase8: D('0'),
      input10: D('100000'),
      input8: D('0'),
      ...zeroExtras(),
    });
    expect(twoWari).toContain('<RSH0030 VR="23.2.0" id="RSH0030">');
    expect(general).toContain('<RSH0010 VR="23.2.0" id="RSH0010">');
    expect(twoWari).not.toContain('26.0.0');
    expect(general).not.toContain('26.0.0');
  });

  describe.each([
    ['2027 年 1〜3 月', { start: '2027-01-01', end: '2027-03-31' }],
    ['2027 年 3 月の 1 か月', { start: '2027-03-01', end: '2027-03-31' }],
  ])('中間申告の対象期間が %s', (_label, interimPeriod) => {
    const ctx = { year: 2027, businessName: 'aoikoウェブ事務所', filer, interimPeriod };
    const cases: [string, string, () => string][] = [
      [
        '一般課税',
        'RSH0010',
        () =>
          buildGeneralXtx({
            ...ctx,
            taxableBase10: D('3000000'),
            taxableBase8: D('0'),
            input10: D('100000'),
            input8: D('0'),
            ...zeroExtras(),
          }),
      ],
      [
        '簡易課税',
        'RSH0030',
        () =>
          buildSimplifiedXtx({
            ...ctx,
            taxableBase10: D('2000000'),
            taxableBase8: D('0'),
            category: 5,
            deemedInputRate: 0.5,
            ...badDebtZeroExtras(),
          }),
      ],
      [
        '簡易課税（第四種の兼業）',
        'RSH0030',
        () =>
          buildSimplifiedXtx({
            ...ctx,
            taxableBase10: D('10100000'),
            taxableBase8: D('0'),
            category: 1,
            deemedInputRate: 0.9,
            markedTransferBase10: D('100000'),
            markedTransferBase8: D('0'),
            ...badDebtZeroExtras(),
          }),
      ],
    ];

    for (const [method, procedure, build] of cases) {
      maybe(`${method}は ${procedure}-261.xsd に適合し、232 の xsd には適合しない`, () => {
        const xml = build();
        const current = validateAgainstSchema(`${procedure}-261.xsd`, xml);
        expect(current.out).not.toContain('Schemas parser error');
        expect(current.ok, current.out).toBe(true);
        const old = validateAgainstSchema(`${procedure}-232.xsd`, xml);
        expect(old.out).not.toContain('Schemas parser error');
        expect(old.out).toContain("'26.1.0'");
        expect(old.ok).toBe(false);
      });
    }
  });
});
