import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { m } from '../paraglide/messages';
import { ledger } from '../stores/ledger.svelte';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import AccountProfileForm from './AccountProfileForm.svelte';

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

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

const q = <T extends HTMLElement>(selector: string) => container!.querySelector<T>(selector)!;
const industry = (id: string) => q<HTMLInputElement>(`[name="profileIndustry-${id}"]`);
const answered = (question: string) =>
  q<HTMLInputElement>(`[name="profileQuestion-${question}"]:checked`).value;

function click(el: HTMLElement): void {
  el.click();
  flushSync();
}

function answer(question: string, value: string): void {
  click(q(`[name="profileQuestion-${question}"][value="${value}"]`));
}

const button = (label: string) =>
  Array.from(container!.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;

function listed(id: 'appear' | 'disappear'): string[] {
  return Array.from(container!.querySelectorAll(`[data-testid="account-profile-${id}"] li`)).map(
    (li) => li.textContent!.trim().split(' ')[0]!,
  );
}

async function preview(): Promise<void> {
  click(button(m.account_profile_preview()));
  await waitFor(() => container!.querySelector('[data-testid="account-profile-preview"]') !== null);
}

const visible = () => ledger.accounts.map((a) => a.code);

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await waitFor(
    () =>
      ledger.allAccounts.length === ACCOUNTS_2026.length &&
      ledger.accountProfile === undefined &&
      !visible().includes('5020'),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(AccountProfileForm, { target: container, props: {} });
  flushSync();
});

afterEach(() => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
});

describe('業種と質問の入力', () => {
  test('業種の既定の回答は未回答の質問にだけ入り、答えは置き換えない', () => {
    expect(answered('stock')).toBe('');
    click(industry('retail'));
    expect(answered('stock')).toBe('yes');

    answer('stock', 'no');
    click(industry('food'));
    expect(answered('stock')).toBe('no');
    expect(answered('staff')).toBe('');
  });

  test('確認に出る科目は、適用した後の実際の差と同じ', async () => {
    await db.journalLines.add({
      id: 'l',
      entryId: 'e',
      side: 'credit',
      accountCode: '2160',
      amount: '1',
      amountIndexed: '00000000000001.00',
      taxRate: 0,
      taxIncluded: true,
      invoiceCompliant: false,
    });
    const before = visible();
    click(industry('design'));
    click(industry('retail'));
    answer('loans', 'no');

    await preview();
    const appear = listed('appear');
    const disappear = listed('disappear');
    expect(await getSetting('accountProfile')).toBeUndefined();
    click(button(m.account_profile_apply()));
    await waitFor(() => visible().includes('1530'));

    expect(await getSetting('accountProfile')).toEqual({
      industries: ['design', 'retail'],
      stock: true,
      loans: false,
    });
    expect(visible().filter((c) => !before.includes(c))).toEqual(appear);
    expect(before.filter((c) => !visible().includes(c))).toEqual(disappear);
    // 使っている借入金は、「いいえ」でも残る
    expect(visible()).toContain('2160');
    expect(container!.textContent).toContain(m.account_profile_saved());
    expect(industry('design').checked).toBe(true);
  });

  test('差が無ければそう表示し、回答は保存できる', async () => {
    answer('bills', 'no');

    await preview();
    expect(container!.textContent).toContain(m.account_profile_no_change());
    click(button(m.account_profile_apply()));
    await waitFor(() => ledger.accountProfile !== undefined);

    expect(await getSetting('accountProfile')).toEqual({ industries: [], bills: false });
  });

  test('回答をすべて消すときも、差を確認してから保存する', async () => {
    await setSetting('accountProfile', { industries: ['design'] });
    await waitFor(() => industry('design').checked);

    click(button(m.account_profile_clear()));
    await waitFor(() => listed('disappear').length > 0);

    expect(listed('disappear')).toEqual(['1530', '5180']);
    expect(await getSetting('accountProfile')).toEqual({ industries: ['design'] });
    click(button(m.account_profile_apply()));
    await waitFor(() => !visible().includes('1530'));
    expect(await getSetting('accountProfile')).toEqual({ industries: [] });
  });

  test('入力を変えると、古い確認は消える', async () => {
    await preview();

    click(industry('it'));

    expect(container!.querySelector('[data-testid="account-profile-preview"]')).toBeNull();
  });

  test('科目が読み直されても、編集中の入力は残る', async () => {
    click(industry('it'));

    await db.accounts.update(['5270', 2026], { isActive: true });
    await waitFor(() => visible().includes('5270'));

    expect(industry('it').checked).toBe(true);
  });
});
