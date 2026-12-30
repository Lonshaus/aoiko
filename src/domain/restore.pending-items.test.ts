import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Blob as NodeBlob } from 'node:buffer';
import { db } from '../db/db';
import { buildPayload } from '../backup';
import { BACKUP_PART_IDS, type BackupPartId } from '../backup/parts';
import { savePendingItem, type PendingItemInput } from './pending-items';
import { parseBackupJson, restoreFromJson, restoreFromPayload } from './restore';
import type { PendingItem } from '../db/types';
import {
  initialState,
  pendingForm,
  pendingFromState,
  planEntry,
  stateFromPending,
  type PendingForm,
  type SimpleContext,
  type SimpleState,
} from './simple-entry';
import { ACCOUNTS_2026 } from '../tax-schema/2026';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

const form = (over: Partial<PendingForm> = {}): PendingForm => ({
  ...pendingForm(initialState('')),
  ...over,
});

const ITEM: PendingItemInput = {
  kind: 'expense',
  description: 'よく分からない支払',
  date: '2026-04-01',
  amount: '1200',
  form: form({ payment: '1110', rate: 0.1, note: 'メモ' }),
  accountCode: '5200',
};

const REGISTRATION: PendingItem = {
  id: 'r1',
  type: 'assetRegistration',
  kind: 'expense',
  description: '給湯器',
  date: '2026-04-01',
  amount: '250000',
  accountCode: '1512',
  entryId: 'e1',
  incomeType: 'realEstate',
  createdAt: 2,
  updatedAt: 2,
};

const ASSET = {
  id: 'f1',
  name: 'パソコン',
  acquisitionDate: '2026-04-01',
  acquisitionCost: '250000',
  usefulLifeYears: 4,
  depreciationMethod: 'straight-line' as const,
  accountCode: '1510',
  purchaseEntryId: 'e1',
};

async function seed(): Promise<string> {
  const id = await savePendingItem(ITEM, [new File([PNG], 'a.png', { type: 'image/png' })]);
  await db.pendingItems.add(REGISTRATION);
  await db.fixedAssets.add(ASSET);
  return id;
}

async function json(parts: readonly BackupPartId[] = BACKUP_PART_IDS): Promise<string> {
  return JSON.stringify(await buildPayload({ parts: new Set(parts) }));
}

describe('保留中の項目のバックアップ', () => {
  test('項目・写真・購入の仕訳の指定がそのまま往復する', async () => {
    await seed();
    const items = await db.pendingItems.orderBy('createdAt').toArray();
    const backup = await json();
    const attachment = (await db.attachments.toArray())[0]!;
    // happy-dom の Blob は IndexedDB の往復で中身を失うので、実体は Node の Blob で渡す
    const blobs = new Map([[attachment.id, new NodeBlob([PNG]) as unknown as Blob]]);
    await db.delete();
    await db.open();

    await restoreFromPayload(parseBackupJson(backup), blobs, new Set(BACKUP_PART_IDS));

    expect(await db.pendingItems.orderBy('createdAt').toArray()).toEqual(items);
    expect(await db.fixedAssets.toArray()).toEqual([ASSET]);
    const photos = await db.attachments.toArray();
    expect(photos).toHaveLength(1);
    expect(photos[0]!.entryId).toBe(`pending:${items.find((i) => i.type === 'undecided')!.id}`);
  });

  test('以前のバックアップは表が無くても復元でき、項目は空になる', async () => {
    await seed();
    const payload = JSON.parse(await json()) as { tables: Record<string, unknown[]> };
    delete payload.tables.pendingItems;

    await restoreFromJson(parseBackupJson(JSON.stringify(payload)));

    await expect(db.pendingItems.count()).resolves.toBe(0);
  });

  test.each([
    ['type', 'other'],
    ['kind', 'transfer'],
    ['amount', 'abc'],
    ['date', '2026/04/01'],
    ['description', 5],
    ['incomeType', 'salary'],
    ['id', ''],
    ['createdAt', 'now'],
  ])('壊れた行（%s = %s）は復元を断り、帳簿を残す', async (key, value) => {
    await seed();
    const payload = JSON.parse(await json()) as {
      tables: Record<string, Record<string, unknown>[]>;
    };
    payload.tables.pendingItems![0]![key] = value;
    const before = await db.pendingItems.toArray();

    await expect(restoreFromJson(parseBackupJson(JSON.stringify(payload)))).rejects.toThrow(
      'pendingItems',
    );

    expect(await db.pendingItems.toArray()).toEqual(before);
    await expect(db.fixedAssets.count()).resolves.toBe(1);
  });

  test('長さの制限を超える項目は断らず、そのまま復元する', async () => {
    await seed();
    const payload = JSON.parse(await json()) as {
      tables: Record<string, Record<string, unknown>[]>;
    };
    payload.tables.pendingItems![0]!.note = 'あ'.repeat(600);

    await restoreFromJson(parseBackupJson(JSON.stringify(payload)));

    await expect(db.pendingItems.count()).resolves.toBe(2);
  });

  test('帳簿だけを復元すると、残る項目の写真は残し、消える項目の写真は消す', async () => {
    const id = await seed();
    const backup = await json(['books']);
    await savePendingItem(ITEM, [new File([PNG], 'later.png', { type: 'image/png' })]);

    await restoreFromPayload(parseBackupJson(backup), new Map(), new Set(['books']));

    expect((await db.attachments.toArray()).map((a) => [a.entryId, a.fileName])).toEqual([
      [`pending:${id}`, 'a.png'],
    ]);
  });

  test('写真の無いバックアップから復元した項目は、そのまま使える', async () => {
    const id = await seed();
    const backup = await json(['books']);
    await db.delete();
    await db.open();

    await restoreFromPayload(parseBackupJson(backup), new Map(), new Set(['books']));

    await expect(db.pendingItems.get(id)).resolves.toMatchObject({ description: ITEM.description });
    await expect(db.attachments.count()).resolves.toBe(0);
  });
});
// 欄を足したら、ここに初期値でない値を足すまで落ちる
const EVERY_FIELD: { [K in keyof SimpleState]: SimpleState[K] } = {
  kind: 'income',
  movement: 'drawing',
  selection: { type: 'word', id: 'salary', answers: ['no', 'no'] },
  payment: '1130',
  debitSub: 'bankA',
  creditSub: 'bankB',
  date: '2026-02-03',
  description: '内容',
  amount: '1000',
  interest: '1',
  untaxed: '2',
  withheld: '3',
  fee: '4',
  advance: '5',
  purchaseAmount: '6',
  cost: '7',
  price: '8',
  ownUseAmount: '9',
  rate: 0.08,
  invoice: 'yes',
  feeInvoice: 'no',
  sharePercent: '30',
  businessOnly: 'yes',
  isAsset: 'no',
  assetAccount: '1514',
  bookedAsAsset: 'yes',
  incomeSource: 'booked',
  invoiceId: 'inv1',
  incomeType: 'realEstate',
  note: 'メモ',
};
const CONTEXT: SimpleContext = {
  chart: ACCOUNTS_2026,
  ratios: {},
  invoiceSettings: {
    taxRegistration: 'tax-free',
    taxFilingMethod: undefined,
    smallAmountSpecial: {},
  },
  industries: [],
  subAccounts: [
    { id: 'bankA', accountCode: '1130', name: 'A銀行' },
    { id: 'bankB', accountCode: '1130', name: 'B銀行' },
  ],
};

describe('保留中の項目の入力内容', () => {
  async function put(state: SimpleState): Promise<string> {
    return savePendingItem(pendingFromState(state, planEntry(state, CONTEXT)));
  }
  async function open(id: string) {
    return stateFromPending((await db.pendingItems.get(id))!, CONTEXT);
  }
  async function edited(change: (form: Record<string, unknown>) => void): Promise<string> {
    const payload = JSON.parse(await json()) as {
      tables: Record<string, Record<string, unknown>[]>;
    };
    change(payload.tables.pendingItems![0]!.form as Record<string, unknown>);
    return JSON.stringify(payload);
  }

  test('すべての欄が、置いてバックアップを通して開き直すと戻る', async () => {
    const initial = initialState('2026-12-31');
    expect(Object.keys(EVERY_FIELD).sort()).toEqual(Object.keys(initial).sort());
    for (const key of Object.keys(initial) as (keyof SimpleState)[]) {
      expect(EVERY_FIELD[key], key).not.toEqual(initial[key]);
    }
    const id = await put(EVERY_FIELD);
    const backup = await json();
    await db.delete();
    await db.open();

    await restoreFromJson(parseBackupJson(backup));

    expect(await open(id)).toEqual({ state: EVERY_FIELD, unreadable: false });
  });

  test('知らない答えは断らずに復元し、開くと選び直しになる', async () => {
    const id = await put(EVERY_FIELD);

    await restoreFromJson(parseBackupJson(await edited((f) => (f.invoice = 'later-version'))));

    const { state, unreadable } = await open(id);
    expect(unreadable).toBe(true);
    expect(state).toMatchObject({ invoice: '', selection: null });
  });

  test('欠けた欄は受け付けて開くときに尋ね直し、知らない欄は読まない', async () => {
    const id = await put(EVERY_FIELD);

    await restoreFromJson(
      parseBackupJson(
        await edited((f) => {
          delete f.interest;
          delete (f.selection as Record<string, unknown>).answers;
          f.addedLater = 'x';
        }),
      ),
    );

    const { state, unreadable } = await open(id);
    expect(unreadable).toBe(true);
    expect(state).toMatchObject({ interest: '', selection: null, payment: '1130' });
    expect(state).not.toHaveProperty('addedLater');
  });

  test.each([
    ['型の違う欄', (f: Record<string, unknown>) => (f.interest = 5)],
    ['型の違う答え', (f: Record<string, unknown>) => (f.selection = { type: 'word', answers: 1 })],
  ])('%s は復元を断り、帳簿を残す', async (_name, change) => {
    await put(EVERY_FIELD);
    const before = await db.pendingItems.toArray();

    await expect(restoreFromJson(parseBackupJson(await edited(change)))).rejects.toThrow(
      'pendingItems',
    );

    expect(await db.pendingItems.toArray()).toEqual(before);
  });
});
