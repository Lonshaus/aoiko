import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildPayload } from '../backup';
import { db } from '../db/db';
import { restoreFromJson } from '../domain/restore';
import { toIndexable } from '../lib/decimal';
import { setSetting } from '../lib/settings';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { ledger } from './ledger.svelte';
// db.delete() を挟むと liveQuery が止まることがあるため、表を空にして使い回す。

const codes = () => ledger.accounts.map((a) => a.code);

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor タイムアウト（${label}）`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

function line(id: string, accountCode: string) {
  return {
    id,
    entryId: 'e1',
    side: 'debit' as const,
    accountCode,
    amount: '1',
    amountIndexed: toIndexable('1'),
    taxRate: 0,
    taxIncluded: true,
    invoiceCompliant: false,
  };
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  ledger.switchYear(2026);
  await waitFor(
    () => ledger.allAccounts.length === ACCOUNTS_2026.length && !codes().includes('5270'),
    '初期化',
  );
});

afterEach(() => {
  ledger.switchYear(2026);
});

describe('科目の一覧の追従', () => {
  test('非表示の科目を初めて使う仕訳が入ると、読み込み直さずに表示される', async () => {
    await db.journalLines.add(line('l1', '5270'));

    await waitFor(() => codes().includes('5270'), '5270');
  });

  test('仕訳の無い固定資産を登録すると、その科目が表示される', async () => {
    expect(codes()).not.toContain('1514');

    await db.fixedAssets.add({ id: 'f1', accountCode: '1514', acquisitionDate: '' } as never);

    await waitFor(() => codes().includes('1514'), '1514');
  });

  test('プロフィールの保存で表示が変わり、分類候補の一覧は変わらない', async () => {
    const selectable = ledger.selectableAccounts.map((a) => a.code);
    expect(selectable).toEqual(ledger.allAccounts.map((a) => a.code));

    await setSetting('accountProfile', { industries: [], stock: true });

    await waitFor(() => codes().includes('5020'), '5020');
    expect(ledger.accountProfile).toEqual({ industries: [], stock: true });
    expect(ledger.selectableAccounts.map((a) => a.code)).toEqual(selectable);
  });

  test('手動で切った科目は、表示の一覧にも分類候補にも出ない', async () => {
    await db.accounts.update(['5200', 2026], { isActive: false });

    await waitFor(() => !codes().includes('5200'), '5200');
    expect(ledger.selectableAccounts.map((a) => a.code)).not.toContain('5200');
    expect(ledger.allAccounts.map((a) => a.code)).toContain('5200');
  });

  test('年度の切り替えで、その年度の科目の指定に変わる', async () => {
    await db.accounts.bulkAdd(
      ACCOUNTS_2026.map((a) => ({
        ...a,
        year: 2027,
        ...(a.code === '5270' ? { isActive: true } : {}),
      })),
    );

    ledger.switchYear(2027);
    await waitFor(() => codes().includes('5270'), '2027');

    ledger.switchYear(2026);
    await waitFor(() => !codes().includes('5270'), '2026');
  });

  test('復元すると一覧が入れ替わる', async () => {
    await setSetting('accountProfile', { industries: ['design'] });
    await db.frequentItems.add({
      id: 'i1',
      name: '項目',
      accountCode: '5270',
      createdAt: 1,
      updatedAt: 1,
    });
    const payload = await buildPayload();
    await db.frequentItems.clear();
    await setSetting('accountProfile', { industries: [] });
    await waitFor(() => !codes().includes('1530') && !codes().includes('5270'), '消去');

    await restoreFromJson(JSON.parse(JSON.stringify(payload)));

    await waitFor(() => codes().includes('1530') && codes().includes('5270'), '復元');
    await waitFor(() => ledger.frequentItems.length === 1, '項目');
  });

  test('不動産の一覧には資産の科目があり、事業の収益・費用は無い', () => {
    const offered = ledger.groupedAccounts('realEstate').flatMap((g) => g.items.map((a) => a.code));

    expect(offered).toContain('1130');
    expect(offered).toContain('4210');
    expect(offered).not.toContain('4110');
    expect(offered).not.toContain('5200');
  });
});
