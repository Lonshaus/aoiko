import { hasUnsafeChars } from '../../lib/unsafe-chars';
import type {
  AmountSource,
  ColumnRef,
  DefinitionAmount,
  DefinitionHeader,
  DefinitionMemo,
  DefinitionProblem,
  DefinitionProblemCode,
  InOnlyWhen,
  MemoPart,
  ParserDefinition,
  Side,
} from './types';
// 文字数は UTF-16 のコード単位で数える
export const DEFINITION_LIMITS = {
  displayNameMax: 40,
  accountCodeMax: 10,
  textMax: 100,
  templateMax: 100,
  separatorMax: 10,
  requiredColumnsMax: 20,
  columnsMax: 200,
  emptyValuesMax: 20,
  descriptionMax: 5,
  sourcesMax: 3,
  memoPartsMax: 10,
  excludeMax: 50,
  containsAnyMax: 20,
} as const;

export type DefinitionValidation =
  { ok: true; definition: ParserDefinition } | { ok: false; problems: DefinitionProblem[] };

const L = DEFINITION_LIMITS;
const TOP_KEYS = [
  'schemaVersion',
  'displayName',
  'accountCode',
  'encoding',
  'header',
  'emptyValues',
  'date',
  'rowFilter',
  'description',
  'amount',
  'balance',
  'memo',
];
const TOP_REQUIRED = TOP_KEYS.filter((k) => k !== 'balance');
const NAMED_HEADER_KEYS = ['mode', 'requiredColumns'];
const NONE_HEADER_KEYS = ['mode', 'columnNames', 'minColumns', 'firstRowMustNotBeDate'];
const SIGNED_KEYS = ['mode', 'sources'];
const SPLIT_KEYS = ['mode', 'outColumn', 'inColumn', 'precedence', 'inOnlyWhen'];
const SPLIT_REQUIRED = ['mode', 'outColumn', 'inColumn', 'precedence'];
const PLACEHOLDER = '{value}';
// 表示名・科目コード・列名では、見えない文字と空白に見える文字を弾く。異体字セレクタは絵文字や IVS で使うので許す。
const INVISIBLE_CHAR =
  /[\p{Cf}\p{Zl}\p{Zp}\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\uffa0]/u;
// 空白の判定から INVISIBLE_CHAR が先に弾く U+FEFF・U+2028・U+2029 を除き、同じ文字に 2 つの問題を出さない
const SPACE = '[^\\S\\uFEFF\\u2028\\u2029]';
const BAD_SPACING = new RegExp(`^${SPACE}|${SPACE}$|${SPACE}${SPACE}`, 'u');

type RefKind = { kind: 'name' } | { kind: 'index'; count: number | null } | { kind: 'unknown' };

class Collector {
  readonly problems: DefinitionProblem[] = [];

  add(path: string, code: DefinitionProblemCode): null {
    this.problems.push({ path, code });
    return null;
  }
}

function child(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`;
}

function isPlainObject(v: unknown): v is object {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.getPrototypeOf(v) === Object.prototype
  );
}

function isPlainArray(v: unknown): v is unknown[] {
  return Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype;
}
// 許可したキーの値だけを Map に取り出す。継承したプロパティは見ず、getter は呼ばない。
// 問題があっても取り出せた値は返し、子の検査を続ける（合否は Collector に積んだ問題の有無で決める）。
function readObject(
  c: Collector,
  input: unknown,
  path: string,
  allowed: readonly string[],
  required: readonly string[],
): Map<string, unknown> | null {
  if (!isPlainObject(input)) {
    return c.add(path, 'not_object');
  }
  const values = new Map<string, unknown>();
  const flagged = new Set<string>();
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !allowed.includes(key)) {
      c.add(child(path, String(key)), 'unknown_key');
      continue;
    }
    const d = Object.getOwnPropertyDescriptor(input, key);
    if (!d || !('value' in d)) {
      c.add(child(path, key), 'not_data_property');
      flagged.add(key);
      continue;
    }
    // 任意項目に undefined が入っているのは欠けているのと同じに扱う
    if (d.value !== undefined) {
      values.set(key, d.value);
    }
  }
  for (const key of required) {
    if (!values.has(key) && !flagged.has(key)) {
      c.add(child(path, key), 'missing');
    }
  }
  return values;
}

function readList(
  c: Collector,
  input: unknown,
  path: string,
  min: number,
  max: number,
): unknown[] | null {
  if (!isPlainArray(input)) {
    return c.add(path, 'not_array');
  }
  if (input.length < min || input.length > max) {
    return c.add(path, 'count_out_of_range');
  }
  const out: unknown[] = [];
  for (let i = 0; i < input.length; i++) {
    const d = Object.getOwnPropertyDescriptor(input, i);
    if (d && !('value' in d)) {
      c.add(`${path}[${i}]`, 'not_data_property');
      out.push(undefined);
    } else {
      out.push(d?.value);
    }
  }
  return out;
}

function readText(
  c: Collector,
  input: unknown,
  path: string,
  min: number,
  max: number,
): string | null {
  if (typeof input !== 'string') {
    return c.add(path, 'not_string');
  }
  if (input.length < min || input.length > max) {
    return c.add(path, 'length_out_of_range');
  }
  if (hasUnsafeChars(input)) {
    return c.add(path, 'unsafe_chars');
  }
  return input;
}

function readColumnName(c: Collector, input: unknown, path: string): string | null {
  const t = readText(c, input, path, 1, L.textMax);
  if (t === null) {
    return null;
  }
  if (INVISIBLE_CHAR.test(t)) {
    return c.add(path, 'invisible_char');
  }
  return t;
}

function readTextList(
  c: Collector,
  input: unknown,
  path: string,
  min: number,
  max: number,
  columnNames = false,
): string[] | null {
  const list = readList(c, input, path, min, max);
  if (!list) {
    return null;
  }
  const out: string[] = [];
  let bad = false;
  list.forEach((v, i) => {
    const item = `${path}[${i}]`;
    const t = columnNames ? readColumnName(c, v, item) : readText(c, v, item, 1, L.textMax);
    if (t === null) {
      bad = true;
    } else {
      out.push(t);
    }
  });
  return bad ? null : out;
}

function readEnum<T extends string>(
  c: Collector,
  input: unknown,
  path: string,
  values: readonly T[],
): T | null {
  const found = values.find((v) => v === input);
  return found === undefined ? c.add(path, 'invalid_value') : found;
}

function readInteger(
  c: Collector,
  input: unknown,
  path: string,
  min: number,
  max: number,
): number | null {
  if (typeof input !== 'number' || !Number.isInteger(input)) {
    return c.add(path, 'not_integer');
  }
  if (input < min || input > max) {
    return c.add(path, 'number_out_of_range');
  }
  return input;
}

function readRef(c: Collector, input: unknown, path: string, kind: RefKind): ColumnRef | null {
  if (kind.kind === 'name') {
    if (typeof input !== 'string') {
      return c.add(path, 'column_ref_type');
    }
    return readColumnName(c, input, path);
  }
  if (kind.kind === 'index') {
    if (typeof input !== 'number') {
      return c.add(path, 'column_ref_type');
    }
    if (!Number.isInteger(input)) {
      return c.add(path, 'not_integer');
    }
    if (input < 0 || (kind.count !== null && input >= kind.count)) {
      return c.add(path, 'column_ref_out_of_range');
    }
    return input;
  }
  if (typeof input === 'string') {
    return readColumnName(c, input, path);
  }
  if (typeof input === 'number' && Number.isInteger(input) && input >= 0) {
    return input;
  }
  return c.add(path, 'column_ref_type');
}

function readHeader(
  c: Collector,
  input: unknown,
): { header: DefinitionHeader | null; kind: RefKind } {
  const unknownKind: RefKind = { kind: 'unknown' };
  if (!isPlainObject(input)) {
    c.add('header', 'not_object');
    return { header: null, kind: unknownKind };
  }
  const modeDesc = Object.getOwnPropertyDescriptor(input, 'mode');
  const mode = modeDesc && 'value' in modeDesc ? modeDesc.value : undefined;
  if (mode === 'firstRow' || mode === 'search') {
    const o = readObject(c, input, 'header', NAMED_HEADER_KEYS, NAMED_HEADER_KEYS);
    const required = o
      ? readTextList(
          c,
          o.get('requiredColumns'),
          'header.requiredColumns',
          1,
          L.requiredColumnsMax,
          true,
        )
      : null;
    return {
      header: required ? { mode, requiredColumns: required } : null,
      kind: { kind: 'name' },
    };
  }
  if (mode === 'none') {
    const o = readObject(c, input, 'header', NONE_HEADER_KEYS, NONE_HEADER_KEYS);
    if (!o) {
      return { header: null, kind: { kind: 'index', count: null } };
    }
    const minColumns = readInteger(c, o.get('minColumns'), 'header.minColumns', 1, L.columnsMax);
    const names = readTextList(
      c,
      o.get('columnNames'),
      'header.columnNames',
      minColumns ?? 1,
      L.columnsMax,
      true,
    );
    const flag = o.get('firstRowMustNotBeDate');
    if (typeof flag !== 'boolean') {
      c.add('header.firstRowMustNotBeDate', 'not_boolean');
    }
    const kind: RefKind = { kind: 'index', count: names ? names.length : null };
    if (minColumns === null || names === null || typeof flag !== 'boolean') {
      return { header: null, kind };
    }
    return {
      header: { mode: 'none', columnNames: names, minColumns, firstRowMustNotBeDate: flag },
      kind,
    };
  }
  c.add('header.mode', modeDesc ? 'invalid_value' : 'missing');
  return { header: null, kind: unknownKind };
}

function readAmount(c: Collector, input: unknown, kind: RefKind): DefinitionAmount | null {
  if (!isPlainObject(input)) {
    return c.add('amount', 'not_object');
  }
  const modeDesc = Object.getOwnPropertyDescriptor(input, 'mode');
  const mode = modeDesc && 'value' in modeDesc ? modeDesc.value : undefined;
  const sides: readonly Side[] = ['debit', 'credit'];
  if (mode === 'signed') {
    const o = readObject(c, input, 'amount', SIGNED_KEYS, SIGNED_KEYS);
    const list = o ? readList(c, o.get('sources'), 'amount.sources', 1, L.sourcesMax) : null;
    if (!list) {
      return null;
    }
    const sources: AmountSource[] = [];
    let bad = false;
    list.forEach((s, i) => {
      const path = `amount.sources[${i}]`;
      const so = readObject(c, s, path, ['column', 'defaultSide'], ['column', 'defaultSide']);
      if (!so) {
        bad = true;
        return;
      }
      const column = readRef(c, so.get('column'), `${path}.column`, kind);
      const side = readEnum(c, so.get('defaultSide'), `${path}.defaultSide`, sides);
      if (column === null || side === null) {
        bad = true;
        return;
      }
      sources.push({ column, defaultSide: side });
    });
    return bad ? null : { mode: 'signed', sources };
  }
  if (mode === 'split') {
    const o = readObject(c, input, 'amount', SPLIT_KEYS, SPLIT_REQUIRED);
    if (!o) {
      return null;
    }
    const outColumn = readRef(c, o.get('outColumn'), 'amount.outColumn', kind);
    const inColumn = readRef(c, o.get('inColumn'), 'amount.inColumn', kind);
    const precedence = readEnum(c, o.get('precedence'), 'amount.precedence', [
      'exclusive',
      'outFirst',
    ] as const);
    let inOnlyWhen: InOnlyWhen | null = null;
    let whenBad = false;
    if (o.has('inOnlyWhen')) {
      const w = readObject(
        c,
        o.get('inOnlyWhen'),
        'amount.inOnlyWhen',
        ['column', 'containsAny'],
        ['column', 'containsAny'],
      );
      const column = w ? readRef(c, w.get('column'), 'amount.inOnlyWhen.column', kind) : null;
      const containsAny = w
        ? readTextList(
            c,
            w.get('containsAny'),
            'amount.inOnlyWhen.containsAny',
            1,
            L.containsAnyMax,
          )
        : null;
      if (column === null || containsAny === null) {
        whenBad = true;
      } else {
        inOnlyWhen = { column, containsAny };
      }
    }
    if (outColumn === null || inColumn === null || precedence === null || whenBad) {
      return null;
    }
    return inOnlyWhen
      ? { mode: 'split', outColumn, inColumn, precedence, inOnlyWhen }
      : { mode: 'split', outColumn, inColumn, precedence };
  }
  return c.add('amount.mode', modeDesc ? 'invalid_value' : 'missing');
}

function readTemplate(c: Collector, input: unknown, path: string): string | null {
  const t = readText(c, input, path, 0, L.templateMax);
  if (t === null) {
    return null;
  }
  const first = t.indexOf(PLACEHOLDER);
  if (first < 0 || first !== t.lastIndexOf(PLACEHOLDER)) {
    return c.add(path, 'template_placeholder');
  }
  return t;
}

function readMemo(c: Collector, input: unknown, kind: RefKind): DefinitionMemo | null {
  const o = readObject(c, input, 'memo', ['parts', 'separator'], ['parts', 'separator']);
  if (!o) {
    return null;
  }
  const separator = readText(c, o.get('separator'), 'memo.separator', 0, L.separatorMax);
  const list = readList(c, o.get('parts'), 'memo.parts', 0, L.memoPartsMax);
  if (!list) {
    return null;
  }
  const parts: MemoPart[] = [];
  let bad = false;
  list.forEach((p, i) => {
    const path = `memo.parts[${i}]`;
    const po = readObject(c, p, path, ['column', 'exclude', 'template'], ['column', 'exclude']);
    if (!po) {
      bad = true;
      return;
    }
    const column = readRef(c, po.get('column'), `${path}.column`, kind);
    const exclude = readTextList(c, po.get('exclude'), `${path}.exclude`, 0, L.excludeMax);
    const template = po.has('template')
      ? readTemplate(c, po.get('template'), `${path}.template`)
      : undefined;
    if (column === null || exclude === null || template === null) {
      bad = true;
      return;
    }
    parts.push(template === undefined ? { column, exclude } : { column, exclude, template });
  });
  if (bad || separator === null) {
    return null;
  }
  return { parts, separator };
}

function readDisplayName(c: Collector, input: unknown): string | null {
  const t = readText(c, input, 'displayName', 1, L.displayNameMax);
  if (t === null) {
    return null;
  }
  const invisible = INVISIBLE_CHAR.test(t);
  if (invisible) {
    c.add('displayName', 'invisible_char');
  }
  // 組み込みの名前に空白を足しただけの名前は見分けにくいので弾く
  const badSpacing = BAD_SPACING.test(t);
  if (badSpacing) {
    c.add('displayName', 'bad_spacing');
  }
  return invisible || badSpacing ? null : t;
}

function readAccountCode(c: Collector, input: unknown): string | null {
  const t = readText(c, input, 'accountCode', 1, L.accountCodeMax);
  if (t === null) {
    return null;
  }
  if (/[\s\p{Cc}]/u.test(t)) {
    return c.add('accountCode', 'whitespace_or_control');
  }
  if (INVISIBLE_CHAR.test(t)) {
    return c.add('accountCode', 'invisible_char');
  }
  return t;
}

function readSchemaVersion(c: Collector, input: unknown): 1 | null {
  if (input === 1) {
    return 1;
  }
  if (typeof input === 'number' && Number.isInteger(input) && input > 1) {
    return c.add('schemaVersion', 'unsupported_version');
  }
  return c.add('schemaVersion', 'invalid_value');
}
// 保存・取込の前に必ず通す。戻り値は入力と参照を共有しない新しいオブジェクト（Svelte の $state proxy も外れる）。
export function validateParserDefinition(input: unknown): DefinitionValidation {
  const c = new Collector();
  const top = readObject(c, input, '', TOP_KEYS, TOP_REQUIRED);
  if (!top) {
    return { ok: false, problems: c.problems };
  }
  const schemaVersion = readSchemaVersion(c, top.get('schemaVersion'));
  const displayName = readDisplayName(c, top.get('displayName'));
  const accountCode = readAccountCode(c, top.get('accountCode'));
  const encoding = readEnum(c, top.get('encoding'), 'encoding', ['utf-8', 'shift_jis'] as const);
  const { header, kind } = readHeader(c, top.get('header'));
  const emptyValues = readTextList(c, top.get('emptyValues'), 'emptyValues', 0, L.emptyValuesMax);
  const date = readRef(c, top.get('date'), 'date', kind);
  if (
    typeof date === 'string' &&
    header !== null &&
    header.mode !== 'none' &&
    !header.requiredColumns.includes(date)
  ) {
    c.add('date', 'date_not_required');
  }
  const rowFilter = readEnum(c, top.get('rowFilter'), 'rowFilter', [
    'dateNotEmpty',
    'dateLike',
  ] as const);
  const descList = readList(c, top.get('description'), 'description', 1, L.descriptionMax);
  const description: ColumnRef[] = [];
  descList?.forEach((d, i) => {
    const r = readRef(c, d, `description[${i}]`, kind);
    if (r !== null) {
      description.push(r);
    }
  });
  const amount = readAmount(c, top.get('amount'), kind);
  const balance = top.has('balance') ? readRef(c, top.get('balance'), 'balance', kind) : undefined;
  const memo = readMemo(c, top.get('memo'), kind);
  if (
    c.problems.length > 0 ||
    schemaVersion === null ||
    displayName === null ||
    accountCode === null ||
    encoding === null ||
    header === null ||
    emptyValues === null ||
    date === null ||
    rowFilter === null ||
    descList === null ||
    amount === null ||
    balance === null ||
    memo === null
  ) {
    return { ok: false, problems: c.problems };
  }
  const definition: ParserDefinition = {
    schemaVersion,
    displayName,
    accountCode,
    encoding,
    header,
    emptyValues,
    date,
    rowFilter,
    description,
    amount,
    memo,
  };
  if (balance !== undefined) {
    definition.balance = balance;
  }
  return { ok: true, definition };
}
