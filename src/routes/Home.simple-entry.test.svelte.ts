// ホームの記帳欄を画面の操作で通す。簡易入力の手順、借方・貸方の入力との受け渡し、保留中の項目。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { newId } from '../lib/id';
import { takeAssetPrefill } from '../lib/asset-prefill';
import { takeSettingsTarget } from '../lib/settings-target';
import { fullError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
// happy-dom の Blob は fake-indexeddb の structured clone で中身を失うため、Node 組込みの Blob を使う。
// Dexie は読み込み時の Blob を覚えるので、Dexie を読み込む間だけ差しておく。
vi.stubGlobal('Blob', NodeBlob);
const { db } = await import('../db/db');
const { createDraftInvoice, issueInvoice } = await import('../domain/invoice');
const { savePendingItem, updatePendingItem } = await import('../domain/pending-items');
const { initialState, pendingForm } = await import('../domain/simple-entry');
const { openAssetRegistration } = await import('../components/simple-entry/open-asset');
const { setSetting } = await import('../lib/settings');
const { ledger } = await import('../stores/ledger.svelte');
const { entryDraft } = await import('../stores/entry-draft.svelte');
const { default: Home } = await import('./Home.svelte');
const { default: JournalEntryForm } = await import('./JournalEntryForm.svelte');
const { default: Settings } = await import('./Settings.svelte');
vi.unstubAllGlobals();

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pngFile = (name: string) =>
  new NodeFile([PNG], name, { type: 'image/png' }) as unknown as File;
const mounted: { instance: Record<string, unknown>; container: HTMLElement }[] = [];
let originalScrollIntoView: typeof Element.prototype.scrollIntoView;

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
function show(component: Component<Record<string, never>>): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  mounted.push({ instance: mount(component, { target: container, props: {} }), container });
  flushSync();
  return container;
}

beforeEach(async () => {
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${newId()}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  await db.delete();
  await db.open();
  await db.accounts.bulkPut(ACCOUNTS_2026.map((a) => ({ ...a })));
  await setSetting('currentYear', 2026);
  await setSetting('entryFormMode', 'simple');
  await setSetting('skipAttachmentConfirm', true);
  await waitFor(() => ledger.currentYear === 2026 && ledger.allAccounts.length > 0);
  await waitFor(() => ledger.entryFormMode === 'simple' && ledger.frequentItems.length === 0);
  originalScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
  for (const { instance, container } of mounted.splice(0)) {
    unmount(instance);
    container.remove();
  }
  entryDraft.take();
  takeAssetPrefill();
  takeSettingsTarget();
  // 画面を閉じても続く読み取りが、閉じたデータベースに当たらないように待つ
  await new Promise((r) => setTimeout(r, 200));
  Element.prototype.scrollIntoView = originalScrollIntoView;
  vi.restoreAllMocks();
});

const simple = (c: HTMLElement) =>
  c.querySelector<HTMLFormElement>('[data-testid="simple-entry-form"]');
const detailed = (c: HTMLElement) =>
  c.querySelector<HTMLInputElement>('[name="entryDate"]')?.closest('form') ?? null;
function button(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label,
  );
}
function press(root: ParentNode, label: string): void {
  const found = button(root, label);
  expect(found, label).toBeDefined();
  found!.click();
  flushSync();
}
function option(root: ParentNode, label: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll<HTMLButtonElement>('li button')).find((b) =>
    b.textContent!.includes(label),
  );
  expect(found, label).toBeDefined();
  return found!;
}
function radio(root: ParentNode, name: string, value: string): HTMLInputElement {
  const found = root.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`);
  expect(found, `${name}=${value}`).not.toBeNull();
  return found!;
}
function choose(root: ParentNode, name: string, value: string): void {
  radio(root, name, value).click();
  flushSync();
}
function type(root: ParentNode, name: string, value: string): void {
  const el = root.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  expect(el, name).not.toBeNull();
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
const valueOf = (root: ParentNode, name: string) =>
  root.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value;
const checked = (root: ParentNode, name: string) =>
  root.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ??
  Array.from(root.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)).find(
    (i) => i.checked,
  )?.value;
function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  flushSync();
}
async function attach(root: HTMLElement, name = 'receipt.png'): Promise<void> {
  const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = pngFile(name);
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  const before = root.querySelectorAll('img[alt]').length;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => root.querySelectorAll('img[alt]').length > before);
}
// 検索して語を選び、支払方法と金額を入れる
async function fillExpense(
  form: HTMLFormElement,
  query: string,
  word: string,
  payment: string,
  amount: string,
): Promise<void> {
  type(form, 'simpleSearch', query);
  option(form, word).click();
  flushSync();
  choose(form, 'simplePayment', payment);
  type(form, 'simple-amount', amount);
  await settle();
}
// 保留中の項目は簡易入力で開くので、借方・貸方の入力へは切り替えて移る
async function decideInDetailed(c: HTMLElement, name: string): Promise<HTMLFormElement> {
  press(c, m.simple_pending_decide_label({ name }));
  await waitFor(() => simple(c));
  press(simple(c)!, m.simple_mode_detailed());
  await waitFor(() => detailed(c));
  return detailed(c)!;
}
const lines = async () =>
  (await db.journalLines.toArray()).map((l) => `${l.side} ${l.accountCode} ${l.amount}`).sort();
async function issue(): Promise<string> {
  const vendorId = newId();
  await db.vendors.add({ id: vendorId, name: '取引先A' });
  const draft = createDraftInvoice('invoice', vendorId, '2026-03-01');
  draft.lineItems = [
    { id: newId(), name: '制作費', quantity: '1', unitPrice: '100000', taxRate: 0.1 },
  ];
  return (await issueInvoice(draft, 'INV')).id;
}

describe('簡易入力', () => {
  test('検索から選んで記帳し、保存の後も簡易入力のまま、よく使う項目への登録を出す', async () => {
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    await fillExpense(form, '文房具', '文房具', '1110', '1,100');
    expect(valueOf(form, 'simpleDescription')).toBe('文房具');
    submit(form);
    await waitFor(() => form.textContent!.includes(m.simple_saved()));
    expect(await lines()).toEqual(['credit 1110 1100', 'debit 5200 1100']);
    expect(button(form, m.frequent_items_save_title())).toBeDefined();
    expect((await db.settings.get('entryFormMode'))?.value).toBe('simple');
  });

  test('手順の次へと戻る：内容と支払方法が決まるまで次へ進めない', async () => {
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    const current = () =>
      Array.from(form.querySelectorAll('section[data-step]'))
        .find((s) => !s.classList.contains('hidden'))!
        .getAttribute('data-step');
    const next = () => button(form, m.simple_next())!;
    expect(current()).toBe('1');
    press(form, m.simple_next());
    expect(current()).toBe('2');
    expect(next().disabled).toBe(true);
    type(form, 'simpleSearch', '文房具');
    option(form, '文房具').click();
    flushSync();
    press(form, m.simple_next());
    expect(current()).toBe('3');
    expect(next().disabled).toBe(true);
    choose(form, 'simplePayment', '1110');
    press(form, m.simple_next());
    expect(current()).toBe('4');
    press(form, m.simple_back());
    expect(current()).toBe('3');
    expect(checked(form, 'simplePayment')).toBe('1110');
  });

  test('表示を切った科目は、戻して使うかを尋ねる', async () => {
    await db.accounts.where('[code+year]').equals(['5200', 2026]).modify({ isActive: false });
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    await fillExpense(form, '文房具', '文房具', '1110', '100');
    await waitFor(() => button(form, m.simple_inactive_show()));
    expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    press(form, m.simple_inactive_show());
    await waitFor(() => !button(form, m.simple_inactive_show()));
    expect((await db.accounts.where('[code+year]').equals(['5200', 2026]).first())?.isActive).toBe(
      true,
    );
  });

  test('本則課税では請求書の有無に答えるまで保存できない', async () => {
    await setSetting('taxRegistration', 'taxable');
    await waitFor(() => ledger.invoiceSettings.taxRegistration === 'taxable');
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    await fillExpense(form, '文房具', '文房具', '1110', '100');
    const save = () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(save().disabled).toBe(true);
    choose(form, 'simpleInvoiceAnswer', 'yes');
    expect(save().disabled).toBe(false);
  });

  test('10 万円以上の資産は登録待ちを残し、設定の固定資産の欄から登録できる', async () => {
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    await fillExpense(form, 'パソコン', 'パソコン', '1130', '250000');
    choose(form, 'simpleBusinessOnly', 'yes');
    choose(form, 'simpleIsAsset', 'yes');
    submit(form);
    await waitFor(() => button(form, m.simple_register_asset()));
    expect(await lines()).toEqual(['credit 1130 250000', 'debit 1510 250000']);
    const [row] = await db.pendingItems.toArray();
    expect(row).toMatchObject({ type: 'assetRegistration', incomeType: 'business' });
    press(form, m.simple_register_asset());
    expect(window.location.pathname).toBe('/settings');

    const settings = show(Settings);
    await waitFor(() => valueOf(settings, 'assetTitle') === 'パソコン');
    const asset = settings.querySelector<HTMLInputElement>('[name="assetTitle"]')!.closest('form')!;
    expect(valueOf(asset, 'assetAcquisitionCost')).toBe('250000');
    expect(valueOf(asset, 'assetAccount')).toBe('1510');
    expect(settings.textContent).toContain(m.settings_asset_from_purchase({ name: 'パソコン' }));
    submit(asset);
    await waitFor(async () => (await db.fixedAssets.count()) === 1);
    await settle();
    const [registered] = await db.fixedAssets.toArray();
    expect(registered).toMatchObject({
      name: 'パソコン',
      acquisitionCost: '250000',
      accountCode: '1510',
      purchaseEntryId: (await db.journalEntries.toArray())[0]!.id,
    });
    expect(await db.pendingItems.count()).toBe(0);
  });

  test('買った自転車は耐用年数 2 年で欄に入り、取り消すと 4 年に戻る', async () => {
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    await fillExpense(form, '自転車', '自転車', '1130', '120000');
    choose(form, 'simpleBusinessOnly', 'yes');
    choose(form, 'simpleIsAsset', 'yes');
    submit(form);
    await waitFor(() => button(form, m.simple_register_asset()));
    press(form, m.simple_register_asset());

    const settings = show(Settings);
    await waitFor(() => valueOf(settings, 'assetTitle') === '自転車');
    expect(valueOf(settings, 'assetAccount')).toBe('1514');
    expect(valueOf(settings, 'assetUsefulLife')).toBe('2');
    press(settings, m.settings_asset_from_purchase_cancel());
    expect(valueOf(settings, 'assetUsefulLife')).toBe('4');
  });
});

describe('入力の切り替え', () => {
  test('簡易入力の内容は借方・貸方の入力へ渡り、戻すと同じ内容になる', async () => {
    const c = show(Home);
    await waitFor(() => simple(c));
    await fillExpense(simple(c)!, '文房具', '文房具', '1110', '1100');
    choose(c, 'entryFormMode', 'detailed');
    await waitFor(() => detailed(c));
    const form = detailed(c)!;
    expect(valueOf(form, 'debit-account-0')).toBe('5200');
    expect(valueOf(form, 'credit-account-0')).toBe('1110');
    expect(valueOf(form, 'debit-amount-0')).toBe('1100');
    expect(valueOf(form, 'entryDescription')).toBe('文房具');
    await waitFor(async () => (await db.settings.get('entryFormMode'))?.value === 'detailed');
    choose(c, 'entryFormMode', 'simple');
    await waitFor(() => simple(c));
    expect(valueOf(simple(c)!, 'simple-amount')).toBe('1100');
    expect(checked(simple(c)!, 'simplePayment')).toBe('1110');
    expect(valueOf(simple(c)!, 'simpleDescription')).toBe('文房具');
  });

  test('表せない入力は確かめてから捨てる', async () => {
    await setSetting('entryFormMode', 'detailed');
    await waitFor(() => ledger.entryFormMode === 'detailed');
    const c = show(Home);
    await waitFor(() => detailed(c));
    type(detailed(c)!, 'entryDescription', '複合');
    press(detailed(c)!, m.journal_form_add_debit());
    choose(c, 'entryFormMode', 'simple');
    await waitFor(() => document.body.textContent!.includes(m.simple_switch_desc()));
    expect(detailed(c)).not.toBeNull();
    press(document.body, m.simple_switch_discard());
    await waitFor(() => simple(c));
    expect(valueOf(simple(c)!, 'simpleDescription')).toBe('');
  });

  test('借方・貸方の入力を開くボタンは、保存した入力方法を変えない', async () => {
    const c = show(Home);
    await waitFor(() => simple(c));
    await fillExpense(simple(c)!, '車検', '車検', '1130', '90000');
    press(simple(c)!, m.simple_open_detailed());
    await waitFor(() => detailed(c));
    expect(valueOf(detailed(c)!, 'debit-amount-0')).toBe('90000');
    expect((await db.settings.get('entryFormMode'))?.value).toBe('simple');
  });
});

describe('請求書の入金', () => {
  for (const source of ['word', 'history', 'frequent', 'list'] as const) {
    test(`${source} で売上高に着いても、どの取引かを尋ねる`, async () => {
      await issue();
      if (source === 'history') {
        await db.journalEntries.add({
          id: 'old',
          date: '2026-02-01',
          year: 2026,
          description: '月次の仕事',
          status: 'confirmed',
          source: 'manual',
          createdAt: 1,
          confirmedAt: 1,
        });
        const line = {
          entryId: 'old',
          amount: '100',
          amountIndexed: '00000000000100',
          taxIncluded: true,
          invoiceCompliant: false,
        };
        await db.journalLines.bulkAdd([
          { ...line, id: 'd', side: 'debit', accountCode: '1130', taxRate: 0 },
          { ...line, id: 'c', side: 'credit', accountCode: '4110', taxRate: 0.1 },
        ]);
      }
      if (source === 'frequent') {
        await db.frequentItems.add({
          id: 'f',
          name: '月次の仕事',
          accountCode: '4110',
          createdAt: 1,
          updatedAt: 1,
        });
        await waitFor(() => ledger.frequentItems.length === 1);
      }
      const c = show(Home);
      await waitFor(() => simple(c));
      const form = simple(c)!;
      choose(form, 'simpleKind', 'income');
      if (source === 'word') {
        type(form, 'simpleSearch', '工事代金');
        option(form, '工事代金').click();
      } else if (source === 'frequent') {
        press(form, '月次の仕事');
      } else if (source === 'history') {
        type(form, 'simpleSearch', '月次の仕事');
        await waitFor(() => form.textContent!.includes(m.simple_source_history()));
        option(form, m.simple_source_history()).click();
      } else {
        press(form, m.simple_search_list_open());
        option(form, '仕事や商品の販売で受け取るお金').click();
      }
      flushSync();
      await waitFor(() => form.querySelector('[name="simpleIncomeSource"]'));
    });
  }

  test('請求書を選ぶと入金を記帳し、借方・貸方への引き継ぎは無い', async () => {
    const invoiceId = await issue();
    const entries = await db.journalEntries.count();
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    choose(form, 'simpleKind', 'income');
    type(form, 'simpleSearch', '工事代金');
    option(form, '工事代金').click();
    flushSync();
    choose(form, 'simpleIncomeSource', 'invoice');
    await waitFor(() => form.querySelector('[name="simpleInvoice"]'));
    expect(button(form, m.simple_mode_detailed())).toBeUndefined();
    expect(button(form, m.simple_later())).toBeUndefined();
    choose(form, 'simpleInvoice', invoiceId);
    choose(form, 'simplePayment', '1130');
    type(form, 'simple-amount', '99790');
    type(form, 'simple-withheld', '10210');
    await settle();
    submit(form);
    await waitFor(() => form.textContent!.includes(m.simple_saved()));
    expect(await db.journalEntries.count()).toBe(entries + 1);
    expect((await db.arApEntries.toArray())[0]!.paidAmount).toBe('110000');
    const credits = (await db.journalLines.toArray()).filter(
      (l) => l.accountCode === '4110' && l.side === 'credit',
    );
    expect(credits).toHaveLength(1);
  });

  test('入金の途中で切り替えると確かめ、借方・貸方は空で何も書かない', async () => {
    const invoiceId = await issue();
    const before = [await db.journalEntries.count(), await db.arApEntries.toArray()];
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    choose(form, 'simpleKind', 'income');
    type(form, 'simpleSearch', '工事代金');
    option(form, '工事代金').click();
    flushSync();
    choose(form, 'simpleIncomeSource', 'invoice');
    await waitFor(() => form.querySelector('[name="simpleInvoice"]'));
    choose(form, 'simpleInvoice', invoiceId);
    choose(c, 'entryFormMode', 'detailed');
    await waitFor(() => document.body.textContent!.includes(m.simple_switch_desc()));
    press(document.body, m.simple_switch_discard());
    await waitFor(() => detailed(c));
    expect(valueOf(detailed(c)!, 'entryDescription')).toBe('');
    expect(valueOf(detailed(c)!, 'credit-account-0')).toBe('');
    expect([await db.journalEntries.count(), await db.arApEntries.toArray()]).toEqual(before);
  });
});

describe('保留中の項目', () => {
  const photos = async (entryId: string) =>
    (await db.attachments.where('entryId').equals(entryId).toArray()).length;

  test('手順 2 で置いた項目を開き直すと、入れた値と写真がそのまま出る', async () => {
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    type(form, 'simpleSearch', 'よく分からない支払い');
    type(form, 'simple-amount', '3980');
    await attach(form);
    press(form, m.simple_later());
    await waitFor(() => c.querySelector('[data-testid="pending-items"]'));
    const [row] = await db.pendingItems.toArray();
    expect(row).toMatchObject({ description: 'よく分からない支払い', amount: '3980' });
    expect(row!.accountCode).toBeUndefined();
    press(c, m.simple_pending_decide_label({ name: 'よく分からない支払い' }));
    await waitFor(() => valueOf(simple(c)!, 'simple-amount') === '3980');
    await waitFor(() => simple(c)!.querySelector('img[alt="receipt.png"]'));
    expect(valueOf(simple(c)!, 'simpleDescription')).toBe('よく分からない支払い');
  });

  test('写真のある項目を借方・貸方の入力で記帳すると、仕訳は 1 件で写真も 1 枚。古い画面の 2 回目は何も書かない', async () => {
    const id = await savePendingItem(
      {
        kind: 'expense',
        description: '保留の支払い',
        date: '2026-03-02',
        amount: '500',
        accountCode: '5200',
        form: {
          ...pendingForm(initialState('')),
          payment: '1110',
          selection: { type: 'account', code: '5200' },
        },
      },
      [pngFile('p.png')],
    );
    await waitFor(() => ledger.pendingItems.length === 1);
    const open = async () => {
      const c = show(Home);
      await waitFor(() => c.querySelector('[data-testid="pending-items"]'));
      await decideInDetailed(c, '保留の支払い');
      return c;
    };
    const first = await open();
    const second = await open();
    await waitFor(() => first.querySelector('img[alt="p.png"]'));
    expect(valueOf(first, 'debit-account-0')).toBe('5200');
    submit(detailed(first)!);
    await waitFor(async () => (await db.journalEntries.count()) === 1);
    await settle();
    const [entry] = await db.journalEntries.toArray();
    expect(await db.pendingItems.count()).toBe(0);
    expect(await photos(entry!.id)).toBe(1);
    expect(await db.attachments.count()).toBe(1);
    submit(detailed(second)!);
    await waitFor(() => second.textContent!.includes(m.pending_error_gone()));
    expect(await db.journalEntries.count()).toBe(1);
  });

  test('後で決めた新しい売上を請求書の入金として記帳すると、1 件だけ書いて写真が移る', async () => {
    const invoiceId = await issue();
    const entries = await db.journalEntries.count();
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    choose(form, 'simpleKind', 'income');
    type(form, 'simpleSearch', '振り込まれたお金');
    type(form, 'simple-amount', '110000');
    await attach(form);
    press(form, m.simple_later());
    await waitFor(() => c.querySelector('[data-testid="pending-items"]'));
    press(c, m.simple_pending_decide_label({ name: '振り込まれたお金' }));
    await waitFor(() => valueOf(simple(c)!, 'simple-amount') === '110000');
    const reopened = simple(c)!;
    press(reopened, m.simple_search_list_open());
    option(reopened, '仕事や商品の販売で受け取るお金').click();
    flushSync();
    choose(reopened, 'simpleIncomeSource', 'invoice');
    await waitFor(() => reopened.querySelector('[name="simpleInvoice"]'));
    choose(reopened, 'simpleInvoice', invoiceId);
    choose(reopened, 'simplePayment', '1130');
    await waitFor(() => reopened.querySelector('img[alt="receipt.png"]'));
    submit(reopened);
    await waitFor(() => reopened.textContent!.includes(m.simple_saved()));
    expect(await db.journalEntries.count()).toBe(entries + 1);
    expect(await db.pendingItems.count()).toBe(0);
    expect((await db.arApEntries.toArray())[0]!.paidAmount).toBe('110000');
    const receipt = (await db.journalEntries.toArray()).find((e) => e.settlement !== undefined)!;
    expect(await photos(receipt.id)).toBe(1);
    expect(await db.attachments.count()).toBe(1);
    submit(reopened);
    await settle();
    expect(await db.journalEntries.count()).toBe(entries + 1);
  });

  test('項目は確かめてから削除し、写真も消える。登録待ちの行は固定資産の欄へ送る', async () => {
    await savePendingItem(
      {
        kind: 'expense',
        description: '消す項目',
        date: '2026-03-02',
        amount: '',
        form: pendingForm(initialState('')),
      },
      [pngFile('p.png')],
    );
    await db.pendingItems.add({
      id: 'asset',
      type: 'assetRegistration',
      kind: 'expense',
      description: '台帳待ち',
      date: '2026-03-02',
      amount: '200000',
      accountCode: '1510',
      entryId: 'e',
      createdAt: 2,
      updatedAt: 2,
    });
    await waitFor(() => ledger.pendingItems.length === 2);
    const c = show(Home);
    await waitFor(() => c.querySelector('[data-testid="pending-items"]'));
    press(c, m.simple_pending_delete_label({ name: '消す項目' }));
    await waitFor(() => document.body.textContent!.includes(m.simple_pending_delete_desc()));
    press(document.querySelector('[role="alertdialog"]')!, m.simple_pending_delete());
    await waitFor(async () => (await db.pendingItems.count()) === 1);
    expect(await db.attachments.count()).toBe(0);
    press(c, m.simple_pending_register_label({ name: '台帳待ち' }));
    expect(takeAssetPrefill()).toBe('asset');
    expect(takeSettingsTarget()).toBe('assets');
  });
});

describe('保留にした固定資産の購入', () => {
  const registrations = async () =>
    (await db.pendingItems.toArray()).filter((r) => r.type === 'assetRegistration');

  test.each([
    ['パソコン', 'パソコン', undefined, '1510', 'business'],
    ['給湯器の交換', '給湯器の交換', 'upgrade', '1512', 'realEstate'],
  ] as const)(
    '%s を借方・貸方の入力で記帳しても、登録待ちが残る',
    async (query, label, answer, code, incomeType) => {
      await setSetting('realEstateIncomeEnabled', true);
      await waitFor(() => ledger.realEstateIncomeEnabled);
      const c = show(Home);
      await waitFor(() => simple(c));
      const form = simple(c)!;
      type(form, 'simpleSearch', query);
      option(form, label).click();
      flushSync();
      if (answer !== undefined) {
        choose(form, 'simpleQuestion-0', answer);
      }
      choose(form, 'simplePayment', '1130');
      type(form, 'simple-amount', '250000');
      choose(form, 'simpleBusinessOnly', 'yes');
      choose(form, 'simpleIsAsset', 'yes');
      press(form, m.simple_later());
      await waitFor(() => c.querySelector('[data-testid="pending-items"]'));
      radio(c, 'entryFormMode', 'detailed').click();
      await waitFor(() => detailed(c));
      await decideInDetailed(c, label);
      await waitFor(() => valueOf(detailed(c)!, 'debit-account-0') === code);
      submit(detailed(c)!);
      await waitFor(async () => (await db.journalEntries.count()) === 1);
      await settle();
      expect(await lines()).toEqual(['credit 1130 250000', `debit ${code} 250000`]);
      expect(await registrations()).toMatchObject([{ accountCode: code, incomeType }]);
    },
  );
});

describe('読めない保留中の項目', () => {
  test.each(['simple', 'detailed'] as const)(
    '%s の入力で開くと知らせて、科目を推測しない',
    async (mode) => {
      await db.pendingItems.add({
        id: 'broken',
        type: 'undecided',
        kind: 'expense',
        description: '壊れた項目',
        date: '2026-03-02',
        amount: '500',
        form: {
          ...pendingForm(initialState('')),
          payment: '1130',
          selection: { type: 'word', id: 'no-such-word', answers: [] },
        },
        createdAt: 1,
        updatedAt: 1,
      });
      await setSetting('entryFormMode', mode);
      await waitFor(() => ledger.entryFormMode === mode && ledger.pendingItems.length === 1);
      const c = show(Home);
      await waitFor(() => c.querySelector('[data-testid="pending-items"]'));
      press(c, m.simple_pending_decide_label({ name: '壊れた項目' }));
      await waitFor(() => c.textContent!.includes(m.simple_pending_unreadable()));
      const save = simple(c)!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      expect(save.disabled).toBe(true);
      if (mode === 'detailed') {
        press(simple(c)!, m.simple_mode_detailed());
        await waitFor(() => detailed(c));
        expect(valueOf(detailed(c)!, 'debit-account-0')).toBe('');
      }
    },
  );
});

describe('焦点', () => {
  test('候補を選ぶ・選び直す・入力方法を切り替えると、新しい内容へ移る', async () => {
    const c = show(Home);
    await waitFor(() => simple(c));
    await settle();
    expect(document.activeElement).toBe(document.body);
    const form = simple(c)!;
    type(form, 'simpleSearch', '文房具');
    option(form, '文房具').focus();
    option(form, '文房具').click();
    await waitFor(() => document.activeElement?.hasAttribute('data-selected'));
    button(form, m.simple_change())!.focus();
    press(form, m.simple_change());
    await waitFor(() => document.activeElement?.getAttribute('name') === 'simpleSearch');
    radio(c, 'entryFormMode', 'detailed').click();
    await waitFor(() => detailed(c)?.querySelector('h2') === document.activeElement);
    // 続けて切り替えると、前の保存が後から届いて表示が 1 度戻るので、届くまで待つ
    await settle();
    radio(c, 'entryFormMode', 'simple').click();
    await waitFor(() => simple(c)?.querySelector('h2') === document.activeElement);
  });
});

describe('請求書の入金中の案内', () => {
  test('借方・貸方の入力を開くボタンを出さない', async () => {
    await issue();
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    choose(form, 'simpleKind', 'income');
    type(form, 'simpleSearch', '売上');
    option(form, '売上').click();
    flushSync();
    choose(form, 'simpleIncomeSource', 'new');
    await waitFor(() => button(form, m.simple_open_detailed()));
    choose(form, 'simpleIncomeSource', 'invoice');
    expect(button(form, m.simple_open_detailed())).toBeUndefined();
  });
});

describe('固定資産の追加', () => {
  test('続けて 2 回押しても 1 件で、登録済みの知らせを出さない', async () => {
    await db.pendingItems.add({
      id: 'asset',
      type: 'assetRegistration',
      kind: 'expense',
      description: 'パソコン',
      date: '2026-03-02',
      amount: '250000',
      accountCode: '1510',
      entryId: 'e',
      createdAt: 1,
      updatedAt: 1,
    });
    openAssetRegistration('asset');
    const settings = show(Settings);
    await waitFor(() => valueOf(settings, 'assetTitle') === 'パソコン');
    const form = settings.querySelector<HTMLInputElement>('[name="assetTitle"]')!.closest('form')!;
    submit(form);
    submit(form);
    await waitFor(async () => (await db.fixedAssets.count()) === 1);
    await settle();
    expect(await db.fixedAssets.count()).toBe(1);
    expect(settings.textContent).not.toContain(m.pending_error_gone());
  });
});

describe('別の画面で変わった保留中の項目', () => {
  test.each(['simple', 'detailed'] as const)(
    '%s の入力で記帳すると知らせて、入力を残し何も書かない',
    async (mode) => {
      const input = {
        kind: 'expense' as const,
        description: '保留の支払い',
        date: '2026-03-02',
        amount: '1500',
        accountCode: '5200',
        form: {
          ...pendingForm(initialState('')),
          payment: '1110',
          selection: { type: 'account' as const, code: '5200' },
        },
      };
      const id = await savePendingItem(input);
      await setSetting('entryFormMode', mode);
      await waitFor(() => ledger.entryFormMode === mode && ledger.pendingItems.length === 1);
      const c = show(Home);
      await waitFor(() => c.querySelector('[data-testid="pending-items"]'));
      if (mode === 'simple') {
        press(c, m.simple_pending_decide_label({ name: '保留の支払い' }));
      } else {
        await decideInDetailed(c, '保留の支払い');
      }
      const form = () => (mode === 'simple' ? simple(c)! : detailed(c)!);
      const field = mode === 'simple' ? 'simple-amount' : 'debit-amount-0';
      await waitFor(() => valueOf(form(), field) === '1500');
      const opened = (await db.pendingItems.get(id))!;
      await updatePendingItem(opened, { ...input, amount: '1800' });

      submit(form() as HTMLFormElement);

      await waitFor(() => c.textContent!.includes(m.pending_error_changed()));
      expect(valueOf(form(), field)).toBe('1500');
      expect(await db.journalEntries.count()).toBe(0);
      expect((await db.pendingItems.get(id))!.amount).toBe('1800');
    },
  );
});

describe('手数料を引かれた入金の引き継ぎ', () => {
  test('手数料の請求書の答えは、借方・貸方の入力でも同じに記帳する', async () => {
    await setSetting('taxRegistration', 'taxable');
    await setSetting('taxFilingMethod', 'general');
    await waitFor(() => ledger.invoiceSettings.taxFilingMethod === 'general');
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    choose(form, 'simpleKind', 'income');
    type(form, 'simpleSearch', '売上');
    option(form, '売上').click();
    flushSync();
    choose(form, 'simpleIncomeSource', 'booked');
    choose(form, 'simplePayment', '1130');
    type(form, 'simple-amount', '100000');
    type(form, 'simple-fee', '440');
    choose(form, 'simpleFeeInvoice', 'transport');
    radio(c, 'entryFormMode', 'detailed').click();
    await waitFor(() => detailed(c));
    submit(detailed(c)!);
    await waitFor(() => detailed(c) && valueOf(detailed(c)!, 'entryDescription') === '');
    const fee = (await db.journalLines.toArray()).find((l) => l.accountCode === '5910');
    expect(fee).toMatchObject({ amount: '440', invoiceCompliant: true });
  });
});

describe('簡易入力から自分の項目を追加', () => {
  const NAME = '推し活グッズ';
  const dialog = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]');
  const choices = () =>
    Array.from(
      dialog()!.querySelectorAll<HTMLInputElement>('input[name="addItemAccount"]'),
      (r) => r.value,
    );
  const notices = (form: HTMLElement) =>
    Array.from(form.querySelectorAll('section[data-step="2"] [role="status"]')).filter(
      (e) => e.textContent!.trim() === m.frequent_items_saved(),
    ).length;
  const selected = (form: HTMLElement) => form.querySelector<HTMLElement>('[data-selected]');
  const items = () => db.frequentItems.toArray();
  async function openHome(): Promise<HTMLFormElement> {
    const c = show(Home);
    await waitFor(() => simple(c));
    return simple(c)!;
  }
  async function openAdd(form: HTMLFormElement): Promise<void> {
    press(form, m.simple_item_add());
    await waitFor(() => dialog());
  }
  // 名前を省くと、検索欄から入った名前のまま登録する
  async function addItem(form: HTMLFormElement, code: string, name?: string): Promise<void> {
    await openAdd(form);
    if (name !== undefined) {
      type(dialog()!, 'addItemName', name);
    }
    choose(dialog()!, 'addItemAccount', code);
    press(dialog()!, m.frequent_items_register());
    await waitFor(() => dialog() === null && selected(form));
  }
  function ownSection(form: HTMLElement): string[] | undefined {
    const section = Array.from(form.querySelectorAll('section section')).find(
      (s) => s.querySelector('h4')?.textContent?.trim() === m.frequent_items_title(),
    );
    return (
      section &&
      Array.from(section.querySelectorAll('li button > span:first-child > span:first-child'), (s) =>
        s.textContent!.trim(),
      )
    );
  }
  const item = (id: string, name: string, accountCode: string) => ({
    id,
    name,
    accountCode,
    createdAt: 1,
    updatedAt: 1,
  });

  test('見つからない名前から追加して記帳すると、選んだ科目と項目名の摘要で入る', async () => {
    const form = await openHome();
    type(form, 'simpleSearch', NAME);
    expect(form.textContent).toContain(m.simple_search_none());

    await openAdd(form);
    expect(valueOf(dialog()!, 'addItemName')).toBe(NAME);
    choose(dialog()!, 'addItemAccount', '5200');
    press(dialog()!, m.frequent_items_register());
    await waitFor(() => dialog() === null && selected(form));

    await waitFor(() => document.activeElement === selected(form));
    expect(valueOf(form, 'simpleDescription')).toBe(NAME);
    choose(form, 'simplePayment', '1110');
    type(form, 'simple-amount', '1200');
    await settle();
    submit(form);
    await waitFor(() => form.textContent!.includes(m.simple_saved()));

    expect(await lines()).toEqual(['credit 1110 1200', 'debit 5200 1200']);
    expect((await db.journalEntries.toArray()).map((e) => e.description)).toEqual([NAME]);
    expect((await items()).map((i) => [i.name, i.accountCode])).toEqual([[NAME, '5200']]);
  });

  test('追加の前に入れた支払方法・日付・金額・写真・自分の摘要は残る', async () => {
    const form = await openHome();
    await fillExpense(form, '文房具', '文房具', '1130', '1500');
    type(form, 'simpleDate', '2026-06-30');
    type(form, 'simpleDescription', '自分で書いた摘要');
    await attach(form);
    press(form, m.simple_change());
    type(form, 'simpleSearch', NAME);

    await addItem(form, '5200');

    expect(checked(form, 'simplePayment')).toBe('1130');
    expect(valueOf(form, 'simpleDate')).toBe('2026-06-30');
    expect(valueOf(form, 'simple-amount')).toBe('1500');
    expect(valueOf(form, 'simpleDescription')).toBe('自分で書いた摘要');
    expect(form.querySelectorAll('img[alt="receipt.png"]')).toHaveLength(1);
  });

  test('追加した項目は一覧の先頭と検索に出て、次の取引でも選べる', async () => {
    await db.frequentItems.bulkAdd([item('in', '原稿料', '4110'), item('old', '家賃', '5260')]);
    await waitFor(() => ledger.frequentItems.length === 2);
    const form = await openHome();
    type(form, 'simpleSearch', 'べつの語');
    await addItem(form, '5200', NAME);
    await waitFor(() => ledger.frequentItems.length === 3);

    press(form, m.simple_change());
    expect(valueOf(form, 'simpleSearch')).toBe(NAME);
    press(form, m.simple_search_list_open());
    // 収入の項目は、支出の一覧に出さない
    expect(ownSection(form)).toEqual(
      ledger.frequentItems.map((i) => i.name).filter((n) => n !== '原稿料'),
    );
    expect(ownSection(form)).toContain(NAME);
    expect(form.querySelector('section section')!.querySelector('h4')?.textContent?.trim()).toBe(
      m.frequent_items_title(),
    );
    const found = form.querySelector(`ul[aria-label="${m.simple_search_results()}"]`)!;
    expect(option(found, NAME).textContent).toContain(m.simple_source_frequent());

    option(form, NAME).click();
    flushSync();
    choose(form, 'simplePayment', '1110');
    type(form, 'simple-amount', '300');
    await settle();
    submit(form);
    await waitFor(() => form.textContent!.includes(m.simple_saved()));
    // 次の取引は一覧から選ぶ
    press(form, m.simple_search_list_open());
    const row = Array.from(
      form.querySelectorAll<HTMLButtonElement>('section section li button'),
    ).find((b) => b.textContent!.includes(NAME))!;
    row.click();
    flushSync();
    expect(selected(form)).not.toBeNull();
    expect(valueOf(form, 'simpleDescription')).toBe(NAME);
    expect(form.textContent).toContain(m.simple_account_label({ account: '消耗品費' }));
  });

  test('収入では収入の科目だけを出し、やめると追加のボタンへ戻る', async () => {
    const form = await openHome();
    choose(form, 'simpleKind', 'income');

    await openAdd(form);
    expect(choices()).toEqual(['4110', '4910']);
    expect(dialog()!.textContent).toContain(m.simple_item_add_which_income());
    press(dialog()!, m.common_cancel());

    await waitFor(() => dialog() === null);
    await waitFor(() => document.activeElement === button(form, m.simple_item_add()));
    expect(await items()).toEqual([]);
  });

  test('仕入の返金には追加のボタンが無く、自分の項目を選んでも返金のまま', async () => {
    await db.frequentItems.add(item('own', NAME, '5200'));
    await waitFor(() => ledger.frequentItems.length === 1);
    const form = await openHome();
    expect(button(form, m.simple_item_add())).toBeDefined();
    choose(form, 'simpleKind', 'movement');
    choose(form, 'simpleMovement', 'purchaseRefund');
    expect(form.querySelector('[name="simpleSearch"]')).not.toBeNull();
    expect(button(form, m.simple_item_add())).toBeUndefined();

    press(form, m.simple_search_list_open());
    expect(ownSection(form)).toEqual([NAME]);
    option(form, NAME).click();
    flushSync();

    expect(checked(form, 'simpleKind')).toBe('movement');
    expect(checked(form, 'simpleMovement')).toBe('purchaseRefund');
    expect(selected(form)).not.toBeNull();
    expect(valueOf(form, 'simpleDescription')).toBe(m.simple_description_refund({ name: NAME }));
  });

  test('別の科目や登録した項目を選んだ後は、登録の案内を出さない', async () => {
    await db.frequentItems.add(item('own', '家賃', '5260'));
    await waitFor(() => ledger.frequentItems.length === 1);
    const form = await openHome();
    type(form, 'simpleSearch', NAME);
    await addItem(form, '5200');
    expect(notices(form)).toBe(1);
    press(form, m.simple_change());
    type(form, 'simpleSearch', '文房具');
    option(form, '文房具').click();
    flushSync();
    expect(selected(form)).not.toBeNull();
    expect(notices(form)).toBe(0);
    press(form, m.simple_change());
    type(form, 'simpleSearch', '品');
    await addItem(form, '5200');
    expect(notices(form)).toBe(1);
    press(form, '家賃');
    expect(notices(form)).toBe(0);
  });

  test('記帳の直後に項目を追加すると、案内は登録のものだけを出す', async () => {
    const form = await openHome();
    await fillExpense(form, '文房具', '文房具', '1110', '100');
    submit(form);
    await waitFor(() => form.textContent!.includes(m.simple_saved()));
    type(form, 'simpleSearch', NAME);
    await addItem(form, '5200');
    expect(notices(form)).toBe(1);
    expect(form.textContent).not.toContain(m.simple_saved());
  });

  test.each(['一覧', '検索', 'ボタン'])(
    '支払方法の無い項目を%sから選んでも、支払方法と書いた摘要は残る',
    async (how) => {
      await db.frequentItems.add(item('own', NAME, '5200'));
      await waitFor(() => ledger.frequentItems.length === 1);
      const form = await openHome();
      await fillExpense(form, '文房具', '文房具', '1130', '1500');
      type(form, 'simpleDescription', '自分で書いた摘要');
      if (how === 'ボタン') {
        press(form, NAME);
      } else {
        press(form, m.simple_change());
        type(form, 'simpleSearch', how === '検索' ? NAME : '');
        if (how === '一覧') {
          press(form, m.simple_search_list_open());
        }
        option(form, NAME).click();
        flushSync();
      }
      await settle();
      expect(checked(form, 'simplePayment')).toBe('1130');
      expect(valueOf(form, 'simpleDescription')).toBe('自分で書いた摘要');
      expect(form.textContent).toContain(m.simple_account_label({ account: '消耗品費' }));
    },
  );

  test('登録の案内は、選び直し・区分の切り替え・クリア・記帳で消える', async () => {
    const form = await openHome();
    let count = 0;
    const add = async () => {
      expect(notices(form)).toBe(0);
      type(form, 'simpleSearch', `品${++count}`);
      await addItem(form, '5200');
      expect(notices(form)).toBe(1);
    };

    await add();
    press(form, m.simple_change());
    expect(notices(form)).toBe(0);

    await add();
    choose(form, 'simpleKind', 'income');
    expect(notices(form)).toBe(0);
    choose(form, 'simpleKind', 'expense');

    await add();
    press(form, m.journal_form_clear());
    await waitFor(() => selected(form) === null);

    await add();
    choose(form, 'simplePayment', '1110');
    type(form, 'simple-amount', '100');
    await settle();
    submit(form);
    await waitFor(() => form.textContent!.includes(m.simple_saved()));
    expect(notices(form)).toBe(0);
  });
});

describe('保存先が満杯のとき', () => {
  test('記帳の書き込みが失敗したら容量不足の文言を出し、何も保存せず入力を残す', async () => {
    const c = show(Home);
    await waitFor(() => simple(c));
    const form = simple(c)!;
    await fillExpense(form, '文房具', '文房具', '1110', '1500');
    vi.spyOn(db.journalLines, 'bulkAdd').mockRejectedValue(fullError());

    submit(form);

    await waitFor(() => form.textContent!.includes(m.common_storage_full()));
    expect(await db.journalEntries.count()).toBe(0);
    expect(await db.journalLines.count()).toBe(0);
    expect(valueOf(form, 'simple-amount')).toBe('1500');
  });
});
