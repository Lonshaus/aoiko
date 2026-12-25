import { describe, expect, test } from 'vitest';
import { m } from '../../paraglide/messages';
import { BUILTIN_DEFINITIONS } from '../../parsers';
import type { DefinitionProblem, ParserDefinition } from '../../parsers/_declarative/types';
import {
  DEFINITION_LIMITS as L,
  validateParserDefinition,
} from '../../parsers/_declarative/validate';
import { buildCsvFormatsFile, checkCsvFormatsFile } from '../../domain/csv-formats-file';
import { invalidEntryText, problemFieldLabel } from './problem-field-label';

const PLACEHOLDER = '{value}';
// 検証が返し得るパス（添字は [] に畳む）。unknown_key の場所は利用者のファイルの文字なので含めない。
const VALIDATOR_PATTERNS = [
  'schemaVersion',
  'displayName',
  'accountCode',
  'encoding',
  'header',
  'header.mode',
  'header.requiredColumns',
  'header.requiredColumns[]',
  'header.columnNames',
  'header.columnNames[]',
  'header.minColumns',
  'header.firstRowMustNotBeDate',
  'emptyValues',
  'emptyValues[]',
  'date',
  'rowFilter',
  'description',
  'description[]',
  'amount',
  'amount.mode',
  'amount.sources',
  'amount.sources[]',
  'amount.sources[].column',
  'amount.sources[].defaultSide',
  'amount.outColumn',
  'amount.inColumn',
  'amount.precedence',
  'amount.inOnlyWhen',
  'amount.inOnlyWhen.column',
  'amount.inOnlyWhen.containsAny',
  'amount.inOnlyWhen.containsAny[]',
  'balance',
  'memo',
  'memo.parts',
  'memo.parts[]',
  'memo.parts[].column',
  'memo.parts[].exclude',
  'memo.parts[].exclude[]',
  'memo.parts[].template',
  'memo.separator',
];

const FIRST_ROW: ParserDefinition = {
  schemaVersion: 1,
  displayName: '見本',
  accountCode: '1130',
  encoding: 'utf-8',
  header: { mode: 'search', requiredColumns: ['日付', '内容', '金額', '払戻'] },
  emptyValues: ['-'],
  date: '日付',
  rowFilter: 'dateLike',
  description: ['内容', '備考'],
  amount: {
    mode: 'signed',
    sources: [
      { column: '金額', defaultSide: 'credit' },
      { column: '払戻', defaultSide: 'debit' },
    ],
  },
  balance: '残高',
  memo: {
    parts: [{ column: '備考', exclude: ['なし'], template: `（${PLACEHOLDER}）` }],
    separator: ' / ',
  },
};

const POSITIONAL: ParserDefinition = {
  schemaVersion: 1,
  displayName: '位置',
  accountCode: '1130',
  encoding: 'shift_jis',
  header: {
    mode: 'none',
    columnNames: ['日', '店', '出', '入', '区分'],
    minColumns: 3,
    firstRowMustNotBeDate: true,
  },
  emptyValues: [],
  date: 0,
  rowFilter: 'dateNotEmpty',
  description: [1],
  amount: {
    mode: 'split',
    outColumn: 2,
    inColumn: 3,
    precedence: 'exclusive',
    inOnlyWhen: { column: 4, containsAny: ['入金'] },
  },
  memo: { parts: [], separator: '' },
};

function rewriteVariants(): unknown[] {
  return [
    null,
    1,
    -1,
    0.5,
    99999,
    'x',
    '',
    ' ',
    'a'.repeat(L.templateMax + 1),
    '‮',
    '​',
    true,
    [],
    {},
    Array.from({ length: 300 }, () => 'x'),
  ];
}
// 定義の木のすべての場所を書き換え・削除・未知のキー追加・getter 化して、検証が返すパスを集める。
function collectPaths(base: ParserDefinition): DefinitionProblem[] {
  const found: DefinitionProblem[] = [];
  const record = (input: unknown) => {
    const result = validateParserDefinition(input);
    if (!result.ok) {
      found.push(...result.problems);
    }
  };
  const visit = (node: unknown, trail: (string | number)[]) => {
    const edit = (replace: (copy: ParserDefinition, parent: Record<string, unknown>) => void) => {
      const copy = structuredClone(base);
      let parent: unknown = copy;
      for (const key of trail.slice(0, -1)) {
        parent = (parent as Record<string | number, unknown>)[key];
      }
      replace(copy, parent as Record<string, unknown>);
      record(copy);
    };
    if (trail.length > 0) {
      const last = trail[trail.length - 1] as string;
      for (const v of rewriteVariants()) {
        edit((_, parent) => {
          parent[last] = v;
        });
      }
      edit((_, parent) => {
        delete parent[last];
      });
      edit((_, parent) => {
        Object.defineProperty(parent, last, { get: () => node, enumerable: true });
      });
    }
    if (typeof node === 'object' && node !== null) {
      for (const key of Object.keys(node)) {
        visit((node as Record<string, unknown>)[key], [...trail, key]);
      }
      if (!Array.isArray(node)) {
        const copy = structuredClone(base);
        let target: unknown = copy;
        for (const key of trail) {
          target = (target as Record<string | number, unknown>)[key];
        }
        (target as Record<string, unknown>).futureKey = 1;
        record(copy);
      }
    }
  };
  visit(base, []);
  return found;
}

const normalized = (path: string) => path.replace(/\[\d+\]/g, '[]');

describe('検証が返し得るすべてのパス', () => {
  const found = [...collectPaths(FIRST_ROW), ...collectPaths(POSITIONAL)];
  const known = found.filter((p) => p.code !== 'unknown_key');

  test('検証が返したパスは、すべて欄の見出しに直せる', () => {
    expect(known.length).toBeGreaterThan(100);
    const unlabeled = known.filter((p) => problemFieldLabel(p.path) === null);
    expect(unlabeled).toEqual([]);
  });

  test('欄の見出しに補足の括弧や {value} は入らない', () => {
    for (const p of known) {
      const label = problemFieldLabel(p.path)!;
      expect(label, p.path).not.toMatch(/[（(){}]/);
    }
    for (const pattern of VALIDATOR_PATTERNS) {
      const label = problemFieldLabel(pattern.replace(/\[\]/g, '[0]'))!;
      expect(label, pattern).not.toMatch(/[（(){}]/);
    }
  });

  test('返し得るパスの一覧と、見出しの表が過不足なく一致する', () => {
    const emitted = [...new Set(known.map((p) => normalized(p.path)))].sort();
    expect(emitted).toEqual([...VALIDATOR_PATTERNS].sort());
  });

  test('表の各パスが検証の返す形のまま見出しになる', () => {
    for (const pattern of VALIDATOR_PATTERNS) {
      const path = pattern.replace(/\[\]/g, '[0]');
      expect(problemFieldLabel(path), path).not.toBeNull();
    }
  });

  test('未知のキーの場所は見出しにせず、利用者の文字を出さない', () => {
    const unknown = found.filter((p) => p.code === 'unknown_key');
    expect(unknown.length).toBeGreaterThan(0);
    for (const p of unknown) {
      expect(invalidEntryText(2, p)).toBe(m.csv_formats_import_invalid_entry_shape({ index: 2 }));
      expect(invalidEntryText(2, p)).not.toContain('futureKey');
    }
  });
});

describe('見出しの形', () => {
  test('フォームと同じ見出しを使う', () => {
    expect(problemFieldLabel('displayName')).toBe(m.csv_format_field_display_name());
    expect(problemFieldLabel('amount.outColumn')).toBe(m.csv_formats_import_field_out_column());
    expect(problemFieldLabel('amount.inOnlyWhen.column')).toBe(
      m.csv_format_field_in_only_when_column(),
    );
    expect(problemFieldLabel('balance')).toBe(m.csv_formats_import_field_balance());
  });

  test('一覧の項目は 1 から数えた番号を付ける', () => {
    const label = m.csv_formats_import_field_description();
    expect(problemFieldLabel('description[0]')).toBe(
      m.csv_formats_import_field_item({ label, n: 1 }),
    );
    expect(problemFieldLabel('description[11]')).toBe(
      m.csv_formats_import_field_item({ label, n: 12 }),
    );
  });

  test('メモの行は何番目のメモかを先頭に付ける', () => {
    expect(problemFieldLabel('memo.parts[1].template')).toBe(
      `${m.csv_format_memo_part({ n: 2 })} / ${m.csv_formats_import_field_memo_template()}`,
    );
    expect(problemFieldLabel('memo.parts[0].exclude[2]')).toBe(
      `${m.csv_format_memo_part({ n: 1 })} / ${m.csv_formats_import_field_item({ label: m.csv_format_field_memo_exclude(), n: 3 })}`,
    );
  });

  test('補足の付いた見出しは短い名前で出す（ja）', () => {
    expect(problemFieldLabel('memo.parts[1].template')).toBe('メモ 2 / 書式');
    expect(problemFieldLabel('description[1]')).toBe('摘要の列の 2 番目');
    expect(problemFieldLabel('amount.sources[0].column')).toBe('金額の列の 1 番目');
    expect(problemFieldLabel('amount.outColumn')).toBe('出金の列');
    expect(problemFieldLabel('amount.inColumn')).toBe('入金の列');
    expect(problemFieldLabel('balance')).toBe('残高の列');
    expect(problemFieldLabel('header.columnNames[2]')).toBe('列の名前の 3 番目');
  });

  test('金額の列の行は何番目かを付ける', () => {
    const label = m.csv_formats_import_field_sources();
    expect(problemFieldLabel('amount.sources[1].column')).toBe(
      m.csv_formats_import_field_item({ label, n: 2 }),
    );
    expect(problemFieldLabel('amount.sources[0].defaultSide')).toBe(
      `${m.csv_formats_import_field_item({ label, n: 1 })} / ${m.csv_format_field_default_side()}`,
    );
  });

  test('組み込み形式の名前とバージョンの見出しは専用', () => {
    expect(problemFieldLabel('builtinName')).toBe(m.csv_formats_import_field_builtin_name());
    expect(problemFieldLabel('schemaVersion')).toBe(m.csv_formats_import_field_schema_version());
  });

  test('表に無いパスと紛らわしい文字列は null', () => {
    for (const path of [
      '',
      'foo',
      'foo.bar',
      'header.foo',
      'memo.parts[a].column',
      'memo.parts[0]x',
      '__proto__',
      'constructor',
      'toString',
      'description[]',
      'description[-1]',
    ]) {
      expect(problemFieldLabel(path), path).toBeNull();
    }
  });
});

describe('JSON 読み込みの文', () => {
  function entryText(mutate: (def: Record<string, any>) => void, builtinName?: string): string {
    const def = structuredClone(BUILTIN_DEFINITIONS.get('paypay')!) as unknown as Record<
      string,
      any
    >;
    mutate(def);
    const file = JSON.parse(
      buildCsvFormatsFile([
        { definition: structuredClone(BUILTIN_DEFINITIONS.get('paypay')!) },
        { definition: def as unknown as ParserDefinition, ...(builtinName ? { builtinName } : {}) },
      ]),
    );
    const result = checkCsvFormatsFile(file);
    if (result.ok || result.problem.code !== 'invalid_entry') {
      throw new Error('invalid_entry になっていない');
    }
    return invalidEntryText(result.problem.index + 1, result.problem.problems[0]);
  }

  test('表示名：欄の見出しと理由を出し、キーの名前は出さない', () => {
    const text = entryText((d) => {
      d.displayName = '';
    });
    expect(text).toBe(
      m.csv_formats_import_invalid_entry({
        index: 2,
        field: m.csv_format_field_display_name(),
        reason: m.csv_format_problem_length({ min: 1, max: L.displayNameMax }),
      }),
    );
    expect(text).not.toContain('displayName');
  });

  test('金額の出金の列', () => {
    const text = entryText((d) => {
      d.amount = {
        mode: 'split',
        outColumn: '',
        inColumn: '入金',
        precedence: 'exclusive',
      };
      d.header = { mode: 'firstRow', requiredColumns: ['日付', '入金'] };
      d.date = '日付';
      d.description = ['入金'];
    });
    expect(text).toContain(`「${m.csv_formats_import_field_out_column()}」`);
    expect(text).toContain(m.csv_format_problem_length({ min: 1, max: L.textMax }));
    expect(text).not.toContain('outColumn');
  });

  test('メモの書式', () => {
    const text = entryText((d) => {
      d.memo = {
        parts: [{ column: '取引内容', exclude: [], template: 'プレースホルダーなし' }],
        separator: ' ',
      };
    });
    expect(text).toContain(m.csv_formats_import_field_memo_template());
    expect(text).toContain(m.csv_format_problem_template({ placeholder: PLACEHOLDER }));
    expect(text).not.toContain('memo.parts');
  });

  test('項目が無いときは「この項目がありません」', () => {
    const text = entryText((d) => {
      delete d.rowFilter;
    });
    expect(text).toContain(`「${m.csv_format_field_row_filter()}」`);
    expect(text).toContain(m.csv_formats_import_reason_missing());
  });

  test('builtinName は専用の見出し', () => {
    const result = checkCsvFormatsFile({
      format: 'aoiko-csv-formats',
      version: 1,
      formats: [{ builtinName: 'Bad Name', definition: BUILTIN_DEFINITIONS.get('paypay') }],
    });
    if (result.ok || result.problem.code !== 'invalid_entry') {
      throw new Error('invalid_entry になっていない');
    }
    expect(invalidEntryText(1, result.problem.problems[0])).toContain(
      `「${m.csv_formats_import_field_builtin_name()}」`,
    );
  });

  test('定義でない項目や問題の無い入力は、形が違うという文', () => {
    expect(invalidEntryText(3, { path: '', code: 'invalid_value' })).toBe(
      m.csv_formats_import_invalid_entry_shape({ index: 3 }),
    );
    expect(invalidEntryText(3, undefined)).toBe(
      m.csv_formats_import_invalid_entry_shape({ index: 3 }),
    );
    expect(invalidEntryText(3, { path: 'zzz', code: 'invalid_value' })).toBe(
      m.csv_formats_import_invalid_entry_shape({ index: 3 }),
    );
  });
});
