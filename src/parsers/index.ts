import type { CsvParser } from './types';
import type { ParserDefinition } from './_declarative/types';

export type { CsvParser, ParsedTransaction, ParserEncoding } from './types';
// Auto-discovery：./xxx.ts または ./xxx/xxx.ts の default export（CsvParser）と DEFINITION を全件収集する。
// 新しい parser を追加するには：
//   1. src/parsers/my-bank.ts（フラット）または src/parsers/my-bank/my-bank.ts（フォルダ、サンプルCSV同梱）を作成し、
//      `export const DEFINITION = { ... } satisfies ParserDefinition;` と
//      `export default definitionParser('my-bank', DEFINITION);` を書く（_template.example.ts を参照）
//   2. テスト + サンプルCSVを追加
//   3. PR を投げる
// _ で始まるファイル・フォルダ（_template・_declarative など）は除外される。
const modules = import.meta.glob<{ default: CsvParser; DEFINITION?: ParserDefinition }>(
  [
    './**/*.ts',
    '!./_*/**',
    '!./**/_*.ts',
    '!./**/*.test.ts',
    '!./index.ts',
    '!./types.ts',
    '!./_helpers.ts',
  ],
  { eager: true },
);

function isCsvParser(obj: unknown): obj is CsvParser {
  if (!obj || typeof obj !== 'object') {
    return false;
  }
  const p = obj as Partial<CsvParser>;
  return (
    typeof p.name === 'string' &&
    typeof p.displayName === 'string' &&
    typeof p.accountCode === 'string' &&
    (p.encoding === 'utf-8' || p.encoding === 'shift_jis') &&
    typeof p.parse === 'function'
  );
}

const discovered: CsvParser[] = [];
const definitions = new Map<string, ParserDefinition>();
for (const [path, mod] of Object.entries(modules)) {
  const candidate = mod.default;
  if (isCsvParser(candidate)) {
    discovered.push(candidate);
    if (mod.DEFINITION) {
      definitions.set(candidate.name, mod.DEFINITION);
    }
  } else {
    // 開発時に型ミスマッチをすぐ気付けるよう警告（型定義違反の parser を放置しない）
    if (typeof console !== 'undefined') {
      console.warn(`[parsers] ${path}: default export が CsvParser 形式ではありません`);
    }
  }
}
// 銀行 → カード → 電子マネーの順で並べる。同種は displayName 50 音順
const KIND_ORDER: Record<string, number> = {
  '1110': 0,
  '1120': 0,
  '1130': 0,
  '1140': 0, // 預金
  '2120': 1, // 未払金（カード）
};

export const PARSERS: readonly CsvParser[] = discovered.sort((a, b) => {
  const ka = KIND_ORDER[a.accountCode] ?? 9;
  const kb = KIND_ORDER[b.accountCode] ?? 9;
  if (ka !== kb) {
    return ka - kb;
  }
  return a.displayName.localeCompare(b.displayName, 'ja');
});
// 組み込み形式の定義（parser 名 → DEFINITION）。利用者が編集するときの元になる。
export const BUILTIN_DEFINITIONS: ReadonlyMap<string, ParserDefinition> = definitions;

export function findParser(name: string): CsvParser | undefined {
  return PARSERS.find((p) => p.name === name);
}
