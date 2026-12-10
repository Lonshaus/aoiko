import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  OUTPUT_FILE,
  SOURCE_URL,
  UNICODE_VERSION,
  encodeEntries,
  generate,
  parseConfusables,
  renderModule,
} from './gen-confusables.js';
import { decodeConfusables } from '../src/lib/confusables';
import { CONFUSABLES_DATA, CONFUSABLES_VERSION } from '../src/lib/confusables-data';

const SAMPLE = [
  '\uFEFF# confusables.txt',
  '# © 2026 Unicode®, Inc.',
  '# For terms of use and license, see https://www.unicode.org/terms_of_use.html',
  '#',
  '# Version: 18.0.0',
  '#',
  '30AB ;\t529B ;\tMA\t# ( カ → 力 ) KATAKANA LETTER KA → CJK UNIFIED IDEOGRAPH-529B\t# ',
  '',
  '0420 ;\t0050 ;\tMA\t# ( Р → P ) CYRILLIC CAPITAL LETTER ER → LATIN CAPITAL LETTER P',
  '00E6 ;\t0061 0065 ;\tMA\t# ( æ → ae ) ; with ; inside the comment',
  '1D400 ;\t0041 ;\tMA\t# ( 𝐀 → A )',
  '# 途中のコメントは見出しに入れない',
].join('\r\n');

describe('parseConfusables', () => {
  it('見出し・バージョン・対応を読む（BOM・CRLF・コメント内の ; を許す）', () => {
    const parsed = parseConfusables(SAMPLE);
    expect(parsed.version).toBe('18.0.0');
    expect(parsed.header).toEqual([
      'confusables.txt',
      '© 2026 Unicode®, Inc.',
      'For terms of use and license, see https://www.unicode.org/terms_of_use.html',
      'Version: 18.0.0',
    ]);
    expect([...parsed.entries]).toEqual([
      [0x30ab, [0x529b]],
      [0x0420, [0x0050]],
      [0x00e6, [0x0061, 0x0065]],
      [0x1d400, [0x0041]],
    ]);
  });

  it.each([
    ['列が足りない', '0041 ;\t0061\t# x'],
    ['種別が MA でない', '0041 ;\t0061 ;\tSL\t# x'],
    ['16 進でない', '00G1 ;\t0061 ;\tMA\t# x'],
    ['範囲外', '110000 ;\t0061 ;\tMA\t# x'],
    ['サロゲート', 'D800 ;\t0061 ;\tMA\t# x'],
    ['同じ文字が 2 回', '0041 ;\t0061 ;\tMA\t# x\n0041 ;\t0062 ;\tMA\t# y'],
  ])('%s行は受け付けない', (_label, body) => {
    expect(() => parseConfusables(`# Version: 18.0.0\n${body}`)).toThrow();
  });

  it('バージョンの行が無い・対応が無いファイルは受け付けない', () => {
    expect(() => parseConfusables('0041 ;\t0061 ;\tMA\t# x')).toThrow();
    expect(() => parseConfusables('# Version: 18.0.0\n#\n')).toThrow();
  });
});

describe('encodeEntries', () => {
  it('src/lib/confusables.ts の読み取り処理で元に戻る', () => {
    const entries = parseConfusables(SAMPLE).entries;
    const decoded = decodeConfusables(encodeEntries(entries));
    expect(decoded.size).toBe(entries.size);
    for (const [source, target] of entries) {
      expect(decoded.get(source)).toBe(String.fromCodePoint(...target));
    }
  });

  it('使う文字は 36 進の数字と区切りだけ', () => {
    expect(encodeEntries(parseConfusables(SAMPLE).entries)).toMatch(/^[0-9a-z:.,]+$/);
  });
});

describe('renderModule', () => {
  it('見出しを著作権表示として残し、バージョンと対応表を書き出す', () => {
    const text = renderModule({
      version: '18.0.0',
      header: ['© 2026 Unicode®, Inc.'],
      data: '1:2',
    });
    expect(text.startsWith('/*!\n')).toBe(true);
    expect(text).toContain(` * © 2026 Unicode®, Inc.\n`);
    expect(text).toContain(SOURCE_URL);
    expect(text).toContain("export const CONFUSABLES_VERSION = '18.0.0';");
    expect(text).toContain("  '1:2';\n");
  });

  it('コメントを閉じる記号を含む見出しは書き出さない', () => {
    expect(() => renderModule({ version: '18.0.0', header: ['a */ b'], data: '1:2' })).toThrow();
  });
});

describe('generate', () => {
  it('固定したハッシュと違うファイルからは生成しない', () => {
    expect(() => generate(new TextEncoder().encode(SAMPLE))).toThrow(/ハッシュ/);
  });
});

describe('同梱した生成物', () => {
  const committed = readFileSync(new URL(`../${OUTPUT_FILE}`, import.meta.url), 'utf-8');

  it('バージョンが固定したバージョンと同じ', () => {
    expect(UNICODE_VERSION).toBe('18.0.0');
    expect(CONFUSABLES_VERSION).toBe(UNICODE_VERSION);
    expect(committed).toContain(` * Version: ${UNICODE_VERSION}\n`);
    expect(SOURCE_URL).toBe(
      `https://www.unicode.org/Public/${UNICODE_VERSION}/security/confusables.txt`,
    );
  });

  it('Unicode の著作権表示を残している', () => {
    expect(committed.startsWith('/*!\n')).toBe(true);
    expect(committed).toContain(' * © 2026 Unicode®, Inc.\n');
    expect(committed).toContain(
      ' * For terms of use and license, see https://www.unicode.org/terms_of_use.html\n',
    );
  });

  it('代表的な対応が入っている', () => {
    const map = decodeConfusables(CONFUSABLES_DATA);
    expect(map.get(0x30ab)).toBe('力');
    expect(map.get(0x4e00)).toBe('ー');
    expect(map.get(0x0420)).toBe('P');
  });
});
