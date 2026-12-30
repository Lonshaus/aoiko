// 簡易入力から自分の項目を追加するダイアログ。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../../db/db';
import type { FrequentItem } from '../../db/types';
import { m } from '../../paraglide/messages';
import { ACCOUNTS_2026 } from '../../tax-schema/2026';
import { listedAccounts } from '../item-search';
import AddItemDialog from './AddItemDialog.svelte';

const mounted: { instance: Record<string, unknown>; container: HTMLElement }[] = [];
const settle = () => new Promise((r) => setTimeout(r, 60));

async function waitFor(predicate: () => unknown, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor タイムアウト: ${predicate.toString()}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  flushSync();
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]')!;
const nameField = () => dialog().querySelector<HTMLInputElement>('[name="addItemName"]')!;
const radios = () =>
  Array.from(dialog().querySelectorAll<HTMLInputElement>('input[name="addItemAccount"]'));
const radio = (code: string) => radios().find((r) => r.value === code)!;
const chosen = () => radios().find((r) => r.checked)?.value;
const alerts = () =>
  Array.from(dialog().querySelectorAll('[role="alert"]')).map((e) => e.textContent!.trim());
const button = (label: string) =>
  Array.from(dialog().querySelectorAll('button')).find((b) => b.textContent!.trim() === label)!;

async function open(
  props: { kind?: 'expense' | 'income'; name?: string; realEstate?: boolean } = {},
) {
  const onclose = vi.fn<() => void>();
  const onadded = vi.fn<(item: FrequentItem) => void>();
  const container = document.createElement('div');
  document.body.appendChild(container);
  mounted.push({
    instance: mount(AddItemDialog, {
      target: container,
      props: {
        kind: 'expense',
        name: '',
        realEstate: false,
        accounts: ACCOUNTS_2026,
        onclose,
        onadded,
        ...props,
      },
    }),
    container,
  });
  flushSync();
  await waitFor(() => dialog() !== null);
  return { onclose, onadded };
}

function type(value: string): void {
  nameField().value = value;
  nameField().dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
function choose(code: string): void {
  radio(code).click();
  flushSync();
}
function register(): void {
  button(m.frequent_items_register()).click();
}

beforeEach(async () => {
  await db.frequentItems.clear();
});

afterEach(async () => {
  for (const { instance, container } of mounted.splice(0)) {
    unmount(instance);
    container.remove();
  }
  await settle();
  vi.restoreAllMocks();
});

describe('自分の項目の追加', () => {
  test('検索欄の語を項目名に入れてフォーカスを当て、科目は選ばずに始める', async () => {
    await open({ name: '  推し活グッズ ' });

    expect(nameField().value).toBe('推し活グッズ');
    await waitFor(() => document.activeElement === nameField());
    expect(radios().length).toBeGreaterThan(0);
    expect(chosen()).toBeUndefined();
  });

  test.each(['expense', 'income'] as const)(
    '%s の選択肢は一覧の科目で、私用の支払いは支出だけに出す',
    async (kind) => {
      await open({ kind });

      const listed = listedAccounts(ACCOUNTS_2026, kind, false).flatMap((g) => g.items);
      expect(radios().map((r) => r.value)).toEqual([
        ...listed.map((a) => a.code),
        ...(kind === 'expense' ? ['1610'] : []),
      ]);
      expect(dialog().textContent).toContain(
        kind === 'expense' ? m.simple_item_add_which_expense() : m.simple_item_add_which_income(),
      );
      for (const account of listed) {
        expect(radio(account.code).parentElement!.textContent).toContain(
          m.simple_account_label({ account: account.name }),
        );
      }
    },
  );

  test('不動産所得を使うときは、事業と不動産の見出しで分ける', async () => {
    await open({ realEstate: true });

    const legends = Array.from(dialog().querySelectorAll('legend'))
      .filter((l) => !l.classList.contains('sr-only'))
      .map((l) => l.textContent!.trim());
    expect(legends).toEqual([
      m.simple_item_add_which_expense(),
      m.journal_form_income_type_business(),
      m.journal_form_income_type_real_estate(),
    ]);
  });

  test.each<[string, string, string, () => string]>([
    ['項目名が空', '  ', '5200', () => m.frequent_items_error_name_required()],
    ['項目名が長すぎる', 'あ'.repeat(61), '5200', () => m.frequent_items_error_name_too_long()],
    [
      '使えない文字',
      `家${String.fromCharCode(0x202e)}賃`,
      '5200',
      () => m.frequent_items_error_name_unsafe(),
    ],
    ['同じ名前', '登録済み', '5200', () => m.frequent_items_error_name_duplicate()],
    ['科目が未選択', '推し活グッズ', '', () => m.simple_item_add_error_which()],
  ])('%sと伝え、入力を残す', async (_label, name, code, message) => {
    const existing = {
      id: 'x',
      name: '登録済み',
      accountCode: '5200',
      createdAt: 1,
      updatedAt: 1,
    };
    await db.frequentItems.put(existing);
    const { onadded, onclose } = await open();
    type(name);
    if (code !== '') {
      choose(code);
    }

    register();

    await waitFor(() => alerts().length > 0);
    expect(alerts()).toEqual([message()]);
    expect(nameField().value).toBe(name);
    expect(chosen()).toBe(code === '' ? undefined : code);
    expect(onadded).not.toHaveBeenCalled();
    expect(onclose).not.toHaveBeenCalled();
    expect(await db.frequentItems.toArray()).toEqual([existing]);
  });

  test('名前と科目だけの項目を保存して、保存した行を返す', async () => {
    const { onadded } = await open();
    type('推し活グッズ');
    choose('1610');

    register();

    await waitFor(() => onadded.mock.calls.length > 0);
    const rows = await db.frequentItems.toArray();
    expect(rows).toEqual([onadded.mock.calls[0]![0]]);
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'accountCode',
      'createdAt',
      'id',
      'name',
      'updatedAt',
    ]);
    expect(rows[0]).toMatchObject({ name: '推し活グッズ', accountCode: '1610' });
  });

  test('キャンセルでは何も書かない', async () => {
    const { onclose, onadded } = await open({ name: '推し活グッズ' });
    choose('5200');

    button(m.common_cancel()).click();
    flushSync();

    await waitFor(() => onclose.mock.calls.length > 0);
    await settle();
    expect(onadded).not.toHaveBeenCalled();
    expect(await db.frequentItems.count()).toBe(0);
  });

  test('続けて 2 回送っても 1 件だけ保存し、保存中はボタンを押せない', async () => {
    const { onadded } = await open({ name: '推し活グッズ' });
    choose('5200');
    const form = dialog().querySelector('form')!;
    const send = () => form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

    send();
    send();
    flushSync();
    expect(button(m.frequent_items_register()).disabled).toBe(true);

    await waitFor(() => onadded.mock.calls.length > 0);
    await settle();
    flushSync();
    expect(onadded).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([]);
    expect(await db.frequentItems.count()).toBe(1);
  });

  test('保存できなかった理由を伝え、入力を残す', async () => {
    vi.spyOn(db.frequentItems, 'put').mockRejectedValue(new DOMException('write', 'UnknownError'));
    const { onadded } = await open({ name: '推し活グッズ' });
    choose('5200');

    register();

    await waitFor(() => alerts().length > 0);
    expect(alerts()).toEqual([m.common_storage_write_failed()]);
    expect(nameField().value).toBe('推し活グッズ');
    expect(chosen()).toBe('5200');
    expect(onadded).not.toHaveBeenCalled();
    expect(button(m.frequent_items_register()).disabled).toBe(false);
  });
});
