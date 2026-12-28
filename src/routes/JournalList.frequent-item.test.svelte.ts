// 展開した仕訳から「よく使う項目」を登録できること。仕訳は読むだけ。
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import type { LineSide } from '../db/types';
import { toIndexable } from '../lib/decimal';
import { m } from '../paraglide/messages';
import { ledger } from '../stores/ledger.svelte';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import JournalList from './JournalList.svelte';

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  flushSync();
}

async function seed(
  id: string,
  specs: [LineSide, string][],
  extra: Record<string, string> = {},
): Promise<void> {
  const year = ledger.currentYear;
  await db.journalEntries.add({
    id,
    date: `${year}-${String(new Date().getMonth() + 1).padStart(2, '0')}-15`,
    year,
    description: id,
    status: 'confirmed',
    source: 'manual',
    createdAt: 1,
    confirmedAt: 1,
  });
  await db.journalLines.bulkAdd(
    specs.map(([side, accountCode]) => ({
      id: `${id}-${side}`,
      entryId: id,
      side,
      accountCode,
      amount: '1000',
      amountIndexed: toIndexable('1000'),
      taxRate: 0,
      taxIncluded: true,
      invoiceCompliant: false,
      ...(side === 'debit' ? extra : {}),
    })),
  );
}

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await waitFor(() => ledger.allAccounts.length === ACCOUNTS_2026.length);
  await seed('家賃', [
    ['debit', '5260'],
    ['credit', '1130'],
  ]);
  await seed('返金', [
    ['debit', '1130'],
    ['credit', '5200'],
  ]);
  await seed(
    '補助あり',
    [
      ['debit', '5150'],
      ['credit', '1110'],
    ],
    { subAccountId: 's1' },
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(JournalList, { target: container, props: {} });
});

afterEach(() => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
});

async function expand(description: string): Promise<void> {
  await waitFor(() => (container!.textContent ?? '').includes(description));
  const row = Array.from(container!.querySelectorAll('tbody tr')).find((tr) =>
    (tr.textContent ?? '').includes(description),
  ) as HTMLElement;
  row.click();
  await new Promise((r) => setTimeout(r, 80));
  flushSync();
}

const button = (root: ParentNode, label: string) =>
  Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);

const body = <T extends HTMLElement>(selector: string) => document.body.querySelector<T>(selector)!;

describe('仕訳一覧から項目を登録する', () => {
  test('条件に合わない仕訳にはボタンを出さない', async () => {
    await expand('返金');

    expect(button(container!, m.journal_list_save_item())).toBeUndefined();
  });

  test('金額は初めは登録せず、摘要を項目名にして登録する。仕訳は変わらない', async () => {
    const before = await db.journalLines.toArray();
    await expand('家賃');
    button(container!, m.journal_list_save_item())!.click();
    await waitFor(() => body('[name="frequentItemName"]') !== null);

    expect(body<HTMLInputElement>('[name="frequentItemName"]').value).toBe('家賃');
    expect(body<HTMLInputElement>('[name="frequentItemAmount"]').value).toBe('');
    expect(document.body.textContent).not.toContain(m.frequent_items_extras_note());
    button(document.body, m.frequent_items_register())!.click();
    await waitFor(() => (container!.textContent ?? '').includes(m.frequent_items_saved()));

    const [item] = await db.frequentItems.toArray();
    expect(item).toMatchObject({
      name: '家賃',
      accountCode: '5260',
      paymentAccountCode: '1130',
      taxRate: 0,
    });
    expect(item).not.toHaveProperty('amount');
    expect(await db.journalLines.toArray()).toEqual(before);
  });

  test('金額を選べば登録し、登録されない内容があれば知らせる', async () => {
    await expand('補助あり');
    button(container!, m.journal_list_save_item())!.click();
    await waitFor(() => body('[name="frequentItemUseAmount"]') !== null);

    expect(document.body.textContent).toContain(m.frequent_items_extras_note());
    body<HTMLInputElement>('[name="frequentItemUseAmount"]').click();
    flushSync();
    expect(body<HTMLInputElement>('[name="frequentItemAmount"]').value).toBe('1000');
    button(document.body, m.frequent_items_register())!.click();
    await waitFor(() => (container!.textContent ?? '').includes(m.frequent_items_saved()));

    expect(await db.frequentItems.toArray()).toMatchObject([{ amount: '1000' }]);
  });
});
