import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import {
  commitImport,
  computeFileHash,
  DuplicateImportError,
  findOverlappingRows,
  ImportAccountMissingError,
  ImportFormatChangedError,
  type ImportRow,
} from './import';
import { createDraftInvoice, issueInvoice } from './invoice';
import { receiveInvoicePayment } from './invoice-receipt';
import { buildManualEntry, saveManualEntry } from './manual-entry';
import { reverseEntry } from './reverse';
import type { ParsedTransaction } from '../parsers/types';
import type { Account, EntrySource } from '../db/types';
import { emptyLine } from './frequent-items';
import { newId } from '../lib/id';
import { setSetting } from '../lib/settings';
import { BUILTIN_DEFINITIONS } from '../parsers';
import type { FormatFingerprint } from '../parsers/_declarative/resolve';

const KNOWN_INFO = {
  parserName: 'sbi-hybrid',
  fileName: 'sample.csv',
  knownAccountCode: '1130',
};

function tx(opts: Partial<ParsedTransaction> = {}): ParsedTransaction {
  return {
    date: '2026-05-01',
    description: 'テスト',
    amount: '1000',
    side: 'debit',
    rawRow: {},
    ...opts,
  };
}

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

describe('computeFileHash', () => {
  test('16 進 64 文字を返す', async () => {
    const h = await computeFileHash('abc');
    expect(h).toHaveLength(64);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  test('同じテキスト → 同じハッシュ', async () => {
    const a = await computeFileHash('hello');
    const b = await computeFileHash('hello');
    expect(a).toBe(b);
  });

  test('異なるテキスト → 異なるハッシュ', async () => {
    const a = await computeFileHash('hello');
    const b = await computeFileHash('world');
    expect(a).not.toBe(b);
  });
});

describe('commitImport', () => {
  test('有効な行ごとに 2 行の仕訳を 1 件作る', async () => {
    const rows: ImportRow[] = [
      {
        transaction: tx({ description: '入金', amount: '5000', side: 'debit' }),
        counterpartAccountCode: '4110',
      },
      {
        transaction: tx({
          description: '出金',
          amount: '3000',
          side: 'credit',
        }),
        counterpartAccountCode: '5130',
      },
    ];

    const result = await commitImport({ ...KNOWN_INFO, fileHash: 'hash-1' }, rows);

    expect(result.entryCount).toBe(2);
    const entries = await db.journalEntries.toArray();
    const lines = await db.journalLines.toArray();
    expect(entries).toHaveLength(2);
    expect(lines).toHaveLength(4);

    const sourcedFromCsv = entries.every((e) => e.source === 'csv');
    expect(sourcedFromCsv).toBe(true);
  });

  test('借方の取引は known=debit + counterpart=credit を作る', async () => {
    const rows: ImportRow[] = [
      {
        transaction: tx({ amount: '5000', side: 'debit' }),
        counterpartAccountCode: '4110',
      },
    ];
    await commitImport({ ...KNOWN_INFO, fileHash: 'hash-debit' }, rows);

    const lines = await db.journalLines.toArray();
    const known = lines.find((l) => l.accountCode === '1130');
    const counter = lines.find((l) => l.accountCode === '4110');
    expect(known?.side).toBe('debit');
    expect(counter?.side).toBe('credit');
  });

  test('相手科目に税区分を設定でき、known 側は税率 0 のまま', async () => {
    const rows: ImportRow[] = [
      {
        transaction: tx({ amount: '5500', side: 'credit' }),
        counterpartAccountCode: '5130',
        counterpartTaxRate: 0.1,
        counterpartInvoiceCompliant: true,
      },
    ];
    await commitImport({ ...KNOWN_INFO, fileHash: 'hash-tax' }, rows);

    const lines = await db.journalLines.toArray();
    const known = lines.find((l) => l.accountCode === '1130');
    const counter = lines.find((l) => l.accountCode === '5130');
    // 決済側（普通預金）は非課税
    expect(known?.taxRate).toBe(0);
    // 費用側に消費税率・適格区分が乗る（本則課税の仕入税額控除の基礎）
    expect(counter?.taxRate).toBe(0.1);
    expect(counter?.invoiceCompliant).toBe(true);
  });

  test('税区分未指定なら従来どおり税率 0', async () => {
    const rows: ImportRow[] = [
      {
        transaction: tx({ amount: '1000', side: 'credit' }),
        counterpartAccountCode: '5130',
      },
    ];
    await commitImport({ ...KNOWN_INFO, fileHash: 'hash-notax' }, rows);
    const counter = (await db.journalLines.toArray()).find((l) => l.accountCode === '5130');
    expect(counter?.taxRate).toBe(0);
    expect(counter?.invoiceCompliant).toBe(false);
  });

  test('貸方の取引は known=credit + counterpart=debit を作る', async () => {
    const rows: ImportRow[] = [
      {
        transaction: tx({ amount: '5000', side: 'credit' }),
        counterpartAccountCode: '5130',
      },
    ];
    await commitImport({ ...KNOWN_INFO, fileHash: 'hash-credit' }, rows);

    const lines = await db.journalLines.toArray();
    const known = lines.find((l) => l.accountCode === '1130');
    const counter = lines.find((l) => l.accountCode === '5130');
    expect(known?.side).toBe('credit');
    expect(counter?.side).toBe('debit');
  });

  test('スキップした行は除外する', async () => {
    const rows: ImportRow[] = [
      {
        transaction: tx({ description: 'これは入れる' }),
        counterpartAccountCode: '4110',
      },
      {
        transaction: tx({ description: 'これはスキップ' }),
        counterpartAccountCode: '4110',
        skip: true,
      },
    ];
    const result = await commitImport({ ...KNOWN_INFO, fileHash: 'hash-skip' }, rows);

    expect(result.entryCount).toBe(1);
    const entries = await db.journalEntries.toArray();
    expect(entries[0]?.description).toBe('これは入れる');
  });

  test('相手科目のない行は除外する', async () => {
    const rows: ImportRow[] = [
      {
        transaction: tx(),
        counterpartAccountCode: '',
      },
    ];
    await expect(commitImport({ ...KNOWN_INFO, fileHash: 'hash-empty' }, rows)).rejects.toThrow(
      /登録対象/,
    );
  });

  test('重複する fileHash は拒否する', async () => {
    const rows: ImportRow[] = [{ transaction: tx(), counterpartAccountCode: '4110' }];
    await commitImport({ ...KNOWN_INFO, fileHash: 'shared-hash' }, rows);

    await expect(
      commitImport({ ...KNOWN_INFO, fileHash: 'shared-hash', fileName: 'second.csv' }, rows),
    ).rejects.toThrow(DuplicateImportError);
  });

  test('摘要の上書きはパーサーの摘要より優先される', async () => {
    const rows: ImportRow[] = [
      {
        transaction: tx({ description: 'パーサー由来' }),
        counterpartAccountCode: '4110',
        description: 'ユーザー上書き',
      },
    ];
    await commitImport({ ...KNOWN_INFO, fileHash: 'hash-override' }, rows);
    const e = (await db.journalEntries.toArray())[0];
    expect(e?.description).toBe('ユーザー上書き');
  });

  test('ImportBatch を正しい rowCount で記録する', async () => {
    const rows: ImportRow[] = [
      { transaction: tx(), counterpartAccountCode: '4110' },
      { transaction: tx(), counterpartAccountCode: '4110', skip: true },
      { transaction: tx(), counterpartAccountCode: '5130' },
    ];
    await commitImport({ ...KNOWN_INFO, fileHash: 'hash-batch' }, rows);

    const batches = await db.importBatches.toArray();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.rowCount).toBe(2);
    expect(batches[0]?.parserName).toBe('sbi-hybrid');
  });

  test('すべての仕訳が sourceImportId で ImportBatch に紐づく', async () => {
    const rows: ImportRow[] = [
      { transaction: tx(), counterpartAccountCode: '4110' },
      { transaction: tx(), counterpartAccountCode: '5130' },
    ];
    const result = await commitImport({ ...KNOWN_INFO, fileHash: 'hash-link' }, rows);

    const entries = await db.journalEntries.toArray();
    for (const e of entries) {
      expect(e.sourceImportId).toBe(result.batchId);
    }
  });
});

describe('findOverlappingRows', () => {
  async function importBatch(fileHash: string, txs: ParsedTransaction[]): Promise<void> {
    await commitImport(
      { ...KNOWN_INFO, fileHash },
      txs.map((t) => ({ transaction: t, counterpartAccountCode: '5130' })),
    );
  }

  test('既存 CSV 仕訳と重なる行を候補にする', async () => {
    await importBatch('batch-1', [
      tx({ date: '2026-03-30', amount: '1000', side: 'credit' }),
      tx({ date: '2026-03-31', amount: '2000', side: 'credit' }),
    ]);
    // 期間が重なる 2 件目のファイル：3/31 の行が重複
    const next = [
      tx({ date: '2026-03-31', amount: '2000', side: 'credit' }),
      tx({ date: '2026-04-01', amount: '3000', side: 'credit' }),
    ];
    const flagged = await findOverlappingRows(next, KNOWN_INFO.knownAccountCode);
    expect(flagged.has(0)).toBe(true);
    expect(flagged.has(1)).toBe(false);
  });

  test('同日同額が 2 件あり既存が 1 件なら 1 件だけ候補（多重集合）', async () => {
    await importBatch('batch-2', [tx({ date: '2026-05-01', amount: '500', side: 'credit' })]);
    const next = [
      tx({ date: '2026-05-01', amount: '500', side: 'credit' }),
      tx({ date: '2026-05-01', amount: '500', side: 'credit' }),
    ];
    const flagged = await findOverlappingRows(next, KNOWN_INFO.knownAccountCode);
    expect(flagged.size).toBe(1);
  });

  test('既存仕訳が無ければ何も候補にしない', async () => {
    const flagged = await findOverlappingRows(
      [tx({ date: '2026-05-01', amount: '500', side: 'credit' })],
      KNOWN_INFO.knownAccountCode,
    );
    expect(flagged.size).toBe(0);
  });

  test('訂正済み（reversed）の既存仕訳は突合対象外', async () => {
    await importBatch('batch-3', [tx({ date: '2026-06-01', amount: '700', side: 'credit' })]);
    const entry = await db.journalEntries.filter((e) => e.source === 'csv').first();
    await reverseEntry(entry!.id);
    const flagged = await findOverlappingRows(
      [tx({ date: '2026-06-01', amount: '700', side: 'credit' })],
      KNOWN_INFO.knownAccountCode,
    );
    expect(flagged.size).toBe(0);
  });
});

describe('findOverlappingRows の補助科目', () => {
  test('両方の補助科目が分かっていて違う明細だけを外す', async () => {
    await commitImport({ ...KNOWN_INFO, fileHash: 'sub', knownSubAccountId: 'subA' }, [
      {
        transaction: tx({ date: '2026-05-01', amount: '500', side: 'credit' }),
        counterpartAccountCode: '5200',
      },
    ]);
    await commitImport({ ...KNOWN_INFO, fileHash: 'none' }, [
      {
        transaction: tx({ date: '2026-05-02', amount: '600', side: 'credit' }),
        counterpartAccountCode: '5200',
      },
    ]);
    const next = [
      tx({ date: '2026-05-01', amount: '500', side: 'credit' }),
      tx({ date: '2026-05-02', amount: '600', side: 'credit' }),
    ];
    const flagged = async (sub?: string) => [
      ...(await findOverlappingRows(next, KNOWN_INFO.knownAccountCode, sub)).keys(),
    ];
    expect(await flagged('subB')).toEqual([1]);
    expect(await flagged('subA')).toEqual([0, 1]);
    expect(await flagged()).toEqual([0, 1]);
  });
});

describe('findOverlappingRows の金額の書き方（R8）', () => {
  test('既存の明細が 1234.00 で保存されていても、取り込む 1234 と重複とみなす', async () => {
    await commitImport({ ...KNOWN_INFO, fileHash: 'legacy' }, [
      {
        transaction: tx({ date: '2026-03-30', amount: '1234', side: 'credit' }),
        counterpartAccountCode: '5130',
      },
    ]);
    const lines = await db.journalLines.where('accountCode').equals('1130').toArray();
    await db.journalLines.update(lines[0]!.id, { amount: '1234.00' });
    const flagged = await findOverlappingRows(
      [tx({ date: '2026-03-30', amount: '1234', side: 'credit' })],
      KNOWN_INFO.knownAccountCode,
    );
    expect(flagged.has(0)).toBe(true);
  });
});

describe('findOverlappingRows の、CSV 以外で記帳した仕訳', () => {
  // 1130 の側が side の仕訳を 1 件書く
  async function record(
    date: string,
    amount: string,
    side: 'debit' | 'credit',
    source: EntrySource = 'manual',
  ): Promise<string> {
    const known = { ...emptyLine(), accountCode: '1130', amount };
    const other = { ...emptyLine(), accountCode: side === 'debit' ? '4110' : '5200', amount };
    const built = buildManualEntry({
      date,
      description: '手で記帳',
      department: '',
      debits: [side === 'debit' ? known : other],
      credits: [side === 'debit' ? other : known],
      now: Date.now(),
    });
    await saveManualEntry({
      entry: { ...built.entry, source },
      lines: built.lines,
      allowedFiledYears: [],
    });
    return built.entry.id;
  }
  const row = (side: 'debit' | 'credit' = 'credit', amount = '1000') =>
    tx({ date: '2026-05-01', amount, side });
  const flagsOf = async (rows: ParsedTransaction[], code = '1130') => [
    ...(await findOverlappingRows(rows, code)),
  ];

  test.each(['manual', 'ocr', 'paste', 'extension'] as const)(
    '%s で記帳した取引と重なる行は、手で記帳した側の候補にする',
    async (source) => {
      await record('2026-05-01', '1000', 'credit', source);
      expect(await flagsOf([row()])).toEqual([[0, 'entry']]);
    },
  );

  test('同じ金額の買い物が 2 件あり、記帳が 1 件なら 1 件だけ候補にする', async () => {
    await record('2026-05-01', '1000', 'credit');
    expect(await flagsOf([row(), row()])).toEqual([[0, 'entry']]);
  });

  test('CSV の仕訳と手で記帳した仕訳を、合わせて数える', async () => {
    await commitImport({ ...KNOWN_INFO, fileHash: 'mixed' }, [
      { transaction: row(), counterpartAccountCode: '5130' },
    ]);
    await record('2026-05-01', '1000', 'credit');
    expect(await flagsOf([row(), row(), row()])).toEqual([
      [0, 'csv'],
      [1, 'entry'],
    ]);
  });

  test('同じ金額でも反対側の取引は候補にしない', async () => {
    await record('2026-05-01', '1000', 'credit');
    expect(await flagsOf([row('debit')])).toEqual([]);
  });

  test.each(['opening', 'carryover', 'badDebtReversal'] as const)(
    '%s の仕訳は突合対象外',
    async (source) => {
      await record('2026-05-01', '1000', 'credit', source);
      expect(await flagsOf([row()])).toEqual([]);
    },
  );

  test('訂正した仕訳と、その訂正仕訳は突合対象外', async () => {
    await reverseEntry(await record('2026-05-01', '1000', 'credit'));
    expect(await flagsOf([row()])).toEqual([]);
    const today = (await db.journalEntries.filter((e) => e.originalEntryId !== undefined).first())!;
    expect(await flagsOf([tx({ date: today.date, amount: '1000', side: 'debit' })])).toEqual([]);
  });

  test('請求書の発行は対象外で、その入金は銀行の明細の候補になる', async () => {
    const vendorId = newId();
    await db.vendors.add({ id: vendorId, name: '取引先A' });
    const draft = createDraftInvoice('invoice', vendorId, '2026-05-01');
    draft.lineItems = [
      { id: newId(), name: '制作費', quantity: '1', unitPrice: '1000', taxRate: 0.1 },
    ];
    const invoice = await issueInvoice(draft, 'INV');
    expect(await flagsOf([tx({ amount: '1100', side: 'debit' })], '1310')).toEqual([]);

    await receiveInvoicePayment({
      invoiceId: invoice.id,
      date: '2026-05-01',
      received: '1100',
      withheld: '',
      fee: '',
      feeInvoice: '',
      into: { accountCode: '1130' },
      allowedFiledYears: [],
    });
    expect(await flagsOf([row('debit', '1100')])).toEqual([[0, 'entry']]);
  });
});

describe('commitImport の expectedFormat', () => {
  const BUILTIN: FormatFingerprint = {
    name: 'sbi-hybrid',
    origin: 'builtin',
    recordId: null,
    updatedAt: 0,
    accountCode: '1130',
    enabled: false,
  };
  const EDITED: FormatFingerprint = {
    name: 'paypay',
    origin: 'edited',
    recordId: 'builtin:paypay',
    updatedAt: 20,
    accountCode: '1130',
    enabled: true,
  };
  const EDITED_INFO = { ...KNOWN_INFO, parserName: 'paypay' };

  function account(code: string, year: number): Account {
    return { code, year, name: code, category: 'asset', displayOrder: 1 };
  }

  function rows(...dates: string[]): ImportRow[] {
    return dates.map((date) => ({ transaction: tx({ date }), counterpartAccountCode: '5130' }));
  }

  async function seedEdited(): Promise<void> {
    await db.csvFormats.add({
      id: 'builtin:paypay',
      builtinName: 'paypay',
      definition: { ...structuredClone(BUILTIN_DEFINITIONS.get('paypay')!), accountCode: '1130' },
      createdAt: 10,
      updatedAt: 20,
    });
    await setSetting('customCsvFormatsEnabled', true);
  }

  async function expectNothingWritten(): Promise<void> {
    expect(await db.journalEntries.count()).toBe(0);
    expect(await db.journalLines.count()).toBe(0);
    expect(await db.importBatches.count()).toBe(0);
  }

  beforeEach(async () => {
    await db.accounts.bulkAdd([account('1130', 2026), account('5130', 2026)]);
  });

  const builtinChanges: [string, Partial<FormatFingerprint>][] = [
    ['name', { name: 'mufg' }],
    ['origin（edited）', { origin: 'edited' }],
    ['origin（custom）', { origin: 'custom' }],
    ['recordId', { recordId: 'builtin:sbi-hybrid' }],
    ['updatedAt', { updatedAt: 1 }],
    ['accountCode', { accountCode: '1140' }],
    ['enabled', { enabled: true }],
  ];

  test.each(builtinChanges)('組み込み：%s が違えば書かずに断る', async (_label, change) => {
    await expect(
      commitImport({ ...KNOWN_INFO, fileHash: 'h' }, rows('2026-05-01'), {
        expectedFormat: { ...BUILTIN, ...change },
      }),
    ).rejects.toThrow(ImportFormatChangedError);
    await expectNothingWritten();
  });

  const editedChanges: [string, Partial<FormatFingerprint>][] = [
    ['name', { name: 'smbc' }],
    ['origin（組み込みに戻した）', { origin: 'builtin', recordId: null, updatedAt: 0 }],
    ['recordId', { recordId: 'builtin:smbc' }],
    ['updatedAt', { updatedAt: 21 }],
    ['accountCode', { accountCode: '1140' }],
    ['enabled', { enabled: false }],
  ];

  test.each(editedChanges)('編集した組み込み：%s が違えば書かずに断る', async (_label, change) => {
    await seedEdited();
    await expect(
      commitImport({ ...EDITED_INFO, fileHash: 'h' }, rows('2026-05-01'), {
        expectedFormat: { ...EDITED, ...change },
      }),
    ).rejects.toThrow(ImportFormatChangedError);
    await expectNothingWritten();
  });

  test('DB の側が変わっていれば書かずに断る（編集・組み込みに戻す・設定 off・科目コード）', async () => {
    const changes: (() => Promise<unknown>)[] = [
      () => db.csvFormats.update('builtin:paypay', { updatedAt: 21 }),
      () => db.csvFormats.delete('builtin:paypay'),
      () => setSetting('customCsvFormatsEnabled', false),
      async () => {
        const row = await db.csvFormats.get('builtin:paypay');
        await db.csvFormats.put({
          ...row!,
          definition: { ...row!.definition, accountCode: '1140' },
        });
      },
    ];
    for (const change of changes) {
      await db.csvFormats.clear();
      await seedEdited();
      await change();
      await expect(
        commitImport({ ...EDITED_INFO, fileHash: 'h' }, rows('2026-05-01'), {
          expectedFormat: EDITED,
        }),
      ).rejects.toThrow(ImportFormatChangedError);
      await expectNothingWritten();
    }
  });

  test('組み込みのまま設定を on にして編集した行ができていれば断る', async () => {
    await setSetting('customCsvFormatsEnabled', true);
    await db.csvFormats.add({
      id: 'builtin:sbi-hybrid',
      builtinName: 'sbi-hybrid',
      definition: { ...structuredClone(BUILTIN_DEFINITIONS.get('paypay')!), accountCode: '1130' },
      createdAt: 1,
      updatedAt: 1,
    });
    await expect(
      commitImport({ ...KNOWN_INFO, fileHash: 'h' }, rows('2026-05-01'), {
        expectedFormat: { ...BUILTIN, enabled: true },
      }),
    ).rejects.toThrow(ImportFormatChangedError);
    await expectNothingWritten();
  });

  test.each([
    ['parserName', { parserName: 'mufg' }],
    ['knownAccountCode', { knownAccountCode: '1140' }],
  ])('info の %s が記録した形式と違えば断る', async (_label, change) => {
    await expect(
      commitImport({ ...KNOWN_INFO, ...change, fileHash: 'h' }, rows('2026-05-01'), {
        expectedFormat: BUILTIN,
      }),
    ).rejects.toThrow(ImportFormatChangedError);
    await expectNothingWritten();
  });

  test('書く年度のどれかに科目コードが無ければ書かずに断る', async () => {
    await db.accounts.add(account('5130', 2027));
    const error = await commitImport(
      { ...KNOWN_INFO, fileHash: 'h' },
      rows('2026-05-01', '2027-01-10'),
      { expectedFormat: BUILTIN },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImportAccountMissingError);
    expect((error as ImportAccountMissingError).years).toEqual([2027]);
    expect((error as ImportAccountMissingError).accountCode).toBe('1130');
    await expectNothingWritten();
  });

  test('自年度に科目が無い年度は近い年度の科目で判定し、今と同じく書く', async () => {
    const result = await commitImport(
      { ...KNOWN_INFO, fileHash: 'h' },
      rows('2026-05-01', '2027-01-10'),
      { expectedFormat: BUILTIN },
    );
    expect(result.entryCount).toBe(2);
  });

  test('スキップする行の年度は確かめない', async () => {
    await db.accounts.add(account('5130', 2027));
    const [row2026, row2027] = rows('2026-05-01', '2027-01-10');
    const result = await commitImport(
      { ...KNOWN_INFO, fileHash: 'h' },
      [row2026!, { ...row2027!, skip: true }],
      { expectedFormat: BUILTIN },
    );
    expect(result.entryCount).toBe(1);
  });

  test('今の形式なら、編集した組み込みは組み込みの名前でバッチに記録する', async () => {
    await seedEdited();
    const result = await commitImport({ ...EDITED_INFO, fileHash: 'h' }, rows('2026-05-01'), {
      expectedFormat: EDITED,
    });
    expect(result.entryCount).toBe(1);
    const batches = await db.importBatches.toArray();
    expect(batches.map((b) => b.parserName)).toEqual(['paypay']);
    const lines = await db.journalLines.toArray();
    expect(lines.filter((l) => l.side === 'debit').map((l) => l.accountCode)).toEqual(['1130']);
  });

  test('組み込みで設定が無いときは今と同じく書く', async () => {
    const result = await commitImport({ ...KNOWN_INFO, fileHash: 'h' }, rows('2026-05-01'), {
      expectedFormat: BUILTIN,
    });
    expect(result.entryCount).toBe(1);
    expect((await db.importBatches.toArray()).map((b) => b.parserName)).toEqual(['sbi-hybrid']);
  });
});
