import type { ParserEncoding } from '../../parsers/types';
import type { ColumnRef, ParserDefinition, Side } from '../../parsers/_declarative/types';
// 編集フォームの入力値。途中の値（空欄・数字でない列番号など）も持てるよう、列の指定はすべて文字列で持ち、
// 保存や検証の直前に定義の形へ組み直す。合否は validateParserDefinition が決める。
export type HeaderMode = 'firstRow' | 'search' | 'none';

export interface FormSource {
  column: string;
  defaultSide: Side;
}

export interface FormMemoPart {
  column: string;
  exclude: string[];
  template: string;
}

export interface FormModel {
  displayName: string;
  accountCode: string;
  encoding: ParserEncoding;
  headerMode: HeaderMode;
  requiredColumns: string[];
  columnNames: string[];
  minColumns: string;
  firstRowMustNotBeDate: boolean;
  emptyValues: string[];
  date: string;
  rowFilter: 'dateNotEmpty' | 'dateLike';
  description: string[];
  amountMode: 'signed' | 'split';
  sources: FormSource[];
  outColumn: string;
  inColumn: string;
  precedence: 'exclusive' | 'outFirst';
  inOnlyWhenEnabled: boolean;
  inOnlyWhenColumn: string;
  containsAny: string[];
  balance: string;
  memoParts: FormMemoPart[];
  separator: string;
}

const INDEX = /^\d+$/;

export const ENCODING_LABEL: Record<ParserEncoding, string> = {
  'utf-8': 'UTF-8',
  shift_jis: 'Shift_JIS',
};

export function blankFormModel(): FormModel {
  return {
    displayName: '',
    accountCode: '',
    encoding: 'utf-8',
    headerMode: 'firstRow',
    requiredColumns: [''],
    columnNames: [''],
    minColumns: '1',
    firstRowMustNotBeDate: false,
    emptyValues: [],
    date: '',
    rowFilter: 'dateNotEmpty',
    description: [''],
    amountMode: 'signed',
    sources: [{ column: '', defaultSide: 'credit' }],
    outColumn: '',
    inColumn: '',
    precedence: 'exclusive',
    inOnlyWhenEnabled: false,
    inOnlyWhenColumn: '',
    containsAny: [''],
    balance: '',
    memoParts: [],
    separator: ' / ',
  };
}

function refText(ref: ColumnRef): string {
  return String(ref);
}

export function toFormModel(def: ParserDefinition): FormModel {
  const model = blankFormModel();
  model.displayName = def.displayName;
  model.accountCode = def.accountCode;
  model.encoding = def.encoding;
  model.headerMode = def.header.mode;
  if (def.header.mode === 'none') {
    model.columnNames = [...def.header.columnNames];
    model.minColumns = String(def.header.minColumns);
    model.firstRowMustNotBeDate = def.header.firstRowMustNotBeDate;
  } else {
    model.requiredColumns = [...def.header.requiredColumns];
  }
  model.emptyValues = [...def.emptyValues];
  model.date = refText(def.date);
  model.rowFilter = def.rowFilter;
  model.description = def.description.map(refText);
  model.amountMode = def.amount.mode;
  if (def.amount.mode === 'signed') {
    model.sources = def.amount.sources.map((s) => ({
      column: refText(s.column),
      defaultSide: s.defaultSide,
    }));
  } else {
    model.outColumn = refText(def.amount.outColumn);
    model.inColumn = refText(def.amount.inColumn);
    model.precedence = def.amount.precedence;
    if (def.amount.inOnlyWhen) {
      model.inOnlyWhenEnabled = true;
      model.inOnlyWhenColumn = refText(def.amount.inOnlyWhen.column);
      model.containsAny = [...def.amount.inOnlyWhen.containsAny];
    }
  }
  model.balance = def.balance === undefined ? '' : refText(def.balance);
  model.memoParts = def.memo.parts.map((p) => ({
    column: refText(p.column),
    exclude: [...p.exclude],
    template: p.template ?? '',
  }));
  model.separator = def.memo.separator;
  return model;
}
// 検証にかける前の定義の候補。列番号の欄に数字以外が入っていれば文字列のまま渡し、検証に断らせる。
export function fromFormModel(model: FormModel): unknown {
  const none = model.headerMode === 'none';
  const ref = (text: string): ColumnRef => (none && INDEX.test(text) ? Number(text) : text);
  const header = none
    ? {
        mode: 'none',
        columnNames: [...model.columnNames],
        minColumns: INDEX.test(model.minColumns) ? Number(model.minColumns) : model.minColumns,
        firstRowMustNotBeDate: model.firstRowMustNotBeDate,
      }
    : { mode: model.headerMode, requiredColumns: [...model.requiredColumns] };
  const amount =
    model.amountMode === 'signed'
      ? {
          mode: 'signed',
          sources: model.sources.map((s) => ({
            column: ref(s.column),
            defaultSide: s.defaultSide,
          })),
        }
      : {
          mode: 'split',
          outColumn: ref(model.outColumn),
          inColumn: ref(model.inColumn),
          precedence: model.precedence,
          ...(model.inOnlyWhenEnabled
            ? {
                inOnlyWhen: {
                  column: ref(model.inOnlyWhenColumn),
                  containsAny: [...model.containsAny],
                },
              }
            : {}),
        };
  return {
    schemaVersion: 1,
    displayName: model.displayName,
    accountCode: model.accountCode,
    encoding: model.encoding,
    header,
    emptyValues: [...model.emptyValues],
    date: ref(model.date),
    rowFilter: model.rowFilter,
    description: model.description.map(ref),
    amount,
    ...(model.balance === '' ? {} : { balance: ref(model.balance) }),
    memo: {
      parts: model.memoParts.map((p) => ({
        column: ref(p.column),
        exclude: [...p.exclude],
        ...(p.template === '' ? {} : { template: p.template }),
      })),
      separator: model.separator,
    },
  };
}

function eachRef(model: FormModel, convert: (text: string) => string): void {
  model.date = convert(model.date);
  model.description = model.description.map(convert);
  for (const s of model.sources) {
    s.column = convert(s.column);
  }
  model.outColumn = convert(model.outColumn);
  model.inColumn = convert(model.inColumn);
  model.inOnlyWhenColumn = convert(model.inOnlyWhenColumn);
  if (model.balance !== '') {
    model.balance = convert(model.balance);
  }
  for (const p of model.memoParts) {
    p.column = convert(p.column);
  }
}
// ヘッダーの有無を切り替えたら、列名と列番号を列の名前の並びで読み替える。
export function switchHeaderMode(model: FormModel, next: HeaderMode): void {
  const wasNone = model.headerMode === 'none';
  const toNone = next === 'none';
  if (wasNone === toNone) {
    model.headerMode = next;
    return;
  }
  if (toNone) {
    if (model.columnNames.every((n) => n === '')) {
      model.columnNames = model.requiredColumns.filter((n) => n !== '');
      if (model.columnNames.length === 0) {
        model.columnNames = [''];
      }
      model.minColumns = String(model.columnNames.length);
    }
    const names = model.columnNames;
    eachRef(model, (text) => {
      const i = names.indexOf(text);
      return i < 0 ? '' : String(i);
    });
  } else {
    const names = model.columnNames;
    eachRef(model, (text) => (INDEX.test(text) ? (names[Number(text)] ?? '') : ''));
    if (model.requiredColumns.every((n) => n === '') && model.date !== '') {
      model.requiredColumns = [model.date];
    }
  }
  model.headerMode = next;
}
