// ホームの記帳欄は、計算に使う読み込みがそろってから出す。届くのが遅い場合と読めない場合を扱う。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PendingItem } from '../db/types';
import { ACCOUNTS_2026 } from '../tax-schema/2026';

type Database = typeof import('../db/db').db;
type Read = (original: () => Promise<unknown>) => Promise<unknown>;
type Part =
  'year' | 'accounts' | 'subAccounts' | 'ratios' | 'invoiceSettings' | 'realEstate' | 'mode';

const SETTING_KEYS: Record<Exclude<Part, 'subAccounts'>, string> = {
  year: 'currentYear',
  accounts: 'accountProfile',
  ratios: 'homeOfficeAccountRatios',
  invoiceSettings: 'taxRegistration',
  realEstate: 'realEstateIncomeEnabled',
  mode: 'entryFormMode',
};
const PARTS: Part[] = [...(Object.keys(SETTING_KEYS) as Part[]), 'subAccounts'];

let close: (() => void) | undefined;
let originalScrollIntoView: typeof Element.prototype.scrollIntoView;
let gates: (() => void)[] = [];

const settle = () => new Promise((r) => setTimeout(r, 100));
async function waitFor(predicate: () => unknown, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor タイムアウト: ${predicate.toString()}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}
// 放すまで読み取りを返さない。放した後は素通しする
function makeGate() {
  const held: (() => void)[] = [];
  let open = false;
  const release = () => {
    open = true;
    for (const run of held.splice(0)) {
      run();
    }
  };
  gates.push(release);
  return {
    hold: ((original) =>
      open ? original() : new Promise((resolve) => held.push(() => resolve(original())))) as Read,
    release,
  };
}
function interceptSetting(db: Database, key: string, read: Read, firstOnly = false) {
  const get = db.settings.get.bind(db.settings);
  let calls = 0;
  vi.spyOn(db.settings, 'get').mockImplementation(((name: 'currentYear') => {
    if (name !== key || (firstOnly && calls++ > 0)) {
      return get(name);
    }
    return read(() => get(name));
  }) as unknown as typeof db.settings.get);
}
// その部分を受け持つ購読の読み取りだけを差し替える
function intercept(db: Database, part: Part, read: Read) {
  if (part === 'subAccounts') {
    const orderBy = db.subAccounts.orderBy.bind(db.subAccounts);
    vi.spyOn(db.subAccounts, 'orderBy').mockImplementation(((index: string) => ({
      toArray: () => read(() => orderBy(index).toArray()),
    })) as unknown as typeof db.subAccounts.orderBy);
    return;
  }
  // 家事按分の比率は科目の読み込みも読むので、最初の 1 回（比率の購読）だけにする
  interceptSetting(db, SETTING_KEYS[part], read, part === 'ratios');
}
// ストアと画面を読み直して、作った直後からの読み込みを扱う
async function load({
  year = 2027,
  mode = 'simple',
  before,
}: {
  year?: number;
  mode?: 'simple' | 'detailed';
  before?: (db: Database) => void | Promise<void>;
} = {}) {
  vi.resetModules();
  const { db } = await import('../db/db');
  await db.delete();
  await db.open();
  close = () => db.close();
  await db.accounts.bulkAdd([
    ...ACCOUNTS_2026.map((a) => ({ ...a })),
    ...ACCOUNTS_2026.map((a) => ({
      ...a,
      year: 2027,
      ...(a.code === '5200' ? { isActive: false } : {}),
    })),
  ]);
  await db.subAccounts.add({ id: 'sub', accountCode: '5140', name: '回線' });
  await db.settings.bulkPut(
    Object.entries({
      currentYear: year,
      entryFormMode: mode,
      homeOfficeAccountRatios: { '5140': '0.5' },
      taxRegistration: 'taxable',
      realEstateIncomeEnabled: true,
    }).map(([key, value]) => ({ key, value, updatedAt: 1 })),
  );
  await before?.(db);
  const { ledger } = await import('../stores/ledger.svelte');
  const { flushSync, mount, unmount } = await import('svelte');
  const { m } = await import('../paraglide/messages');
  const { entryDraft } = await import('../stores/entry-draft.svelte');
  const { default: Home } = await import('./Home.svelte');

  const container = document.createElement('div');
  document.body.appendChild(container);
  const instance = mount(Home, { target: container, props: {} });
  flushSync();
  let left = false;
  const leave = () => {
    if (!left) {
      left = true;
      unmount(instance);
      container.remove();
    }
  };
  close = () => {
    leave();
    entryDraft.take();
    db.close();
  };

  const form = () =>
    container.querySelector<HTMLElement>('[data-testid="simple-entry-form"]') ??
    container.querySelector<HTMLInputElement>('[name="entryDate"]')?.closest('form') ??
    null;
  const textOf = (role: string) =>
    Array.from(container.querySelectorAll(`[role="${role}"]`), (e) => e.textContent?.trim());
  const loading = () => textOf('status').includes(m.home_entry_loading());
  const alert = () =>
    Array.from(container.querySelectorAll<HTMLElement>('[role="alert"]')).find((e) =>
      e.textContent!.includes(m.home_entry_failed()),
    );
  const appears = async () => {
    await waitFor(() => form() !== null);
    flushSync();
  };
  return { db, ledger, m, flushSync, entryDraft, container, form, loading, alert, appears, leave };
}
type Loaded = Awaited<ReturnType<typeof load>>;

const ARRIVED: Record<Part, (ledger: Loaded['ledger']) => boolean> = {
  year: (ledger) => ledger.currentYear === 2027,
  accounts: (ledger) =>
    ledger.allAccounts.length > 0 && ledger.allAccounts[0]!.year === ledger.currentYear,
  subAccounts: (ledger) => ledger.subAccounts.length === 1,
  ratios: (ledger) => ledger.homeOfficeRatios['5140'] === '0.5',
  invoiceSettings: (ledger) => ledger.invoiceSettings.taxRegistration === 'taxable',
  realEstate: (ledger) => ledger.realEstateIncomeEnabled,
  mode: (ledger) => ledger.entryFormMode !== null,
};
// 止めた部分以外が届くのを待つ。比率は科目の読み込みも読むので、止めても科目は届く
async function othersArrive(loaded: Loaded, part: Part): Promise<void> {
  await waitFor(() => PARTS.every((p) => p === part || ARRIVED[p](loaded.ledger)));
  await settle();
  loaded.flushSync();
}
function type(loaded: Loaded, name: string, value: string): void {
  const el = loaded.container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  loaded.flushSync();
}
const valueOf = (loaded: Loaded, name: string) =>
  loaded.container.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value;

beforeEach(() => {
  originalScrollIntoView = Element.prototype.scrollIntoView;
});

afterEach(async () => {
  for (const release of gates.splice(0)) {
    release();
  }
  // 放した読み取りや画面の後続の読み取りが、閉じたデータベースに当たらないように待つ
  await new Promise((r) => setTimeout(r, 200));
  close?.();
  close = undefined;
  Element.prototype.scrollIntoView = originalScrollIntoView;
  vi.restoreAllMocks();
});

describe('記帳欄を出すまでの読み込み', { timeout: 20_000 }, () => {
  test.each(PARTS)('%s が届くまで記帳欄を出さず、届くと出す', async (part) => {
    const gate = makeGate();
    const loaded = await load({ before: (db) => intercept(db, part, gate.hold) });
    await othersArrive(loaded, part);
    expect(loaded.form()).toBeNull();
    expect(loaded.loading()).toBe(true);
    expect(loaded.alert()).toBeUndefined();

    gate.release();
    await loaded.appears();
    expect(loaded.loading()).toBe(false);
  });

  test.each(PARTS)('%s を読めないと、記帳欄の代わりに再読み込みを出す', async (part) => {
    const loaded = await load({
      before: (db) => intercept(db, part, () => Promise.reject(new Error('読めない'))),
    });
    await othersArrive(loaded, part);
    expect(loaded.form()).toBeNull();
    expect(loaded.loading()).toBe(false);
    const reload = vi.spyOn(location, 'reload').mockImplementation(() => {});
    const button = loaded.alert()!.querySelector('button')!;
    expect(button.textContent?.trim()).toBe(loaded.m.error_reload());
    button.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('処理年度が 2027 なら、記帳欄が出た時点で 2027 年分だけ切った科目が切れている', async () => {
    const year = makeGate();
    const accounts2027 = makeGate();
    const loaded = await load({
      mode: 'detailed',
      before: (db) => {
        interceptSetting(db, 'currentYear', year.hold);
        const where = db.accounts.where.bind(db.accounts) as (q: unknown) => {
          toArray: () => Promise<unknown>;
        };
        vi.spyOn(db.accounts, 'where').mockImplementation(((query: { year?: number }) => {
          const found = where(query);
          return query.year === 2027
            ? { toArray: () => accounts2027.hold(() => found.toArray()) }
            : found;
        }) as unknown as typeof db.accounts.where);
      },
    });
    // 先に既定の年度の科目が届いてから、処理年度が届く順にする
    await waitFor(() => loaded.ledger.accounts.some((a) => a.code === '5200'));
    await settle();
    year.release();
    await waitFor(() => loaded.ledger.currentYear === 2027);
    await settle();
    loaded.flushSync();
    expect(loaded.form()).toBeNull();

    accounts2027.release();
    await loaded.appears();
    const codes = Array.from(
      loaded.container.querySelectorAll<HTMLOptionElement>('[name="debit-account-0"] option'),
      (o) => o.value,
    );
    expect(codes).toContain('5140');
    expect(codes).not.toContain('5200');
  });

  test('開いた記帳欄は、後で読み込みに失敗しても入力ごと残る', async () => {
    const loaded = await load({ mode: 'detailed' });
    await loaded.appears();
    const before = loaded.form();
    type(loaded, 'debit-amount-0', '1234');

    interceptSetting(loaded.db, 'realEstateIncomeEnabled', () =>
      Promise.reject(new Error('読めない')),
    );
    await loaded.db.settings.put({ key: 'realEstateIncomeEnabled', value: false, updatedAt: 2 });
    await waitFor(() => loaded.ledger.entryStatus === 'failed');
    await settle();
    loaded.flushSync();
    expect(loaded.form()).toBe(before);
    expect(valueOf(loaded, 'debit-amount-0')).toBe('1234');
    expect(loaded.alert()).toBeUndefined();
  });

  test('開いた記帳欄は、年度が切り替わって読み込み中になっても入力ごと残る', async () => {
    const accounts = makeGate();
    const loaded = await load({ mode: 'detailed', year: 2026 });
    await loaded.appears();
    const before = loaded.form();
    type(loaded, 'debit-amount-0', '1234');

    interceptSetting(loaded.db, 'accountProfile', accounts.hold);
    await loaded.db.settings.put({ key: 'currentYear', value: 2027, updatedAt: 2 });
    await waitFor(() => loaded.ledger.currentYear === 2027);
    await settle();
    loaded.flushSync();
    expect(loaded.ledger.entryStatus).toBe('waiting');
    expect(loaded.form()).toBe(before);
    expect(valueOf(loaded, 'debit-amount-0')).toBe('1234');
    expect(loaded.loading()).toBe(false);
  });

  const pendingItem = (id: string, description: string, amount: string): PendingItem => ({
    id,
    type: 'undecided',
    kind: 'expense',
    description,
    date: '2026-03-02',
    amount,
    accountCode: '5140',
    createdAt: id === 'p1' ? 1 : 2,
    updatedAt: 1,
  });
  // 比率の読み込みを止めて、記帳欄が開く前の一覧を出す
  async function waiting(mode: 'simple' | 'detailed' = 'simple') {
    const gate = makeGate();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const loaded = await load({
      year: 2026,
      mode,
      before: async (db) => {
        await db.pendingItems.bulkAdd([
          pendingItem('p1', '保留の支払い', '1500'),
          pendingItem('p2', '別の支払い', '2500'),
        ]);
        intercept(db, 'ratios', gate.hold);
      },
    });
    const button = (name: string) =>
      loaded.container.querySelector<HTMLButtonElement>(
        `button[aria-label="${loaded.m.simple_pending_decide_label({ name })}"]`,
      );
    await waitFor(() => button('保留の支払い') !== null);
    const press = (name = '保留の支払い') => {
      button(name)!.click();
      loaded.flushSync();
    };
    const open = async () => {
      gate.release();
      await loaded.appears();
      await settle();
      loaded.flushSync();
    };
    return { loaded, gate, scroll, press, open };
  }

  test('開く前に押した項目は、開くまで受け渡さず、開くと押し直さずに読み込んで更新できる', async () => {
    const { loaded, scroll, press, open } = await waiting();
    press();
    expect(scroll).toHaveBeenCalled();
    expect(loaded.form()).toBeNull();
    expect(loaded.entryDraft.take()).toBeNull();

    await open();
    expect(valueOf(loaded, 'simple-amount')).toBe('1500');
    type(loaded, 'simpleDescription', '直した摘要');
    const later = Array.from(loaded.form()!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === loaded.m.simple_later(),
    )!;
    later.click();
    loaded.flushSync();
    await waitFor(
      async () => (await loaded.db.pendingItems.get('p1'))?.description === '直した摘要',
    );
    expect(await loaded.db.pendingItems.count()).toBe(2);
  });

  test('開くのを待つ間に項目が変わったら、変わった後の内容を読み込む', async () => {
    const { loaded, press, open } = await waiting();
    press();
    await loaded.db.pendingItems.update('p1', { amount: '1800', updatedAt: 2 });
    await waitFor(() => loaded.ledger.pendingItems.some((p) => p.amount === '1800'));

    await open();
    expect(valueOf(loaded, 'simple-amount')).toBe('1800');
  });

  test.each<[string, (db: Database) => Promise<unknown>]>([
    ['消えた', (db) => db.pendingItems.delete('p1')],
    [
      '台帳の登録待ちに変わった',
      (db) => db.pendingItems.update('p1', { type: 'assetRegistration' }),
    ],
  ])('開くのを待つ間に項目が%sら、空の記帳欄を出す', async (_, change) => {
    const { loaded, press, open } = await waiting();
    press();
    await change(loaded.db);
    await waitFor(
      () => !loaded.ledger.pendingItems.some((p) => p.id === 'p1' && p.type === 'undecided'),
    );

    await open();
    expect(valueOf(loaded, 'simple-amount')).toBe('');
  });

  test('開く前に続けて押したら、最後に押した項目を読み込む', async () => {
    const { loaded, press, open } = await waiting();
    press();
    press('別の支払い');

    await open();
    expect(valueOf(loaded, 'simple-amount')).toBe('2500');
  });

  test('開く前に画面を離れたら、読み込みが終わっても何も受け渡さない', async () => {
    const { loaded, gate, press } = await waiting();
    press();
    loaded.leave();

    gate.release();
    await waitFor(() => loaded.ledger.entryStatus === 'ready');
    await settle();
    expect(loaded.entryDraft.take()).toBeNull();
  });

  test('覚えた入力方法が借方・貸方でも、開く前に押した項目は簡易入力で開き、設定は変えない', async () => {
    const { loaded, press, open } = await waiting('detailed');
    press();

    await open();
    expect(loaded.container.querySelector('[data-testid="simple-entry-form"]')).not.toBeNull();
    expect(valueOf(loaded, 'simple-amount')).toBe('1500');
    expect((await loaded.db.settings.get('entryFormMode'))?.value).toBe('detailed');
  });
});
