import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { m } from '../paraglide/messages';
import { ledger } from '../stores/ledger.svelte';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import FrequentItems from './FrequentItems.svelte';

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;
let ondelete: ReturnType<typeof vi.fn<(name: string, run: () => Promise<void>) => void>>;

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

function type(name: string, text: string): void {
  const el = q<HTMLInputElement>(`[name="${name}"]`);
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
// テスト環境は option の :checked を解決せず先頭の選択肢を返すため、選んだ option を返させる
function choose(name: string, value: string): void {
  const select = q<HTMLSelectElement>(`select[name="${name}"]`);
  select.dispatchEvent(new Event('focus'));
  flushSync();
  const option = Array.from(select.options).find((o) => o.value === value)!;
  option.selected = true;
  const query = select.querySelector.bind(select);
  select.querySelector = ((s: string) =>
    s === ':checked' ? option : query(s)) as typeof select.querySelector;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

function offered(name: string): string[] {
  const select = q<HTMLSelectElement>(`select[name="${name}"]`);
  select.dispatchEvent(new Event('focus'));
  flushSync();
  return Array.from(select.options).map((o) => o.value);
}

const button = (label: string) =>
  Array.from(container!.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;

async function submit(): Promise<void> {
  q<HTMLFormElement>('form').dispatchEvent(new Event('submit', { cancelable: true }));
  await new Promise((r) => setTimeout(r, 60));
  flushSync();
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await waitFor(
    () =>
      ledger.accounts.some((a) => a.code === '5200') &&
      ledger.frequentItems.length === 0 &&
      !ledger.realEstateIncomeEnabled,
  );
  ondelete = vi.fn<(name: string, run: () => Promise<void>) => void>();
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(FrequentItems, { target: container, props: { ondelete } });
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

describe('設定のよく使う項目', () => {
  test('入力の誤りは理由を出して登録しない', async () => {
    await submit();
    expect(container!.textContent).toContain(m.frequent_items_error_name_required());

    type('frequentItemName', '家賃');
    await submit();
    expect(container!.textContent).toContain(m.frequent_items_error_account_required());
    expect(await db.frequentItems.count()).toBe(0);
  });

  test('追加・編集・削除ができる', async () => {
    type('frequentItemName', '家賃');
    choose('frequentItemAccount', '5260');
    choose('frequentItemPayment', '1130');
    type('frequentItemAmount', '80000');
    await submit();
    await waitFor(() => ledger.frequentItems.length === 1);
    expect(q('li').textContent).toContain('5260 地代家賃');
    expect(q<HTMLInputElement>('[name="frequentItemName"]').value).toBe('');

    button(m.settings_action_edit()).click();
    flushSync();
    expect(q<HTMLInputElement>('[name="frequentItemAmount"]').value).toBe('80000');
    type('frequentItemName', '事務所の家賃');
    await submit();
    await waitFor(() => ledger.frequentItems[0]?.name === '事務所の家賃');
    expect(ledger.frequentItems).toHaveLength(1);

    button(m.settings_action_delete()).click();
    expect(ondelete).toHaveBeenCalledWith('事務所の家賃', expect.any(Function));
    expect(await db.frequentItems.count()).toBe(1);
    await ondelete.mock.calls[0]![1]();
    expect(await db.frequentItems.count()).toBe(0);
  });

  test('不動産の科目は、不動産所得の設定が有効なときだけ選べる', async () => {
    expect(offered('frequentItemAccount')).not.toContain('4210');

    await setSetting('realEstateIncomeEnabled', true);
    await waitFor(() => ledger.realEstateIncomeEnabled);

    expect(offered('frequentItemAccount')).toContain('4210');
  });

  test('非表示の科目も選択肢に出し、手動で切った科目は出さない', async () => {
    expect(ledger.accounts.map((a) => a.code)).not.toContain('5270');
    for (const name of ['frequentItemAccount', 'frequentItemPayment']) {
      expect(offered(name)).toContain('5270');
    }

    await db.accounts.update(['5270', 2026], { isActive: false });
    await waitFor(() => !ledger.selectableAccounts.some((a) => a.code === '5270'));

    for (const name of ['frequentItemAccount', 'frequentItemPayment']) {
      expect(offered(name)).not.toContain('5270');
    }
  });
});
