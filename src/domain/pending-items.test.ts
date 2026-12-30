import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import { loadReferencedCodes } from './account-references';
import { correctEntryDate } from './entry-date-fix';
import { addFixedAsset } from './fixed-asset-register';
import { emptyLine, type DraftLine } from './frequent-items';
import { buildManualEntry, saveManualEntry, type ManualEntryWrite } from './manual-entry';
import {
  completePending,
  deletePendingItem,
  deletePendingPhoto,
  listPendingPhotos,
  PendingItemGoneError,
  PendingItemInvalidError,
  PendingItemChangedError,
  pendingItemProblem,
  pendingPhotoEntryId,
  savePendingItem,
  updatePendingItem,
  type PendingItemInput,
  type PendingRef,
} from './pending-items';
import { reverseEntry } from './reverse';
import { initialState, pendingForm, type PendingForm } from './simple-entry';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import type { FixedAsset } from '../db/types';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const photo = (name = 'a.png') => new File([PNG], name, { type: 'image/png' });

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

function item(values: Partial<PendingItemInput> = {}): PendingItemInput {
  return {
    kind: 'expense',
    description: 'よく分からない支払',
    date: '2026-04-01',
    amount: '1200',
    form: form({ payment: '1110', rate: 0.1 }),
    ...values,
  };
}
// 画面が項目を開いた時点の更新日時
const ref = async (id: string) => ({
  id,
  updatedAt: (await db.pendingItems.get(id))?.updatedAt ?? 0,
});

const line = (values: Partial<DraftLine>): DraftLine => ({ ...emptyLine(), ...values });

function write(
  accountCode = '5200',
  amount = '1200',
  values: Partial<ManualEntryWrite> = {},
  description = '消耗品',
): ManualEntryWrite {
  return {
    ...buildManualEntry({
      date: '2026-04-01',
      description,
      department: '',
      debits: [line({ accountCode, amount, taxRate: 0.1 })],
      credits: [line({ accountCode: '1130', amount })],
      now: 1000,
    }),
    allowedFiledYears: [],
    ...values,
  };
}

const asset = (accountCode: string): FixedAsset => ({
  id: 'f1',
  name: 'パソコン',
  acquisitionDate: '2026-04-01',
  acquisitionCost: '250000',
  usefulLifeYears: 4,
  depreciationMethod: 'straight-line',
  accountCode,
});

describe('保存・更新・削除', () => {
  test('科目が無くても保存でき、入力した値と写真をそのまま開き直せる', async () => {
    const id = await savePendingItem(
      item({
        amount: '１，２００',
        form: form({
          creditSub: 's1',
          sharePercent: '30',
          invoice: 'no',
          withheld: '１０２',
          untaxed: '50',
          note: 'メモ',
        }),
      }),
      [photo()],
    );

    const row = (await db.pendingItems.get(id))!;
    expect(row).toMatchObject({
      type: 'undecided',
      amount: '1200',
      form: {
        creditSub: 's1',
        sharePercent: '30',
        invoice: 'no',
        withheld: '102',
        untaxed: '50',
        note: 'メモ',
      },
    });
    expect('accountCode' in row).toBe(false);
    const photos = await listPendingPhotos(id);
    expect(photos.map((p) => [p.entryId, p.fileName])).toEqual([[`pending:${id}`, 'a.png']]);
  });

  test('更新は指定の欄だけを書き、写真を足し、作成日時を保つ', async () => {
    const id = await savePendingItem(item({ form: form({ note: '前' }) }), [photo()]);
    const created = (await db.pendingItems.get(id))!.createdAt;

    await updatePendingItem(
      await ref(id),
      { ...item({ accountCode: '5200' }), status: 'confirmed' } as PendingItemInput,
      [photo('b.png')],
    );

    const row = (await db.pendingItems.get(id))!;
    expect(row).toMatchObject({ form: { note: '' }, accountCode: '5200', createdAt: created });
    expect('status' in row).toBe(false);
    expect((await listPendingPhotos(id)).map((p) => p.fileName).sort()).toEqual(['a.png', 'b.png']);
  });

  test('消えた項目の更新は作り直さない', async () => {
    const id = await savePendingItem(item());
    const opened = await ref(id);
    await deletePendingItem(opened);

    await expect(updatePendingItem(opened, item(), [photo()])).rejects.toThrow(
      PendingItemGoneError,
    );

    await expect(db.pendingItems.count()).resolves.toBe(0);
    await expect(db.attachments.count()).resolves.toBe(0);
  });

  test('削除は項目の写真も消し、仕訳の写真は残す', async () => {
    const id = await savePendingItem(item(), [photo()]);
    await saveManualEntry(
      write('5200', '1200', {
        attachments: [
          {
            id: 'kept',
            entryId: 'e0',
            blob: photo(),
            mimeType: 'image/png',
            fileName: 'k.png',
            createdAt: 1,
          },
        ],
      }),
    );

    await deletePendingItem(await ref(id));

    expect((await db.attachments.toArray()).map((a) => a.id)).toEqual(['kept']);
    await expect(db.pendingItems.count()).resolves.toBe(0);
  });

  test.each([
    ['descriptionTooLong', { description: 'あ'.repeat(201) }],
    ['descriptionUnsafe', { description: 'a\nb' }],
    ['noteTooLong', { form: form({ note: 'あ'.repeat(501) }) }],
    ['noteUnsafe', { form: form({ note: 'a‮b' }) }],
    ['amountInvalid', { amount: '-1' }],
    ['amountInvalid', { form: form({ withheld: '1.5' }) }],
    ['amountInvalid', { form: form({ untaxed: 'x' }) }],
    ['amountInvalid', { form: form({ interest: '-1' }) }],
    ['amountInvalid', { form: form({ ownUseAmount: '1e3' }) }],
    ['dateInvalid', { date: '2026-99-99' }],
  ] as const)('%s は保存しない', async (problem, values) => {
    expect(pendingItemProblem(item(values))).toBe(problem);
    await expect(savePendingItem(item(values))).rejects.toThrow(PendingItemInvalidError);
    await expect(db.pendingItems.count()).resolves.toBe(0);
  });

  test('上限ちょうどと空の日付は保存できる', () => {
    expect(
      pendingItemProblem(
        item({
          description: '𠮷'.repeat(200),
          form: form({ note: 'あ'.repeat(500) }),
          date: '',
          amount: '',
        }),
      ),
    ).toBeNull();
  });

  test('残した科目は使用中の科目として数える', async () => {
    await savePendingItem(item({ accountCode: '5280' }));

    const codes = await loadReferencedCodes(ACCOUNTS_2026, [undefined]);

    expect(codes.has('5280')).toBe(true);
  });
});

describe('記帳して完了する', () => {
  test('仕訳 1 件と写真 1 枚になり項目は消え、古い画面の 2 回目は何も書かない', async () => {
    const id = await savePendingItem(item({ description: '項目の摘要' }), [photo()]);
    const opened = await ref(id);
    const first = write('5200', '1200', { pending: opened });

    await saveManualEntry(first);

    expect((await db.attachments.toArray()).map((a) => a.entryId)).toEqual([first.entry.id]);
    await expect(db.pendingItems.count()).resolves.toBe(0);
    // 項目の値は仕訳へ写さない
    expect((await db.journalEntries.get(first.entry.id))!.description).toBe('消耗品');

    await expect(saveManualEntry(write('5200', '1200', { pending: opened }))).rejects.toThrow(
      PendingItemGoneError,
    );
    await expect(db.journalEntries.count()).resolves.toBe(1);
    await expect(db.journalLines.count()).resolves.toBe(2);
    await expect(db.attachments.count()).resolves.toBe(1);
  });

  test('同時に 2 回完了しても 1 回だけ記帳する', async () => {
    const id = await savePendingItem(item(), [photo()]);

    const opened = await ref(id);

    const results = await Promise.allSettled([
      saveManualEntry(write('5200', '1200', { pending: opened })),
      saveManualEntry(write('5200', '1200', { pending: opened })),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(db.journalEntries.count()).resolves.toBe(1);
    await expect(db.attachments.count()).resolves.toBe(1);
  });

  test('画面で足した写真と保存済みの写真の両方が仕訳に付く', async () => {
    const id = await savePendingItem(item(), [photo()]);
    const built = write('5200', '1200', { pending: await ref(id) });

    await saveManualEntry({
      ...built,
      attachments: [
        {
          id: 'new',
          entryId: built.entry.id,
          blob: photo(),
          mimeType: 'image/png',
          fileName: 'n.png',
          createdAt: 1,
        },
      ],
    });

    await expect(db.attachments.where('entryId').equals(built.entry.id).count()).resolves.toBe(2);
  });

  test('制限を超える摘要では完了せず、何も書かない', async () => {
    const id = await savePendingItem(item(), [photo()]);

    const opened = await ref(id);

    await expect(
      saveManualEntry(write('5200', '1200', { pending: opened }, 'あ'.repeat(201))),
    ).rejects.toThrow(PendingItemInvalidError);

    await expect(db.journalEntries.count()).resolves.toBe(0);
    await expect(db.pendingItems.count()).resolves.toBe(1);
    expect((await db.attachments.toArray()).map((a) => a.entryId)).toEqual([
      pendingPhotoEntryId(id),
    ]);
  });

  test('台帳の登録待ちの行は完了の対象にしない', async () => {
    await saveManualEntry(
      write('1510', '250000', { assetRegistration: { incomeType: 'business' } }),
    );
    const registration = (await db.pendingItems.toArray())[0]!;

    const opened = await ref(registration.id);

    await expect(saveManualEntry(write('5200', '1200', { pending: opened }))).rejects.toThrow(
      PendingItemGoneError,
    );

    await expect(db.pendingItems.count()).resolves.toBe(1);
  });

  test('取引の外では呼べない', async () => {
    await expect(
      completePending({ id: 'x', updatedAt: 0 }, { id: 'e', description: '' }),
    ).rejects.toThrow();
  });
});

describe('別の画面で変わった項目', () => {
  async function changed() {
    const id = await savePendingItem(item({ amount: '1500' }), [photo()]);
    const stale = await ref(id);
    await updatePendingItem(stale, item({ amount: '1800' }), [photo('b.png')]);
    const current = await db.pendingItems.get(id);
    const books = async () => [
      await db.pendingItems.toArray(),
      (await db.attachments.toArray()).map((a) => a.entryId),
      await db.journalEntries.count(),
    ];
    return { id, stale, current, books, before: await books() };
  }

  test.each([
    ['記帳', (stale: PendingRef) => saveManualEntry(write('5200', '1500', { pending: stale }))],
    ['置き直し', (stale: PendingRef) => updatePendingItem(stale, item(), [photo('c.png')])],
    ['削除', (stale: PendingRef) => deletePendingItem(stale)],
  ])('古い画面からの%sは何も書かない', async (_name, act) => {
    const { stale, books, before } = await changed();

    await expect(act(stale)).rejects.toThrow(PendingItemChangedError);

    expect(await books()).toEqual(before);
  });

  test('開き直せば記帳できる', async () => {
    const { id } = await changed();

    await saveManualEntry(write('5200', '1800', { pending: await ref(id) }));

    await expect(db.pendingItems.count()).resolves.toBe(0);
    await expect(db.journalEntries.count()).resolves.toBe(1);
  });
});

describe('固定資産台帳への登録待ち', () => {
  test('資産の借方を科目ごとに 1 件残し、所得区分は開き直しても残る', async () => {
    const written = write('1512', '250000', {
      assetRegistration: { incomeType: 'realEstate' },
    });

    await saveManualEntry(written);
    db.close();
    await db.open();

    const rows = await db.pendingItems.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'assetRegistration',
      accountCode: '1512',
      amount: '250000',
      date: '2026-04-01',
      description: '消耗品',
      entryId: written.entry.id,
      incomeType: 'realEstate',
    });
  });

  test.each(['1515', '5200'])('%s の借方には行を残さない', async (code) => {
    await saveManualEntry(write(code, '250000', { assetRegistration: { incomeType: 'business' } }));

    await expect(db.pendingItems.count()).resolves.toBe(0);
  });

  test('指定が無ければ行を残さない', async () => {
    await saveManualEntry(write('1510', '250000'));

    await expect(db.pendingItems.count()).resolves.toBe(0);
  });

  test('長い摘要は詰めて残し、仕訳はそのまま記帳する', async () => {
    const written = write(
      '1510',
      '250000',
      { assetRegistration: { incomeType: 'business' } },
      'あ'.repeat(300),
    );

    await saveManualEntry(written);

    expect((await db.pendingItems.toArray())[0]!.description).toBe('あ'.repeat(200));
    expect((await db.journalEntries.get(written.entry.id))!.description).toHaveLength(300);
  });

  test('仕訳を訂正すると登録待ちは消える', async () => {
    const written = write('1510', '250000', { assetRegistration: { incomeType: 'business' } });
    await saveManualEntry(written);

    await reverseEntry(written.entry.id);

    await expect(db.pendingItems.count()).resolves.toBe(0);
  });

  test('日付を直すと登録待ちと台帳の資産は新しい仕訳を指す', async () => {
    const written = write('1510', '250000', { assetRegistration: { incomeType: 'realEstate' } });
    await saveManualEntry(written);
    await db.journalEntries.update(written.entry.id, { date: '2026/4/1' });
    await db.fixedAssets.add({ ...asset('1510'), purchaseEntryId: written.entry.id });

    const { newEntryId } = await correctEntryDate(written.entry.id, '2026-04-02');

    expect((await db.pendingItems.toArray())[0]).toMatchObject({
      entryId: newEntryId,
      date: '2026-04-02',
      incomeType: 'realEstate',
    });
    expect((await db.fixedAssets.get('f1'))!.purchaseEntryId).toBe(newEntryId);
  });

  test('登録すると購入の仕訳を覚えて行を消し、2 回目は登録しない', async () => {
    const written = write('1510', '250000', { assetRegistration: { incomeType: 'business' } });
    await saveManualEntry(written);
    const registration = (await db.pendingItems.toArray())[0]!;

    await addFixedAsset(asset('1510'), registration.id);

    expect((await db.fixedAssets.get('f1'))!.purchaseEntryId).toBe(written.entry.id);
    await expect(db.pendingItems.count()).resolves.toBe(0);
    await expect(addFixedAsset({ ...asset('1510'), id: 'f2' }, registration.id)).rejects.toThrow(
      PendingItemGoneError,
    );
    await expect(db.fixedAssets.count()).resolves.toBe(1);
  });

  test('登録した資産は仕訳を訂正しても台帳に残る', async () => {
    const written = write('1510', '250000', { assetRegistration: { incomeType: 'business' } });
    await saveManualEntry(written);
    await addFixedAsset(asset('1510'), (await db.pendingItems.toArray())[0]!.id);

    await reverseEntry(written.entry.id);

    await expect(db.fixedAssets.count()).resolves.toBe(1);
  });

  test('項目の指定が無い登録は購入の仕訳を持たない', async () => {
    await addFixedAsset(asset('1510'));

    expect(await db.fixedAssets.get('f1')).toEqual(asset('1510'));
  });
});

describe('deletePendingPhoto', () => {
  test('選んだ 1 枚だけを外し、他の項目の写真は消さない', async () => {
    const id = await savePendingItem(item(), [photo('a.png'), photo('b.png')]);
    const other = await savePendingItem(item(), [photo('c.png')]);
    const [first] = await listPendingPhotos(id);
    const [foreign] = await listPendingPhotos(other);

    await deletePendingPhoto(id, foreign!.id);
    await deletePendingPhoto(id, first!.id);

    expect(await listPendingPhotos(id)).toHaveLength(1);
    expect(await listPendingPhotos(other)).toHaveLength(1);
  });

  test('項目が無ければ何も消さない', async () => {
    const id = await savePendingItem(item(), [photo()]);
    const [first] = await listPendingPhotos(id);
    await db.pendingItems.delete(id);

    await expect(deletePendingPhoto(id, first!.id)).rejects.toThrow(PendingItemGoneError);
    expect(await db.attachments.count()).toBe(1);
  });
});
