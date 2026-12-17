import { describe, expect, test } from 'vitest';
import { readSample } from '../fixtures/_read';
import { BUILTIN_DEFINITIONS, PARSERS } from '../index';
import { validateParserDefinition } from './validate';

const KNOWN_NAMES = [
  'aupay-card',
  'jcb-card',
  'life-card',
  'mufg-card',
  'mufg',
  'paypay-card',
  'paypay',
  'rakuten-card',
  'saison-card',
  'sbi-shinsei',
  'smbc-card',
  'smbc',
  'view-card',
];

describe('組み込み形式の定義', () => {
  test('組み込みの 13 形式ちょうどの定義がある', () => {
    expect([...BUILTIN_DEFINITIONS.keys()].sort()).toEqual([...KNOWN_NAMES].sort());
  });

  test.each(KNOWN_NAMES)('%s の定義は検証を通り、検証後も同じ内容', (name) => {
    const def = BUILTIN_DEFINITIONS.get(name);
    const r = validateParserDefinition(def);
    expect(r.ok ? [] : r.problems).toEqual([]);
    expect(r.ok && r.definition).toStrictEqual(def);
  });

  test.each(KNOWN_NAMES)('%s の parser は定義の表示名・科目・文字コードを使う', (name) => {
    const def = BUILTIN_DEFINITIONS.get(name)!;
    const parser = PARSERS.find((p) => p.name === name)!;
    expect(parser.displayName).toBe(def.displayName);
    expect(parser.accountCode).toBe(def.accountCode);
    expect(parser.encoding).toBe(def.encoding);
  });

  test.each(KNOWN_NAMES)('%s は自分の見本 CSV で、列名で指定した列を欠かさない', (name) => {
    const parser = PARSERS.find((p) => p.name === name)!;
    const path =
      name === 'aupay-card'
        ? 'src/parsers/aupay-card/aupay-card-sample.csv'
        : `src/parsers/fixtures/${name}-sample.csv`;
    const text = readSample(path, parser.encoding);
    const report = parser.parseWithReport!(text);
    expect(report.transactions.length).toBeGreaterThan(0);
    expect(report.transactions).toEqual(parser.parse(text));
    expect(report.missingColumns).toEqual([]);
  });

  test('組み込みの名前は custom- で始まらず、: を含まない', () => {
    for (const name of BUILTIN_DEFINITIONS.keys()) {
      expect(name.startsWith('custom-')).toBe(false);
      expect(name.includes(':')).toBe(false);
    }
  });
});
