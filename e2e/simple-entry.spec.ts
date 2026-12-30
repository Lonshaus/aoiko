import { expect, test, type Locator, type Page } from '@playwright/test';
import { m } from '../src/paraglide/messages.js';
import { acceptDisclaimer, setProcessingYear, useDetailedForm } from './helpers';
// 簡易入力で記帳して仕訳一覧に出るまで。読み込みの途中で画面がずれるため、キーボードで操作する。

async function start(page: Page): Promise<Locator> {
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2026);
  const form = page.getByTestId('simple-entry-form');
  await expect(form).toBeVisible();
  return form;
}
async function press(control: Locator): Promise<void> {
  await control.press('Enter');
}
async function choose(form: Locator, name: string, value: string): Promise<void> {
  const radio = form.locator(`input[name="${name}"][value="${value}"]`);
  await radio.press('Space');
  await expect(radio).toBeChecked();
}
async function pickResult(form: Locator, query: string, label: string): Promise<void> {
  await form.locator('[name="simpleSearch"]').fill(query);
  await press(form.getByRole('list').getByRole('button', { name: label }).first());
}
async function save(form: Locator): Promise<void> {
  await press(form.getByRole('button', { name: '仕訳を追加' }));
  await expect(form.getByText('仕訳を追加しました。')).toBeVisible();
}
async function storedLines(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const req = open.result.transaction('journalLines').objectStore('journalLines').getAll();
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            open.result.close();
            resolve(
              (req.result as { side: string; accountCode: string; amount: string }[])
                .map((l) => `${l.side} ${l.accountCode} ${l.amount}`)
                .sort(),
            );
          };
        };
      }),
  );
}
// 発行済みの請求書と売掛金を、画面を通さずに入れる
async function seedInvoice(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(['vendors', 'invoices', 'arApEntries'], 'readwrite');
          tx.objectStore('vendors').put({ id: 'v1', name: '青葉設計' });
          tx.objectStore('invoices').put({
            id: 'inv1',
            documentType: 'invoice',
            status: 'issued',
            number: 'INV-0001',
            vendorId: 'v1',
            date: '2026-03-01',
            lineItems: [],
            arApEntryId: 'ar1',
            createdAt: 1,
          });
          tx.objectStore('arApEntries').put({
            id: 'ar1',
            type: 'receivable',
            description: '制作費 INV-0001',
            dueDate: '2026-04-30',
            originalAmount: '110000',
            paidAmount: '0',
            createdAt: 1,
          });
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
}

test('検索して選んだ支出が仕訳一覧に出る', async ({ page }) => {
  const form = await start(page);
  await pickResult(form, '電車', '電車');
  await choose(form, 'simplePayment', '3120');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('1320');
  await save(form);
  expect(await storedLines(page)).toEqual(['credit 3120 1320', 'debit 5140 1320']);
  // 直近の仕訳の表に出る
  await expect(page.getByRole('cell', { name: '電車' })).toBeVisible();
});

test('発行した請求書の入金を記帳すると、売上を重ねずに売掛金を消し込む', async ({ page }) => {
  const form = await start(page);
  await seedInvoice(page);
  await choose(form, 'simpleKind', 'income');
  await pickResult(form, '工事代金', '工事代金');
  await choose(form, 'simpleIncomeSource', 'invoice');
  await choose(form, 'simpleInvoice', 'inv1');
  await choose(form, 'simplePayment', '1130');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('99790');
  await form.locator('[name="simple-withheld"]').fill('10210');
  await save(form);
  expect(await storedLines(page)).toEqual([
    'credit 1310 110000',
    'debit 1130 99790',
    'debit 1610 10210',
  ]);
});

test('カード代金の引き落とし', async ({ page }) => {
  const form = await start(page);
  await choose(form, 'simpleKind', 'movement');
  await choose(form, 'simpleMovement', 'cardSettlement');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('48200');
  // 入力欄の Enter では記帳しない
  await form.locator('[name="simple-amount"]').press('Enter');
  await expect(form.getByRole('button', { name: '仕訳を追加' })).toBeEnabled();
  expect(await storedLines(page)).toEqual([]);
  await save(form);
  expect(await storedLines(page)).toEqual(['credit 1130 48200', 'debit 2120 48200']);
});

test('後で決めた支払いを、あとから記帳する', async ({ page }) => {
  const form = await start(page);
  await form.locator('[name="simpleSearch"]').fill('あとで調べる支払い');
  await form.locator('[name="simple-amount"]').fill('3980');
  await press(form.getByRole('button', { name: '後で決める' }));
  const pending = page.getByTestId('pending-items');
  await expect(pending.getByText('あとで調べる支払い')).toBeVisible();
  await page.reload();
  await press(pending.getByRole('button', { name: 'あとで調べる支払い の内容を決める' }));
  await expect(form.locator('[name="simple-amount"]')).toHaveValue('3980');
  await pickResult(form, '文房具', '文房具');
  await choose(form, 'simplePayment', '1110');
  await save(form);
  await expect(pending).toHaveCount(0);
  expect(await storedLines(page)).toEqual(['credit 1110 3980', 'debit 5200 3980']);
});
async function enableRealEstate(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('settings', 'readwrite');
          tx.objectStore('settings').put({
            key: 'realEstateIncomeEnabled',
            value: true,
            updatedAt: Date.now(),
          });
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
}
async function pendingRows(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const req = open.result.transaction('pendingItems').objectStore('pendingItems').getAll();
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            open.result.close();
            resolve(
              (req.result as { type: string; accountCode?: string; incomeType?: string }[]).map(
                (r) => `${r.type} ${r.accountCode} ${r.incomeType}`,
              ),
            );
          };
        };
      }),
  );
}
async function postpone(page: Page, form: Locator, name: string): Promise<void> {
  await press(form.getByRole('button', { name: '後で決める' }));
  await expect(page.getByTestId('pending-items').getByText(name, { exact: true })).toBeVisible();
}
async function decide(page: Page, name: string): Promise<void> {
  await press(page.getByRole('button', { name: `${name} の内容を決める` }));
}
// 保留中の項目は簡単入力で開くので、借方・貸方の入力へは切り替えて移る
async function decideInDetailed(page: Page, name: string): Promise<void> {
  await decide(page, name);
  await press(
    page.getByTestId('simple-entry-form').getByRole('button', { name: '借方・貸方で入力' }),
  );
}

test('元利の返済を後で決めても、利息が残って同じ仕訳になる', async ({ page }) => {
  const form = await start(page);
  await enableRealEstate(page);
  await pickResult(form, 'アパートローン', 'アパートローン');
  await choose(form, 'simplePayment', '1130');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('90000');
  await form.locator('[name="simple-interest"]').fill('10000');
  await postpone(page, form, 'アパートローン');
  await decide(page, 'アパートローン');
  await expect(form.locator('[name="simple-interest"]')).toHaveValue('10000');
  await save(form);
  expect(await storedLines(page)).toEqual([
    'credit 1130 100000',
    'debit 2160 90000',
    'debit 5350 10000',
  ]);
});

for (const { word, answer, code, incomeType } of [
  { word: 'パソコン', answer: undefined, code: '1510', incomeType: 'business' },
  { word: '給湯器の交換', answer: 'upgrade', code: '1512', incomeType: 'realEstate' },
]) {
  test(`後で決めた ${word} を借方・貸方の入力で記帳しても、登録待ちが残る`, async ({ page }) => {
    const form = await start(page);
    await enableRealEstate(page);
    await pickResult(form, word, word);
    if (answer !== undefined) {
      await choose(form, 'simpleQuestion-0', answer);
    }
    await choose(form, 'simplePayment', '1130');
    await form.locator('[name="simpleDate"]').fill('2026-06-30');
    await form.locator('[name="simple-amount"]').fill('250000');
    await choose(form, 'simpleBusinessOnly', 'yes');
    await choose(form, 'simpleIsAsset', 'yes');
    await postpone(page, form, word);
    await useDetailedForm(page);
    await decideInDetailed(page, word);
    await expect(page.locator('[name="debit-account-0"]')).toHaveValue(code);
    await press(page.getByRole('button', { name: '仕訳を追加' }));
    await expect(page.getByTestId('pending-items').getByText('固定資産への登録待ち')).toBeVisible();
    expect(await storedLines(page)).toEqual(['credit 1130 250000', `debit ${code} 250000`]);
    expect(await pendingRows(page)).toEqual([`assetRegistration ${code} ${incomeType}`]);
  });
}

test('選ぶ・選び直す・入力方法の切り替えで、焦点が新しい内容へ移る', async ({ page }) => {
  const form = await start(page);
  await expect(page.locator('body')).toBeFocused();
  await pickResult(form, '文房具', '文房具');
  await expect(form.locator('[data-selected]')).toBeFocused();
  await press(form.getByRole('button', { name: '選び直す' }));
  await expect(form.locator('[name="simpleSearch"]')).toBeFocused();
  await useDetailedForm(page);
  const heading = page.getByRole('heading', { name: m.journal_form_title({}, { locale: 'ja' }) });
  await expect(heading).toBeFocused();
  // 確認を挟む切り替えでも、閉じたあとに新しい見出しへ移る
  await press(page.getByRole('button', { name: m.journal_form_add_debit({}, { locale: 'ja' }) }));
  await page.locator('input[name="entryFormMode"][value="simple"]').press('Space');
  await press(
    page.getByRole('alertdialog').getByRole('button', {
      name: m.simple_switch_discard({}, { locale: 'ja' }),
    }),
  );
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(form.getByRole('heading', { level: 2 })).toBeFocused();
});
// 借方の科目が空で、追加を押しても何も記帳されない
async function expectNotSaveable(page: Page): Promise<void> {
  const debit = page.locator('[name="debit-account-0"]');
  await expect(debit).toHaveValue('');
  await expect(page.locator('[name="debit-amount-0"]')).toHaveValue('250000');
  await expect(page.locator('[name="credit-account-0"]')).toHaveValue('');
  expect(await debit.evaluate((e: HTMLSelectElement) => e.validity.valueMissing)).toBe(true);
  await press(page.getByRole('button', { name: '仕訳を追加' }));
  expect(await storedLines(page)).toEqual([]);
}
async function pickAccount(form: Locator, name: string): Promise<void> {
  await form.locator('[name="simpleSearch"]').fill(name);
  await press(form.getByRole('list').getByRole('button', { name }).last());
}
const OPEN_ASSETS: {
  title: string;
  pick: (form: Locator) => Promise<void>;
  answers: [string, string][];
}[] = [
  {
    title: 'パソコン、固定資産かが未回答',
    pick: (form) => pickResult(form, 'パソコン', 'パソコン'),
    answers: [['simpleBusinessOnly', 'yes']],
  },
  {
    title: 'パソコン、何も答えていない',
    pick: (form) => pickResult(form, 'パソコン', 'パソコン'),
    answers: [],
  },
  {
    title: '消耗品費を科目で選び、どの資産かが未回答',
    pick: (form) => pickAccount(form, '消耗品費'),
    answers: [
      ['simpleBusinessOnly', 'yes'],
      ['simpleIsAsset', 'yes'],
    ],
  },
  {
    title: '消耗品費を科目で選び、固定資産かが未回答',
    pick: (form) => pickAccount(form, '消耗品費'),
    answers: [['simpleBusinessOnly', 'yes']],
  },
  {
    title: '車、事業だけかが未回答',
    pick: (form) => pickResult(form, '車', '車'),
    answers: [],
  },
];
for (const { title, pick, answers } of OPEN_ASSETS) {
  for (const way of ['後で決める', '切り替え'] as const) {
    test(`${title}: ${way}の引き継ぎでは科目が空で記帳できない`, async ({ page }) => {
      const form = await start(page);
      await pick(form);
      await choose(form, 'simplePayment', '1130');
      await form.locator('[name="simpleDate"]').fill('2026-06-30');
      await form.locator('[name="simple-amount"]').fill('250000');
      for (const [name, value] of answers) {
        await choose(form, name, value);
      }
      const description = await form.locator('[name="simpleDescription"]').inputValue();
      if (way === '後で決める') {
        await postpone(page, form, description);
        await useDetailedForm(page);
        await decideInDetailed(page, description);
      } else {
        await press(form.getByRole('button', { name: '借方・貸方で入力' }));
      }
      await expect(page.locator('[name="entryDescription"]')).toHaveValue(description);
      await expect(page.getByText(m.simple_handover_undecided({}, { locale: 'ja' }))).toBeVisible();
      await expectNotSaveable(page);
    });
  }
}

test('日付の無い項目は、借方・貸方の入力でも日付が空で開く', async ({ page }) => {
  const form = await start(page);
  await pickResult(form, '電車', '電車');
  await choose(form, 'simplePayment', '1130');
  await form.locator('[name="simpleDate"]').fill('');
  await form.locator('[name="simple-amount"]').fill('700');
  await postpone(page, form, '電車代');
  await useDetailedForm(page);
  // 新しい入力欄は今日で始まる
  await expect(page.locator('[name="entryDate"]')).not.toHaveValue('');
  await decideInDetailed(page, '電車代');
  const date = page.locator('[name="entryDate"]');
  await expect(date).toHaveValue('');
  await press(page.getByRole('button', { name: '仕訳を追加' }));
  expect(await storedLines(page)).toEqual([]);
});

test('小数の事業割合は、借方・貸方の入力でも同じ仕訳になる', async ({ page }) => {
  const form = await start(page);
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await choose(form, 'simplePayment', '3120');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('9001');
  await form.locator('[name="simpleShare"]').fill('33.3');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  await expect(page.locator('[name="debit-home-office-ratio-0"]')).toHaveValue('0.333');
  await press(page.getByRole('button', { name: '仕訳を追加' }));
  await expect(page.locator('[name="entryDescription"]')).toHaveValue('');
  expect(await storedLines(page)).toEqual([
    'credit 3120 9001',
    'debit 1610 6004',
    'debit 5130 2997',
  ]);
});
type Row = Record<string, unknown>;
// 画面を通さずに設定やマスタを入れて読み込み直す
async function seed(page: Page, tables: Record<string, Row[]>): Promise<void> {
  await page.evaluate(
    (rows) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(Object.keys(rows), 'readwrite');
          for (const [name, list] of Object.entries(rows)) {
            for (const row of list) {
              tx.objectStore(name).put(row);
            }
          }
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    tables,
  );
  await page.reload();
}
const setting = (key: string, value: unknown): Row => ({ key, value, updatedAt: 1 });
const GENERAL_FILER = [
  setting('taxRegistration', 'taxable'),
  setting('taxFilingMethod', 'general'),
];
// 請求書の有無と補助科目も含めた明細
async function detailedLines(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const req = open.result.transaction('journalLines').objectStore('journalLines').getAll();
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            open.result.close();
            resolve(
              (
                req.result as {
                  side: string;
                  accountCode: string;
                  amount: string;
                  invoiceCompliant?: boolean;
                  subAccountId?: string;
                }[]
              )
                .map(
                  (l) =>
                    `${l.side} ${l.accountCode} ${l.amount}${l.invoiceCompliant ? ' invoice' : ''}${l.subAccountId ? ` ${l.subAccountId}` : ''}`,
                )
                .sort(),
            );
          };
        };
      }),
  );
}
async function viaFinder(page: Page, side: string, query: string, name: RegExp): Promise<void> {
  await press(page.getByRole('button', { name: `科目を探す：${side}` }).first());
  const dialog = page.getByRole('dialog');
  await dialog.locator('[name="accountFinderSearch"]').fill(query);
  await press(dialog.getByRole('list').getByRole('button', { name }).last());
}
async function addEntry(page: Page): Promise<void> {
  await press(page.getByRole('button', { name: '仕訳を追加' }));
  await expect(page.locator('[name="entryDescription"]')).toHaveValue('');
}
const ja = { locale: 'ja' } as const;
const summaryBox = (page: Page) => page.getByTestId('simple-summary');
const originalLine = (page: Page) =>
  page.getByRole('status').filter({ hasText: '簡単入力での内容' });

for (const registered of [false, true]) {
  for (const way of ['後で決める', '切り替え'] as const) {
    test(`割合 33.3% は一覧に出て、科目を選んで入れると保存できる（${way}、登録した比率${registered ? 'あり' : 'なし'}）`, async ({
      page,
    }) => {
      await start(page);
      await seed(page, {
        settings: [
          ...GENERAL_FILER,
          ...(registered ? [setting('homeOfficeAccountRatios', { '5130': '0.5' })] : []),
        ],
      });
      const form = page.getByTestId('simple-entry-form');
      await pickResult(form, '電気代', '電気代');
      await choose(form, 'simpleQuestion-0', 'shared');
      await choose(form, 'simplePayment', '3120');
      await form.locator('[name="simpleDate"]').fill('2026-06-30');
      await form.locator('[name="simple-amount"]').fill('10000');
      await form.locator('[name="simpleShare"]').fill('33.3');
      if (way === '後で決める') {
        await postpone(page, form, '電気代');
        await useDetailedForm(page);
        await decideInDetailed(page, '電気代');
      } else {
        await press(form.getByRole('button', { name: '借方・貸方で入力' }));
      }
      const debit = page.locator('[name="debit-account-0"]');
      const ratio = page.locator('[name="debit-home-office-ratio-0"]');
      await expect(debit).toHaveValue('');
      await expect(ratio).toHaveCount(0);
      for (const code of ['5140', '5130']) {
        await debit.selectOption(code);
        await expect(summaryBox(page)).toContainText('事業で使う割合 33.3%');
      }
      await expect(ratio).toHaveValue(registered ? '0.5' : '');
      await ratio.fill('0.333');
      await page.locator('[name="credit-account-0"]').selectOption('3120');
      await addEntry(page);
      expect(await storedLines(page)).toEqual([
        'credit 3120 10000',
        'debit 1610 6670',
        'debit 5130 3330',
      ]);
    });
  }
}

test('割合 30% は一覧に残り、科目の検索で選んで入れられる', async ({ page }) => {
  const form = await start(page);
  await seed(page, { settings: GENERAL_FILER });
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await choose(form, 'simplePayment', '3120');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('10000');
  await form.locator('[name="simpleShare"]').fill('30');
  await postpone(page, form, '電気代');
  await useDetailedForm(page);
  await decideInDetailed(page, '電気代');
  await viaFinder(page, '借方', '水道光熱費', /水道光熱費/);
  await expect(summaryBox(page)).toContainText('事業で使う割合 30%');
  await page.locator('[name="debit-home-office-ratio-0"]').fill('0.3');
  await page.locator('[name="credit-account-0"]').selectOption('3120');
  await addEntry(page);
  expect(await storedLines(page)).toEqual([
    'credit 3120 10000',
    'debit 1610 7000',
    'debit 5130 3000',
  ]);
});

test('固定資産の返金は支払先の科目を渡し、請求書の答えは一覧に出して欄を出さない', async ({
  page,
}) => {
  const form = await start(page);
  await seed(page, { settings: GENERAL_FILER });
  await choose(form, 'simpleKind', 'movement');
  await choose(form, 'simpleMovement', 'purchaseRefund');
  await pickResult(form, 'パソコン', 'パソコン');
  await choose(form, 'simplePayment', '1130');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('40000');
  await choose(form, 'simpleBookedAsAsset', 'yes');
  await choose(form, 'simpleRefundInvoice', 'yes');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  await expect(summaryBox(page)).toContainText('購入のときの請求書：あった');
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('1130');
  await page.locator('[name="credit-account-0"]').selectOption('1510');
  await expect(page.locator('[name="credit-invoice-0"]')).toHaveCount(0);
  await addEntry(page);
  expect(await detailedLines(page)).toEqual(['credit 1510 40000', 'debit 1130 40000']);
});

for (const way of ['後で決める', '切り替え'] as const) {
  for (const { code, finder, registered } of [
    { code: '1510', finder: false, registered: true },
    { code: '1514', finder: true, registered: true },
    { code: '5200', finder: false, registered: false },
  ]) {
    test(`どの資産かが未回答の引き継ぎ（${way}）で ${code} を選ぶと、登録待ちは${registered ? '残る' : '作らない'}`, async ({
      page,
    }) => {
      const form = await start(page);
      await pickAccount(form, '消耗品費');
      await choose(form, 'simplePayment', '1130');
      await form.locator('[name="simpleDate"]').fill('2026-06-30');
      await form.locator('[name="simple-amount"]').fill('250000');
      await choose(form, 'simpleBusinessOnly', 'yes');
      await choose(form, 'simpleIsAsset', 'yes');
      if (way === '後で決める') {
        await postpone(page, form, '消耗品費');
        await useDetailedForm(page);
        await decideInDetailed(page, '消耗品費');
      } else {
        await press(form.getByRole('button', { name: '借方・貸方で入力' }));
      }
      await expectNotSaveable(page);
      if (finder) {
        await viaFinder(page, '借方', '車両運搬具', /車両運搬具/);
      } else {
        await page.locator('[name="debit-account-0"]').selectOption(code);
      }
      await page.locator('[name="credit-account-0"]').selectOption('1130');
      await addEntry(page);
      expect(await storedLines(page)).toEqual(['credit 1130 250000', `debit ${code} 250000`]);
      expect(await pendingRows(page)).toEqual(
        registered ? [`assetRegistration ${code} business`] : [],
      );
    });
  }
}

test('科目の内訳を付けた仕訳は確かめてから捨て、置ける内容は読めない項目にならない', async ({
  page,
}) => {
  await start(page);
  await seed(page, {
    subAccounts: [
      { id: 'proj', accountCode: '5200', name: '案件A' },
      { id: 'bankA', accountCode: '1130', name: 'A銀行' },
    ],
  });
  await useDetailedForm(page);
  await page.locator('[name="entryDate"]').fill('2026-06-30');
  await page.locator('[name="entryDescription"]').fill('備品');
  await page.locator('[name="debit-account-0"]').selectOption('5200');
  await page.locator('[name="debit-subaccount-0"]').selectOption('proj');
  await page.locator('[name="debit-amount-0"]').fill('1000');
  await page.locator('[name="credit-account-0"]').selectOption('1130');
  await page.locator('[name="credit-subaccount-0"]').selectOption('bankA');
  const simple = page.locator('input[name="entryFormMode"][value="simple"]');
  await simple.press('Space');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(m.simple_switch_desc({}, ja));
  await press(dialog.getByRole('button', { name: m.unsaved_confirm_stay({}, ja) }));
  await expect(page.locator('[name="debit-subaccount-0"]')).toHaveValue('proj');
  // 内訳を外せば簡易入力で表せる
  await page.locator('[name="debit-subaccount-0"]').selectOption('');
  await simple.press('Space');
  const form = page.getByTestId('simple-entry-form');
  await expect(form).toBeVisible();
  await postpone(page, form, '備品');
  await decide(page, '備品');
  await expect(form.locator('[name="simple-creditSub"]')).toHaveValue('bankA');
  await expect(form.getByText(m.simple_pending_unreadable({}, ja))).toHaveCount(0);
  await save(form);
  expect(await detailedLines(page)).toEqual(['credit 1130 1000 bankA', 'debit 5200 1000']);
});

test('割合の欄は矢印で 0.01 ずつ動き、細かい割合も保存できる', async ({ page }) => {
  await start(page);
  await useDetailedForm(page);
  await page.locator('[name="entryDate"]').fill('2026-06-30');
  await page.locator('[name="entryDescription"]').fill('電気代');
  await page.locator('[name="debit-account-0"]').selectOption('5130');
  await page.locator('[name="debit-amount-0"]').fill('10000');
  await page.locator('[name="credit-account-0"]').selectOption('1130');
  const ratio = page.locator('[name="debit-home-office-ratio-0"]');
  await ratio.fill('0.30');
  await ratio.press('ArrowUp');
  await expect(ratio).toHaveValue('0.31');
  await ratio.press('ArrowDown');
  await expect(ratio).toHaveValue('0.3');
  await ratio.fill('0.333');
  expect(await ratio.evaluate((e: HTMLInputElement) => e.validity.valid)).toBe(true);
  await ratio.press('ArrowUp');
  await expect(ratio).toHaveValue('0.343');
  await ratio.fill('1.5');
  expect(await ratio.evaluate((e: HTMLInputElement) => e.validity.rangeOverflow)).toBe(true);
  await ratio.fill('0.333333333333');
  await addEntry(page);
  expect(await storedLines(page)).toEqual([
    'credit 1130 10000',
    'debit 1610 6667',
    'debit 5130 3333',
  ]);
});

test('引き継げない内容と、選んだ科目で外れる内容は、画面で知らせる', async ({ page }) => {
  const form = await start(page);
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await choose(form, 'simplePayment', '3120');
  await form.locator('[name="simple-amount"]').fill('10000');
  await form.locator('[name="simpleShare"]').fill('30%');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  const notice = summaryBox(page);
  await expect(notice).toContainText('電気代');
  await expect(notice).toContainText('事業で使う割合：30%');
  await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
  await expect(notice).toHaveCount(0);
  await page.locator('input[name="entryFormMode"][value="simple"]').press('Space');
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await form.locator('[name="simple-amount"]').fill('10000');
  await form.locator('[name="simpleShare"]').fill('30');
  await form.locator('[name="simpleDescription"]').fill('');
  await choose(form, 'simplePayment', '3120');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  await page.locator('[name="debit-account-0"]').selectOption('1610');
  await expect(originalLine(page)).toContainText('事業で使う割合 30%');
});

test('切り替えて何も変えずに戻ると、選んだ内容と答えがそのまま残る', async ({ page }) => {
  const form = await start(page);
  await pickResult(form, 'パソコン', 'パソコン');
  await choose(form, 'simplePayment', '1130');
  await form.locator('[name="simple-amount"]').fill('250000');
  await choose(form, 'simpleBusinessOnly', 'yes');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  await expectNotSaveable(page);
  await page.locator('input[name="entryFormMode"][value="simple"]').press('Space');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(form.locator('[data-selected]')).toContainText('パソコン');
  await expect(form.locator('input[name="simpleBusinessOnly"][value="yes"]')).toBeChecked();
  await expect(form.locator('[name="simple-amount"]')).toHaveValue('250000');
});

test('仕上がっていない内容の税率は行に入れず、一覧に出す', async ({ page }) => {
  const form = await start(page);
  await seed(page, { settings: GENERAL_FILER });
  await pickResult(form, 'お茶菓子', 'お茶菓子');
  await choose(form, 'simpleQuestion-0', 'self');
  await choose(form, 'simplePayment', '1130');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('1080');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  const debit = page.locator('[name="debit-account-0"]');
  const rate = page.locator('[name="debit-tax-rate-0"]');
  await expect(debit).toHaveValue('');
  await expect(rate).toHaveValue('0');
  await expect(summaryBox(page)).toContainText('軽減 8%');
  await debit.selectOption('5200');
  await expect(rate).toHaveValue('0');
});

test('内容を変えてから戻ると確かめ、捨てて選んだ別の品目はその品目の既定になる', async ({
  page,
}) => {
  await start(page);
  // 請求書の有無が未回答なので、仕上がっていない
  await seed(page, {
    settings: [
      ...GENERAL_FILER,
      setting('homeOfficeAccountRatios', { '5130': '0.5', '5150': '0.4' }),
    ],
  });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await choose(form, 'simplePayment', '1130');
  await form.locator('[name="simple-amount"]').fill('10000');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('');
  await page.locator('[name="credit-account-0"]').selectOption('1110');
  await page.locator('input[name="entryFormMode"][value="simple"]').press('Space');
  await press(
    page.getByRole('alertdialog').getByRole('button', { name: m.simple_switch_discard({}, ja) }),
  );
  await expect(form.locator('[name="simpleShare"]')).toHaveCount(0);
  await pickResult(form, '携帯代', '携帯代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await expect(form.locator('[name="simpleShare"]')).toHaveValue('40');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('');
  await page.locator('[name="debit-account-0"]').selectOption('5150');
  await expect(page.locator('[name="debit-home-office-ratio-0"]')).toHaveValue('0.4');
});

test('自家消費は支払方法が要らないので、支払方法を出さない', async ({ page }) => {
  const form = await start(page);
  await choose(form, 'simpleKind', 'income');
  await pickResult(form, '自家消費', '自家消費');
  await choose(form, 'simplePayment', '1130');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('');
  await expect(page.locator('[name="credit-account-0"]')).toHaveValue('');
  await expect(summaryBox(page)).not.toContainText(m.simple_pay_bank({}, ja));
});

test('答えで税率が変わる品目は、税率を未定と出す', async ({ page }) => {
  const form = await start(page);
  await pickResult(form, 'お歳暮', 'お歳暮');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  await expect(summaryBox(page)).toContainText('消費税の税率は未定');
});

test('引き継いだ割合は、よく使う項目で科目を入れても一覧に残る', async ({ page }) => {
  const form = await start(page);
  await seed(page, {
    settings: GENERAL_FILER,
    frequentItems: [
      {
        id: 'power',
        name: '事務所の電気',
        accountCode: '5130',
        paymentAccountCode: '3120',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('10000');
  await form.locator('[name="simpleShare"]').fill('30');
  await press(form.getByRole('button', { name: '借方・貸方で入力' }));
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('');
  await page.locator('[name="frequentItem"]').selectOption('power');
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('5130');
  await expect(page.locator('[name="debit-home-office-ratio-0"]')).toHaveValue('');
  await expect(page.locator('[name="debit-amount-0"]')).toHaveValue('10000');
  await expect(summaryBox(page)).toContainText('事業で使う割合 30%');
});
// 枠の右端より外へ出た部品と、ページの横の余りを返す
async function overflowing(form: Locator): Promise<string[]> {
  return form.evaluate((el) => {
    const right = el.getBoundingClientRect().right + 0.5;
    const root = document.documentElement;
    const over = root.scrollWidth - root.clientWidth;
    const outside = Array.from(el.querySelectorAll('input:not(.sr-only), select, button, span, p'))
      .filter((c) => c.getBoundingClientRect().width > 1 && c.getBoundingClientRect().right > right)
      .map((c) => c.getAttribute('name') ?? c.textContent!.trim().slice(0, 30));
    return over > 0 ? [`page +${over}`, ...outside] : outside;
  });
}

for (const locale of ['ja', 'en', 'zh-TW'] as const) {
  for (const width of [320, 1280]) {
    test(`${locale} ${width}px: 簡易入力の各手順が横にはみ出さない`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
      const form = await start(page);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      const narrow = width === 320;
      const next = async () => {
        if (narrow) {
          await press(form.getByRole('button', { name: m.simple_next({}, { locale }) }));
        }
        expect(await overflowing(form)).toEqual([]);
      };
      await next();
      await form.locator('[name="simpleSearch"]').fill('PC');
      await press(form.getByRole('button', { name: m.simple_search_list_open({}, { locale }) }));
      expect(await overflowing(form)).toEqual([]);
      const computer = locale === 'ja' ? 'パソコン' : locale === 'en' ? 'computer' : '電腦';
      await pickResult(form, computer, computer);
      await next();
      await choose(form, 'simplePayment', '2120');
      await next();
      await form.locator('[name="simple-amount"]').fill('99999999999');
      await form.locator('[name="simpleDescription"]').fill('長い摘要'.repeat(12));
      await choose(form, 'simpleBusinessOnly', 'yes');
      await choose(form, 'simpleIsAsset', 'no');
      await next();
      await expect(form.getByText(m.simple_confirm_note({}, { locale }))).toBeVisible();
      expect(await overflowing(form)).toEqual([]);
      // お金の移動の一覧も確かめる
      await press(form.getByRole('button', { name: m.journal_form_clear({}, { locale }) }));
      await choose(form, 'simpleKind', 'movement');
      await next();
      await choose(form, 'simpleMovement', 'securityDeposit');
      expect(await overflowing(form)).toEqual([]);
    });
  }
}
// 仕訳ごとの明細。税率と請求書の有無も含める
async function storedEntries(page: Page): Promise<string[][]> {
  return page.evaluate(
    () =>
      new Promise<string[][]>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(['journalEntries', 'journalLines']);
          const entries = tx.objectStore('journalEntries').getAll();
          const lines = tx.objectStore('journalLines').getAll();
          tx.oncomplete = () => {
            open.result.close();
            const sorted = (entries.result as { id: string; createdAt: number }[]).sort(
              (a, b) => a.createdAt - b.createdAt,
            );
            resolve(
              sorted.map((e) =>
                (
                  lines.result as {
                    entryId: string;
                    side: string;
                    accountCode: string;
                    amount: string;
                    taxRate: number;
                    invoiceCompliant?: boolean;
                  }[]
                )
                  .filter((l) => l.entryId === e.id)
                  .map(
                    (l) =>
                      `${l.side} ${l.accountCode} ${l.amount} ${l.taxRate}${l.invoiceCompliant ? ' invoice' : ''}`,
                  )
                  .sort(),
              ),
            );
          };
        };
      }),
  );
}
const SMALL_FILER = [...GENERAL_FILER, setting('basePeriodTaxableSales', '5000000')];
const toDetailed = (form: Locator) => press(form.getByRole('button', { name: '借方・貸方で入力' }));
const toSimple = (page: Page) =>
  page.locator('input[name="entryFormMode"][value="simple"]').press('Space');
interface Typed {
  account?: string;
  amount?: string;
  rate?: string;
}
async function typeLine(
  page: Page,
  side: 'debit' | 'credit',
  i: number,
  { account, amount, rate }: Typed,
): Promise<void> {
  if (account !== undefined) {
    await page.locator(`[name="${side}-account-${i}"]`).selectOption(account);
  }
  if (amount !== undefined) {
    await page.locator(`[name="${side}-amount-${i}"]`).fill(amount);
  }
  if (rate !== undefined) {
    await page.locator(`[name="${side}-tax-rate-${i}"]`).selectOption(rate);
  }
}
const addLine = (page: Page, side: 'debit' | 'credit') =>
  press(
    page.getByRole('button', {
      name: side === 'debit' ? m.journal_form_add_debit({}, ja) : m.journal_form_add_credit({}, ja),
    }),
  );
async function chooseRefund(form: Locator, word: string): Promise<void> {
  await choose(form, 'simpleKind', 'movement');
  await choose(form, 'simpleMovement', 'purchaseRefund');
  await pickResult(form, word, word);
}
async function contains(page: Page, ...texts: string[]): Promise<void> {
  for (const text of texts) {
    await expect(summaryBox(page)).toContainText(text);
  }
}
async function fillDate(form: Locator, amount?: string): Promise<void> {
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  if (amount !== undefined) {
    await form.locator('[name="simple-amount"]').fill(amount);
  }
}
async function sharedRefund(form: Locator): Promise<void> {
  await chooseRefund(form, '携帯代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form);
}

for (const { title, registered, share, percent, business, own } of [
  {
    title: '入れた割合 30%',
    registered: false,
    share: '30',
    percent: '30',
    business: '3000',
    own: '7000',
  },
  {
    title: '登録した比率だけ',
    registered: true,
    share: undefined,
    percent: '50',
    business: '5000',
    own: '5000',
  },
]) {
  test(`事業で使う割合のある返金（${title}）: 金額が無ければ科目を空けて 2 行に分ける案内を出し、その通りに入れると簡単入力と同じ`, async ({
    page,
  }) => {
    await start(page);
    if (registered) {
      await seed(page, { settings: [setting('homeOfficeAccountRatios', { '5150': '0.5' })] });
    }
    const form = page.getByTestId('simple-entry-form');
    await sharedRefund(form);
    if (share !== undefined) {
      await form.locator('[name="simpleShare"]').fill(share);
    }
    await toDetailed(form);
    await expect(page.locator('[name="debit-account-0"]')).toHaveValue('');
    await expect(page.locator('[name="credit-account-0"]')).toHaveValue('');
    await contains(
      page,
      '携帯代',
      '事業用の口座',
      '貸方：5150 通信費',
      '標準 10%',
      `事業で使う割合 ${percent}%`,
      m.simple_summary_split_refund({}, ja),
    );
    await typeLine(page, 'debit', 0, { account: '1130', amount: '10000' });
    await typeLine(page, 'credit', 0, { account: '5150', amount: business, rate: '0.1' });
    await addLine(page, 'credit');
    await typeLine(page, 'credit', 1, { account: '1610', amount: own });
    await addEntry(page);
    // 同じ内容を簡単入力で追加して比べる
    await toSimple(page);
    await sharedRefund(form);
    if (share !== undefined) {
      await form.locator('[name="simpleShare"]').fill(share);
    }
    await form.locator('[name="simple-amount"]').fill('10000');
    await save(form);
    const [typed, simple] = await storedEntries(page);
    expect(typed).toEqual(simple);
  });
}

test('事業で使う割合のある返金は、金額があれば貸方の 2 行がそのまま入る', async ({ page }) => {
  const form = await start(page);
  await sharedRefund(form);
  await form.locator('[name="simpleShare"]').fill('30');
  await form.locator('[name="simple-amount"]').fill('10000');
  await toDetailed(form);
  await expect(page.locator('[name="credit-account-0"]')).toHaveValue('5150');
  await expect(page.locator('[name="credit-amount-0"]')).toHaveValue('3000');
  await expect(page.locator('[name="credit-account-1"]')).toHaveValue('1610');
  await expect(page.locator('[name="credit-amount-1"]')).toHaveValue('7000');
  await expect(summaryBox(page)).toHaveCount(0);
});

test('金額の無い返金に借方・貸方の入力で金額を打って戻ると、答えも金額も残る', async ({ page }) => {
  const form = await start(page);
  await sharedRefund(form);
  await form.locator('[name="simpleShare"]').fill('30');
  await toDetailed(form);
  await typeLine(page, 'debit', 0, { amount: '10000' });
  await toSimple(page);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(form.locator('[data-selected]')).toContainText('携帯代');
  await expect(form.locator('[name="simpleShare"]')).toHaveValue('30');
  await expect(form.locator('input[name="simplePayment"][value="1130"]')).toBeChecked();
  await expect(form.locator('[name="simple-amount"]')).toHaveValue('10000');
});

async function sharedPower(form: Locator): Promise<void> {
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '10000');
}

test('科目を選び直した行は、戻すまで簡単入力の内容を出す', async ({ page }) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await sharedPower(form);
  await form.locator('[name="simpleShare"]').fill('30');
  await choose(form, 'simpleInvoiceAnswer', 'yes');
  await toDetailed(form);
  await expect(originalLine(page)).toHaveCount(0);
  const account = page.locator('[name="debit-account-0"]');
  await account.selectOption('1610');
  await account.selectOption('5130');
  await expect(originalLine(page)).toContainText('事業で使う割合 30%');
  await expect(originalLine(page)).toContainText('請求書：受け取った');
  await press(page.getByRole('button', { name: m.simple_original_restore({}, ja) }));
  await expect(originalLine(page)).toHaveCount(0);
  await expect(page.locator('[name="debit-home-office-ratio-0"]')).toHaveValue('0.3');
  await expect(page.locator('[name="debit-invoice-0"]')).toHaveValue('yes');
});

test('消費税のかからない分の行を直すと、その行の下に元の内容を出す', async ({ page }) => {
  const form = await start(page);
  await pickResult(form, '軽油', '軽油');
  await choose(form, 'simpleQuestion-0', 'businessOnly');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '10000');
  await form.locator('[name="simple-untaxed"]').fill('3000');
  await toDetailed(form);
  await typeLine(page, 'debit', 1, { amount: '2000' });
  await expect(originalLine(page)).toHaveCount(1);
  await expect(originalLine(page)).toContainText('5200 消耗品費、¥3,000、対象外');
});

test('仕事専用の支出に、よく使う項目で科目を入れると、追加するまで元の 100% と請求書の答えを出す', async ({
  page,
}) => {
  await start(page);
  await seed(page, {
    settings: [...GENERAL_FILER, setting('homeOfficeAccountRatios', { '5130': '0.5' })],
    frequentItems: [
      { id: 'power', name: '事務所の電気', accountCode: '5130', createdAt: 1, updatedAt: 1 },
    ],
  });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'businessOnly');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '10000');
  await choose(form, 'simpleInvoiceAnswer', 'yes');
  await toDetailed(form);
  await page.locator('[name="frequentItem"]').selectOption('power');
  await expect(page.locator('[name="debit-home-office-ratio-0"]')).toHaveValue('0.5');
  await expect(originalLine(page)).toContainText('事業で使う割合 100%');
  await expect(originalLine(page)).toContainText('請求書：受け取った');
  await addEntry(page);
  await expect(originalLine(page)).toHaveCount(0);
});

test('少額特例の対象者: 金額の無い電車代は理由と上限を、文房具は請求書の未定を出し、金額があれば理由を記帳する', async ({
  page,
}) => {
  await start(page);
  await seed(page, { settings: SMALL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '電車代', '電車代');
  await choose(form, 'simplePayment', '3120');
  await toDetailed(form);
  await contains(
    page,
    m.simple_summary_free_limit(
      { reason: m.journal_invoice_transport({}, ja), limit: '¥30,000' },
      ja,
    ),
    '標準 10%',
  );
  await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
  await toSimple(page);
  await pickResult(form, '文房具', '文房具');
  await choose(form, 'simplePayment', '3120');
  await toDetailed(form);
  await contains(page, m.simple_missing_invoice({}, ja));
  await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
  await toSimple(page);
  await pickResult(form, '電車代', '電車代');
  await choose(form, 'simplePayment', '3120');
  await fillDate(form, '25000');
  await toDetailed(form);
  await expect(page.locator('[name="debit-invoice-0"]')).toHaveValue('transport');
  await addEntry(page);
  expect(await storedEntries(page)).toEqual([
    ['credit 3120 25000 0', 'debit 5140 25000 0.1 invoice'],
  ]);
});

for (const { title, paid } of [
  { title: '支払元の内訳', paid: false },
  { title: 'よく使う項目の科目の内訳', paid: true },
]) {
  test(`${title}を選んで置いた内容は、開いても内訳が残る`, async ({ page }) => {
    await start(page);
    await seed(page, {
      subAccounts: [{ id: 'bankA', accountCode: '1130', name: 'A銀行' }],
      frequentItems: [
        paid
          ? {
              id: 'item',
              name: '口座の支出',
              accountCode: '1130',
              paymentAccountCode: '1110',
              createdAt: 1,
              updatedAt: 1,
            }
          : {
              id: 'item',
              name: '口座の支出',
              accountCode: '5200',
              paymentAccountCode: '1130',
              createdAt: 1,
              updatedAt: 1,
            },
      ],
    });
    const form = page.getByTestId('simple-entry-form');
    await press(form.getByRole('button', { name: '口座の支出' }));
    const sub = form.locator(`[name="simple-${paid ? 'debitSub' : 'creditSub'}"]`);
    await sub.selectOption('bankA');
    await fillDate(form, '1000');
    await postpone(page, form, '口座の支出');
    await decide(page, '口座の支出');
    await expect(form.getByText(m.simple_pending_unreadable({}, ja))).toHaveCount(0);
    await expect(sub).toHaveValue('bankA');
  });
}

test('使わなくなった内訳は捨てるので、別の内容を選んで置いても読める', async ({ page }) => {
  await start(page);
  await seed(page, {
    subAccounts: [{ id: 'bankA', accountCode: '1130', name: 'A銀行' }],
    frequentItems: [
      {
        id: 'item',
        name: '口座の支出',
        accountCode: '1130',
        paymentAccountCode: '1110',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
  const form = page.getByTestId('simple-entry-form');
  await press(form.getByRole('button', { name: '口座の支出' }));
  await form.locator('[name="simple-debitSub"]').selectOption('bankA');
  await press(form.getByRole('button', { name: '選び直す' }));
  await pickResult(form, '文房具', '文房具');
  await fillDate(form, '1000');
  await postpone(page, form, '文房具');
  await decide(page, '文房具');
  await expect(form.getByText(m.simple_pending_unreadable({}, ja))).toHaveCount(0);
  await expect(form.locator('[data-selected]')).toContainText('文房具');
});

test('選んだ税率 対象外は一覧に出て、支払方法を変えて戻ると確かめる', async ({ page }) => {
  const form = await start(page);
  await sharedPower(form);
  await form.locator('[name="simpleShare"]').fill('abc');
  await choose(form, 'simpleRate', '0');
  await toDetailed(form);
  await expect(summaryBox(page).locator('li').filter({ hasText: '借方' })).toContainText('対象外');
  await expect(summaryBox(page)).not.toContainText('標準 10%');
  await page.locator('[name="credit-account-0"]').selectOption('1110');
  await toSimple(page);
  await expect(page.getByRole('alertdialog')).toContainText(m.simple_switch_desc({}, ja));
});

test('選んだ語の名前で出す（お歳暮）', async ({ page }) => {
  const form = await start(page);
  await pickResult(form, 'お歳暮', 'お歳暮');
  await expect(form.locator('[data-selected]')).toContainText('お歳暮');
  await toDetailed(form);
  await contains(page, 'お歳暮');
  await expect(summaryBox(page)).not.toContainText('お中元');
});

test('選んだ語の名前で出す（英語の year-end gift）', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('PARAGLIDE_LOCALE', 'en'));
  const form = await start(page);
  await pickResult(form, 'year-end gift', 'year-end gift');
  await expect(form.locator('[data-selected]')).toContainText('year-end gift');
  await press(form.getByRole('button', { name: m.simple_mode_detailed({}, { locale: 'en' }) }));
  await contains(page, 'year-end gift');
  await expect(summaryBox(page)).not.toContainText('midsummer gift');
});

test('請求書の未定な返金は、借方・貸方の入力で科目と税率を入れると請求書の欄が出て記帳できる', async ({
  page,
}) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await chooseRefund(form, '文房具');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '5000');
  await choose(form, 'simpleBookedAsAsset', 'no');
  await toDetailed(form);
  await contains(page, '標準 10%', m.simple_missing_invoice({}, ja));
  await typeLine(page, 'debit', 0, { account: '1130', amount: '5000' });
  await typeLine(page, 'credit', 0, { account: '5200', rate: '0.1' });
  await page.locator('[name="credit-invoice-0"]').selectOption('yes');
  await addEntry(page);
  expect(await storedEntries(page)).toEqual([
    ['credit 5200 5000 0.1 invoice', 'debit 1130 5000 0'],
  ]);
});

for (const { amount, answer, mark } of [
  { amount: '6000', answer: 'smallAmount', mark: ' invoice' },
  { amount: '50000', answer: 'no', mark: '' },
]) {
  test(`少額特例の返金の金額を ${amount} に直すと、請求書の欄は ${answer} で、そのとおり記帳する`, async ({
    page,
  }) => {
    await start(page);
    await seed(page, { settings: SMALL_FILER });
    const form = page.getByTestId('simple-entry-form');
    await chooseRefund(form, '文房具');
    await choose(form, 'simplePayment', '1130');
    await fillDate(form, '5000');
    await choose(form, 'simpleBookedAsAsset', 'no');
    await choose(form, 'simpleRefundInvoice', 'smallAmount');
    await toDetailed(form);
    const invoice = page.locator('[name="credit-invoice-0"]');
    await expect(invoice).toHaveValue('smallAmount');
    await typeLine(page, 'debit', 0, { amount });
    await typeLine(page, 'credit', 0, { amount });
    await expect(invoice).toHaveValue(answer);
    await expect(originalLine(page)).toHaveCount(2);
    await addEntry(page);
    expect(await storedEntries(page)).toEqual([
      [`credit 5200 ${amount} 0.1${mark}`, `debit 1130 ${amount} 0`],
    ]);
  });
}

test('科目を変えると請求書がいらない理由は外れ、元の内容を出す', async ({ page }) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '電車代', '電車代');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '1000');
  await toDetailed(form);
  const invoice = page.locator('[name="debit-invoice-0"]');
  await expect(invoice).toHaveValue('transport');
  await page.locator('[name="debit-account-0"]').selectOption('5200');
  await expect(invoice).toHaveValue('no');
  await expect(originalLine(page)).toContainText(m.journal_invoice_transport({}, ja));
});

test('よく使う項目を選んで外すと税率は戻らないが、元の内容を出して戻せる', async ({ page }) => {
  await start(page);
  await seed(page, {
    frequentItems: [
      { id: 'power', name: '事務所の電気', accountCode: '5130', createdAt: 1, updatedAt: 1 },
    ],
  });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '電車代', '電車代');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '1000');
  await toDetailed(form);
  const item = page.locator('[name="frequentItem"]');
  await item.selectOption('power');
  await item.selectOption('');
  await expect(originalLine(page)).toContainText('標準 10%');
  await press(page.getByRole('button', { name: m.simple_original_restore({}, ja) }));
  await expect(page.locator('[name="debit-tax-rate-0"]')).toHaveValue('0.1');
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('5140');
});

test('借方・貸方だけで入れた「受け取った」は、よく使う項目で科目を入れると「受け取っていない」になる', async ({
  page,
}) => {
  await start(page);
  await seed(page, {
    settings: GENERAL_FILER,
    frequentItems: [
      { id: 'power', name: '事務所の電気', accountCode: '5130', createdAt: 1, updatedAt: 1 },
    ],
  });
  await useDetailedForm(page);
  await page.locator('[name="entryDate"]').fill('2026-06-30');
  await page.locator('[name="entryDescription"]').fill('電気代');
  await typeLine(page, 'debit', 0, { account: '5200', amount: '1100', rate: '0.1' });
  await typeLine(page, 'credit', 0, { account: '1130' });
  await page.locator('[name="debit-invoice-0"]').selectOption('yes');
  await page.locator('[name="frequentItem"]').selectOption('power');
  await expect(page.locator('[name="debit-invoice-0"]')).toHaveValue('no');
  await addEntry(page);
  expect(await storedEntries(page)).toEqual([['credit 1130 1100 0', 'debit 5130 1100 0.1']]);
});

test('請求書の未定な電気代は税率と未定の項目を、仕事専用で金額が無ければ 100% を出す', async ({
  page,
}) => {
  await start(page);
  await seed(page, {
    settings: [...GENERAL_FILER, setting('homeOfficeAccountRatios', { '5130': '0.5' })],
  });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'shared');
  await choose(form, 'simplePayment', '3120');
  await fillDate(form, '10000');
  await toDetailed(form);
  await contains(page, '標準 10%', m.simple_missing_invoice({}, ja));
  await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
  await toSimple(page);
  await pickResult(form, '電気代', '電気代');
  await choose(form, 'simpleQuestion-0', 'businessOnly');
  await choose(form, 'simplePayment', '3120');
  await toDetailed(form);
  await contains(page, '事業で使う割合 100%');
});

test('科目の決まらない内容は、どれも科目を出さずに未定の項目と税率を出す', async ({ page }) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  const clear = async () => {
    await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
    await toSimple(page);
  };
  const noAccount = async (...texts: string[]) => {
    await contains(
      page,
      m.simple_summary_unknown({ field: m.simple_summary_account({}, ja) }, ja),
      ...texts,
    );
  };
  await pickResult(form, 'パソコン', 'パソコン');
  await choose(form, 'simpleBusinessOnly', 'yes');
  await toDetailed(form);
  await noAccount(
    '標準 10%',
    '事業で使う割合 100%',
    m.simple_missing_amount({}, ja),
    m.simple_missing_isAsset({}, ja),
  );
  await clear();
  await pickAccount(form, '消耗品費');
  await form.locator('[name="simple-amount"]').fill('250000');
  await choose(form, 'simpleBusinessOnly', 'yes');
  await choose(form, 'simpleIsAsset', 'yes');
  await toDetailed(form);
  await noAccount('標準 10%', m.simple_missing_assetAccount({}, ja));
  await clear();
  await choose(form, 'simpleKind', 'income');
  await pickAccount(form, '売上高');
  await toDetailed(form);
  await noAccount(
    m.simple_missing_incomeSource({}, ja),
    m.simple_summary_unknown({ field: m.simple_rate({}, ja) }, ja),
  );
  await clear();
  await chooseRefund(form, 'パソコン');
  await toDetailed(form);
  await noAccount(
    '標準 10%',
    m.simple_missing_bookedAsAsset({}, ja),
    m.simple_summary_blocked({ reason: m.simple_reason_assetRefund({}, ja) }, ja),
  );
});

test('隠れた欄に残った値は出さない', async ({ page }) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  const clear = async () => {
    await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
    await toSimple(page);
  };
  await pickResult(form, 'パソコン', 'パソコン');
  await form.locator('[name="simple-amount"]').fill('50000');
  await choose(form, 'simpleBusinessOnly', 'no');
  await form.locator('[name="simpleShare"]').fill('30');
  await choose(form, 'simpleBusinessOnly', 'yes');
  await toDetailed(form);
  await contains(page, '事業で使う割合 100%');
  await expect(summaryBox(page)).not.toContainText('30%');
  await clear();
  await choose(form, 'simpleKind', 'movement');
  await choose(form, 'simpleMovement', 'loanRepaid');
  await form.locator('[name="simple-interest"]').fill('500');
  await choose(form, 'simpleKind', 'expense');
  await pickResult(form, '電気代', '電気代');
  await toDetailed(form);
  await expect(summaryBox(page)).not.toContainText('500');
  await expect(summaryBox(page)).not.toContainText(m.simple_missing_interest({}, ja));
});

test('私用にも使う固定資産の内容は、割合と請求書と税率を出し、割合が無ければ 100% を出さない', async ({
  page,
}) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await pickAccount(form, '消耗品費');
  await form.locator('[name="simple-amount"]').fill('250000');
  await choose(form, 'simpleBusinessOnly', 'no');
  await form.locator('[name="simpleShare"]').fill('30');
  await choose(form, 'simpleInvoiceAnswer', 'yes');
  await toDetailed(form);
  await contains(
    page,
    m.simple_reason_sharedAsset({}, ja),
    '事業で使う割合：30%',
    '受け取った',
    '標準 10%',
  );
  await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
  await toSimple(page);
  await pickAccount(form, '消耗品費');
  await form.locator('[name="simple-amount"]').fill('250000');
  await choose(form, 'simpleBusinessOnly', 'no');
  await toDetailed(form);
  await expect(summaryBox(page)).not.toContainText('100%');
});

test('上限を超える金額にした後は、選んだ理由を選んだものとして出さない', async ({ page }) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '電車代', '電車代');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '25000');
  await choose(form, 'simpleInvoiceAnswer', 'transport');
  await form.locator('[name="simple-amount"]').fill('50000');
  await toDetailed(form);
  await contains(page, m.simple_missing_invoice({}, ja));
  await expect(summaryBox(page)).not.toContainText(
    `請求書：${m.journal_invoice_not_required({}, ja)}`,
  );
});

test('記帳済みの売上の入金は手数料の科目と税率を出し、その通りに入れると簡単入力と同じ', async ({
  page,
}) => {
  await start(page);
  await seed(page, { settings: SMALL_FILER });
  const form = page.getByTestId('simple-entry-form');
  const booked = async () => {
    await choose(form, 'simpleKind', 'income');
    await pickResult(form, '売上', '売上');
    await choose(form, 'simpleIncomeSource', 'booked');
    await choose(form, 'simplePayment', '1130');
    await fillDate(form);
    await form.locator('[name="simple-fee"]').fill('880');
  };
  await booked();
  await toDetailed(form);
  await contains(page, '5910 雑費、¥880、標準 10%', '手数料：880（雑費、標準 10%、100%）');
  await typeLine(page, 'debit', 0, { account: '1130', amount: '99120' });
  await addLine(page, 'debit');
  await typeLine(page, 'debit', 1, { account: '5910', amount: '880', rate: '0.1' });
  await typeLine(page, 'credit', 0, { account: '1310', amount: '100000' });
  await addEntry(page);
  await toSimple(page);
  await booked();
  await form.locator('[name="simple-amount"]').fill('99120');
  await save(form);
  const [typed, simple] = await storedEntries(page);
  expect(typed).toEqual(simple);
});

test('返済の利息が未定なら金額を出さず、利息があれば 100% で出し、その通りに入れると簡単入力と同じ', async ({
  page,
}) => {
  await start(page);
  await seed(page, { settings: [setting('homeOfficeAccountRatios', { '5250': '0.5' })] });
  const form = page.getByTestId('simple-entry-form');
  await choose(form, 'simpleKind', 'movement');
  await choose(form, 'simpleMovement', 'loanRepaid');
  await fillDate(form, '50000');
  await toDetailed(form);
  await contains(
    page,
    m.simple_missing_interest({}, ja),
    '5250 利子割引料、' + m.simple_summary_unknown({ field: m.simple_missing_amount({}, ja) }, ja),
  );
  await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
  await toSimple(page);
  await choose(form, 'simpleKind', 'movement');
  await choose(form, 'simpleMovement', 'loanRepaid');
  await fillDate(form);
  await form.locator('[name="simple-interest"]').fill('500');
  await toDetailed(form);
  await contains(page, '5250 利子割引料、¥500、対象外、事業で使う割合 100%');
  await typeLine(page, 'debit', 0, { account: '2160', amount: '50000' });
  await addLine(page, 'debit');
  await typeLine(page, 'debit', 1, { account: '5250', amount: '500' });
  await page.locator('[name="debit-home-office-ratio-1"]').fill('');
  await typeLine(page, 'credit', 0, { account: '1130', amount: '50500' });
  await addEntry(page);
  await toSimple(page);
  await choose(form, 'simpleKind', 'movement');
  await choose(form, 'simpleMovement', 'loanRepaid');
  await fillDate(form, '50000');
  await form.locator('[name="simple-interest"]').fill('500');
  await save(form);
  const [typed, simple] = await storedEntries(page);
  expect(typed).toEqual(simple);
});

test('消費税のかからない分がある軽油は両方の行に割合を、仕入れた値段の無い家事消費は金額を未定に出す', async ({
  page,
}) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '軽油', '軽油');
  await choose(form, 'simpleQuestion-0', 'shared');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '10000');
  await form.locator('[name="simple-untaxed"]').fill('3000');
  await form.locator('[name="simpleShare"]').fill('30');
  await toDetailed(form);
  await contains(
    page,
    '5200 消耗品費、¥7,000、標準 10%、事業で使う割合 30%',
    '5200 消耗品費、¥3,000、対象外、事業で使う割合 30%',
  );
  await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
  await toSimple(page);
  await choose(form, 'simpleKind', 'income');
  await pickResult(form, '自家消費', '自家消費');
  await choose(form, 'simpleQuestion-0', 'other');
  await form.locator('[name="simple-price"]').fill('130');
  await toDetailed(form);
  await contains(
    page,
    m.simple_summary_unknown({ field: m.simple_missing_amount({}, ja) }, ja),
    'ふだんの売値：130',
  );
  await expect(summaryBox(page)).not.toContainText('¥91');
});

test('記帳しない答えのある内容は、科目を未定にして理由を出す', async ({ page }) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  const clear = async () => {
    await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
    await toSimple(page);
  };
  const noAccount = (...texts: string[]) =>
    contains(
      page,
      m.simple_summary_unknown({ field: m.simple_summary_account({}, ja) }, ja),
      ...texts,
    );
  await pickResult(form, 'パソコン', 'パソコン');
  await choose(form, 'simpleBusinessOnly', 'no');
  await form.locator('[name="simpleShare"]').fill('30');
  await toDetailed(form);
  await noAccount(
    '30%',
    '標準 10%',
    m.simple_summary_blocked({ reason: m.simple_reason_sharedAsset({}, ja) }, ja),
  );
  await clear();
  await pickResult(form, '税理士', '税理士');
  await toDetailed(form);
  await noAccount(
    '標準 10%',
    m.simple_summary_blocked({ reason: m.simple_reason_withholding({}, ja) }, ja),
  );
  await clear();
  await pickResult(form, '会計ソフト', '会計ソフト');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '1100');
  await toDetailed(form);
  await noAccount('標準 10%');
  await typeLine(page, 'debit', 0, { account: '5150', rate: '0.1' });
  await expect(page.locator('[name="debit-invoice-0"]')).toBeVisible();
  await clear();
  await choose(form, 'simpleKind', 'income');
  await pickResult(form, '自家消費', '自家消費');
  await choose(form, 'simpleQuestion-0', 'other');
  await form.locator('[name="simple-cost"]').fill('0');
  await form.locator('[name="simple-price"]').fill('0');
  await toDetailed(form);
  await expect(page.locator('[name="entryDate"]')).toBeVisible();
});

test('未定の値や受け付けられない値がある内容は、金額を未定に出し、打ったとおりの入力も出す', async ({
  page,
}) => {
  await start(page);
  await seed(page, { settings: SMALL_FILER });
  const form = page.getByTestId('simple-entry-form');
  const clear = async () => {
    await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
    await toSimple(page);
  };
  const amountOpen = m.simple_summary_unknown({ field: m.simple_missing_amount({}, ja) }, ja);
  await pickResult(form, '電車代', '電車代');
  await choose(form, 'simplePayment', '1130');
  await form.locator('[name="simple-amount"]').fill('5000');
  await form.locator('[name="simpleDate"]').fill('');
  await toDetailed(form);
  await contains(
    page,
    m.simple_summary_unknown({ field: m.simple_missing_invoice({}, ja) }, ja),
    m.simple_summary_free_limit(
      { reason: m.journal_invoice_transport({}, ja), limit: '¥30,000' },
      ja,
    ),
    m.simple_missing_date({}, ja),
  );
  await clear();
  await choose(form, 'simpleKind', 'income');
  await pickResult(form, '売上', '売上');
  await choose(form, 'simpleIncomeSource', 'new');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '90000');
  await form.locator('[name="simple-withheld"]').fill('1万');
  await toDetailed(form);
  await contains(page, `4110 売上高、${amountOpen}`, '源泉徴収された金額：1万');
  await clear();
  await choose(form, 'simpleKind', 'income');
  await pickResult(form, '自家消費', '自家消費');
  await choose(form, 'simpleQuestion-0', 'other');
  await form.locator('[name="simple-cost"]').fill('300');
  await form.locator('[name="simple-price"]').fill('500');
  await form.locator('[name="simple-amount"]').fill('1');
  await form.locator('[name="simple-amount"]').fill('');
  await toDetailed(form);
  await contains(page, amountOpen);
  await clear();
  await pickResult(form, '軽油', '軽油');
  await choose(form, 'simpleQuestion-0', 'businessOnly');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '2000');
  await form.locator('[name="simple-untaxed"]').fill('3000');
  await toDetailed(form);
  await contains(page, `5200 消耗品費、${amountOpen}`);
});

test('記帳済みの資産の返金は、請求書の未定に消費税に影響しないことを添える', async ({ page }) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await chooseRefund(form, 'パソコン');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '40000');
  await choose(form, 'simpleBookedAsAsset', 'yes');
  await toDetailed(form);
  await contains(page, m.simple_missing_invoice({}, ja) + m.simple_summary_no_tax_effect({}, ja));
});

test('借方・貸方の入力を覚えていても保留中の項目は簡単入力で開き、覚えた方法は変わらない', async ({
  page,
}) => {
  const form = await start(page);
  await pickResult(form, '文房具', '文房具');
  await postpone(page, form, '文房具');
  await useDetailedForm(page);
  await decide(page, '文房具');
  await expect(form.locator('[data-selected]')).toContainText('文房具');
  await page.reload();
  await expect(page.locator('[name="entryDate"]')).toBeVisible();
});

test('回収できない代金は支払方法を一覧に出し、家事消費は仕入れた値段と売値を出す', async ({
  page,
}) => {
  const form = await start(page);
  await pickResult(form, '貸し倒れ', '貸し倒れ');
  await choose(form, 'simplePayment', '1130');
  await toDetailed(form);
  await contains(page, m.simple_reason_badDebt({}, ja), m.simple_pay_bank({}, ja));
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('');
  await expect(page.locator('[name="credit-account-0"]')).toHaveValue('');
  await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
  await toSimple(page);
  await choose(form, 'simpleKind', 'income');
  await pickResult(form, '自家消費', '自家消費');
  await choose(form, 'simpleQuestion-0', 'other');
  await form.locator('[name="simple-cost"]').fill('300');
  await form.locator('[name="simple-price"]').fill('500');
  await toDetailed(form);
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('1610');
  await contains(page, '仕入れた値段：300', 'ふだんの売値：500');
});

test('見出しは、記帳できない理由、表示を切った科目、未定の順に出す', async ({ page }) => {
  await start(page);
  const form = page.getByTestId('simple-entry-form');
  const clear = async () => {
    await press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
    await toSimple(page);
  };
  await choose(form, 'simpleKind', 'movement');
  await choose(form, 'simpleMovement', 'securityDeposit');
  await toDetailed(form);
  await contains(page, m.simple_reason_securityDeposit({}, ja));
  await clear();
  await pickResult(form, '文房具', '文房具');
  await toDetailed(form);
  await contains(page, m.simple_handover_undecided({}, ja));
  await clear();
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('accounts', 'readwrite');
          const store = tx.objectStore('accounts');
          const all = store.getAll();
          all.onsuccess = () => {
            for (const row of all.result as { code: string; isActive?: boolean }[]) {
              if (row.code === '5200') {
                store.put({ ...row, isActive: false });
              }
            }
          };
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await pickResult(form, '文房具', '文房具');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '1000');
  // 開き直した直後は科目の読み込みを待たないと、表示を切った扱いにならないことがある
  await expect(form.getByText(m.simple_inactive_notice({ account: '消耗品費' }, ja))).toBeVisible();
  await toDetailed(form);
  await contains(page, m.simple_summary_inactive({ account: '消耗品費' }, ja));
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('');
});

test('科目を何度選び直しても、割合は一覧に残る', async ({ page }) => {
  await start(page);
  await seed(page, {
    settings: [...GENERAL_FILER, setting('homeOfficeAccountRatios', { '5130': '0.5' })],
  });
  const form = page.getByTestId('simple-entry-form');
  await sharedPower(form);
  await form.locator('[name="simpleShare"]').fill('30');
  await postpone(page, form, '電気代');
  await useDetailedForm(page);
  await decideInDetailed(page, '電気代');
  await page.locator('[name="debit-account-0"]').selectOption('1610');
  await page.locator('[name="debit-account-0"]').selectOption('5130');
  await contains(page, '事業で使う割合 30%');
});

for (const locale of ['ja', 'en', 'zh-TW'] as const) {
  test(`${locale} 320px: 一覧と元の内容は横にはみ出さない`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
    await start(page);
    await seed(page, { settings: GENERAL_FILER });
    const form = page.getByTestId('simple-entry-form');
    const word = locale === 'ja' ? 'パソコン' : locale === 'en' ? 'computer' : '電腦';
    const refund = locale === 'ja' ? '携帯代' : locale === 'en' ? 'mobile phone bill' : '手機費';
    const next = () => press(form.getByRole('button', { name: m.simple_next({}, { locale }) }));
    const toOther = () =>
      page.locator('input[name="entryFormMode"][value="detailed"]').press('Space');
    const clear = async () => {
      await press(page.getByRole('button', { name: m.journal_form_clear({}, { locale }) }));
      await toSimple(page);
    };
    await next();
    await pickResult(form, word, word);
    await next();
    await choose(form, 'simplePayment', '1130');
    await next();
    await choose(form, 'simpleBusinessOnly', 'yes');
    await form.locator('[name="simple-amount"]').fill('250000');
    await toOther();
    await expect(summaryBox(page)).toBeVisible();
    expect(await overflowing(page.locator('form'))).toEqual([]);
    await clear();
    await choose(form, 'simpleKind', 'movement');
    await next();
    await choose(form, 'simpleMovement', 'purchaseRefund');
    await pickResult(form, refund, refund);
    await choose(form, 'simpleQuestion-0', 'shared');
    await next();
    await choose(form, 'simplePayment', '1130');
    await toOther();
    await expect(summaryBox(page)).toContainText(m.simple_summary_split_refund({}, { locale }));
    expect(await overflowing(page.locator('form'))).toEqual([]);
    await clear();
    await choose(form, 'simpleKind', 'expense');
    await next();
    await pickResult(form, word, word);
    await next();
    await choose(form, 'simplePayment', '1130');
    await next();
    await choose(form, 'simpleBusinessOnly', 'yes');
    await form.locator('[name="simple-amount"]').fill('99999999999');
    await choose(form, 'simpleIsAsset', 'no');
    await choose(form, 'simpleInvoiceAnswer', 'yes');
    await toOther();
    await page.locator('[name="debit-account-0"]').selectOption('1610');
    await expect(
      page.getByRole('button', { name: m.simple_original_restore({}, { locale }) }),
    ).toBeVisible();
    expect(await overflowing(page.locator('form'))).toEqual([]);
  });
}
async function bookedReceipt(form: Locator): Promise<void> {
  await choose(form, 'simpleKind', 'income');
  await pickResult(form, '売上', '売上');
  await choose(form, 'simpleIncomeSource', 'booked');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '50000');
}
const clearDetailed = (page: Page) =>
  press(page.getByRole('button', { name: m.journal_form_clear({}, ja) }));
const offered = (page: Page, name: string, value: string) =>
  page.locator(`[name="${name}"] option[value="${value}"]`);
async function typeExpense(page: Page, account: string, amount: string): Promise<void> {
  await page.locator('[name="entryDate"]').fill('2026-06-30');
  await page.locator('[name="entryDescription"]').fill('打ち直した支出');
  await typeLine(page, 'debit', 0, { account, amount, rate: '0.1' });
  await typeLine(page, 'credit', 0, { account: '1130', amount });
}

test('手数料の無い入金を引き継いでからクリアすると、次の取引はその取引額で尋ねる', async ({
  page,
}) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await bookedReceipt(form);
  await toDetailed(form);
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('1130');
  await clearDetailed(page);
  await typeExpense(page, '5140', '50000');
  await expect(page.locator('[name="debit-invoice-0"]')).toBeVisible();
  await expect(offered(page, 'debit-invoice-0', 'transport')).toHaveCount(0);
  // 上限より少ない額なら、開いたばかりの画面と同じく選べる
  await typeExpense(page, '5140', '20000');
  await expect(offered(page, 'debit-invoice-0', 'transport')).toHaveCount(1);
});

test('少額特例の対象者が引き継いだ入金を追加した後も、請求書の欄は開いたばかりの画面と同じ', async ({
  page,
}) => {
  await start(page);
  await seed(page, { settings: SMALL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await bookedReceipt(form);
  await toDetailed(form);
  await addEntry(page);
  await typeExpense(page, '5200', '50000');
  await expect(page.locator('[name="debit-invoice-0"]')).toBeVisible();
  await typeExpense(page, '5200', '5000');
  await expect(page.locator('[name="debit-invoice-0"]')).toHaveCount(0);
});

for (const end of ['クリア', '追加'] as const) {
  test(`引き継いだ返金の購入額は、${end}の後の取引には使わない`, async ({ page }) => {
    await start(page);
    await seed(page, { settings: GENERAL_FILER });
    const form = page.getByTestId('simple-entry-form');
    await chooseRefund(form, '文房具');
    await choose(form, 'simplePayment', '1130');
    await fillDate(form, '5000');
    await choose(form, 'simpleBookedAsAsset', 'no');
    await form.locator('[name="simple-purchaseAmount"]').fill('50000');
    await choose(form, 'simpleRefundInvoice', 'yes');
    await toDetailed(form);
    // 引き継いだ取引は購入額で尋ねる
    await expect(page.locator('[name="credit-invoice-0"]')).toHaveValue('yes');
    await expect(offered(page, 'credit-invoice-0', 'transport')).toHaveCount(0);
    if (end === 'クリア') {
      await clearDetailed(page);
    } else {
      await addEntry(page);
    }
    await typeExpense(page, '5140', '5000');
    await page.locator('[name="debit-invoice-0"]').selectOption('transport');
    await addEntry(page);
    expect((await storedEntries(page)).at(-1)).toEqual([
      'credit 1130 5000 0',
      'debit 5140 5000 0.1 invoice',
    ]);
  });
}

test('クリアすると引き継いだ日付と所得区分も残らず、打っただけの画面のクリアは日付と区分を残す', async ({
  page,
}) => {
  await start(page);
  await enableRealEstate(page);
  const form = page.getByTestId('simple-entry-form');
  const today = await form.locator('[name="simpleDate"]').inputValue();
  await pickResult(form, 'アパートローン', 'アパートローン');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '90000');
  await form.locator('[name="simple-interest"]').fill('10000');
  await toDetailed(form);
  const business = page.getByRole('radio', {
    name: m.journal_form_income_type_business({}, ja),
  });
  const realEstate = page.getByRole('radio', {
    name: m.journal_form_income_type_real_estate({}, ja),
  });
  const date = page.locator('[name="entryDate"]');
  await expect(realEstate).toHaveAttribute('aria-checked', 'true');
  await clearDetailed(page);
  await expect(date).toHaveValue(today);
  await expect(business).toHaveAttribute('aria-checked', 'true');
  await date.fill('2026-05-05');
  await press(realEstate);
  await clearDetailed(page);
  await expect(date).toHaveValue('2026-05-05');
  await expect(realEstate).toHaveAttribute('aria-checked', 'true');
});

test('元の内容の請求書の答えは、引き継いだ時点の取引額で出す', async ({ page }) => {
  await start(page);
  await seed(page, { settings: GENERAL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '電車代', '電車代');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '25000');
  await toDetailed(form);
  const invoice = page.locator('[name="debit-invoice-0"]');
  await expect(invoice).toHaveValue('transport');
  await typeLine(page, 'debit', 0, { amount: '50000' });
  await expect(invoice).toHaveValue('no');
  const debit = originalLine(page).filter({ hasText: '借方' });
  await expect(debit).toContainText(m.journal_invoice_transport({}, ja));
  await expect(debit).toContainText('¥25,000');
  await press(debit.getByRole('button', { name: m.simple_original_restore({}, ja) }));
  await expect(invoice).toHaveValue('transport');
  await expect(debit).toHaveCount(0);
});

test('元の内容の少額特例の答えは、返金の金額を直しても出る', async ({ page }) => {
  await start(page);
  await seed(page, { settings: SMALL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await chooseRefund(form, '文房具');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '5000');
  await choose(form, 'simpleBookedAsAsset', 'no');
  await choose(form, 'simpleRefundInvoice', 'smallAmount');
  await toDetailed(form);
  await typeLine(page, 'debit', 0, { amount: '50000' });
  await typeLine(page, 'credit', 0, { amount: '50000' });
  await expect(originalLine(page).filter({ hasText: '貸方' })).toContainText(
    m.simple_refund_invoice_smallAmount({}, ja),
  );
});

test('少額特例で請求書の欄が消える金額に直しても、元の内容は答えを出す', async ({ page }) => {
  await start(page);
  await seed(page, { settings: SMALL_FILER });
  const form = page.getByTestId('simple-entry-form');
  await pickResult(form, '文房具', '文房具');
  await choose(form, 'simplePayment', '1130');
  await fillDate(form, '20000');
  await choose(form, 'simpleInvoiceAnswer', 'yes');
  await toDetailed(form);
  await typeLine(page, 'debit', 0, { amount: '5000' });
  await expect(page.locator('[name="debit-invoice-0"]')).toHaveCount(0);
  await expect(originalLine(page).filter({ hasText: '借方' })).toContainText(
    m.simple_summary_invoice({ answer: m.journal_invoice_yes({}, ja) }, ja),
  );
});

type Disturbed = 'accounts' | 'taxRegistration';
// 画面の読み取りを IndexedDB の側で遅らせるか失敗させる。書き込みの取引には触れない
async function disturbReads(page: Page, target: Disturbed, how: 'hold' | 'reject'): Promise<void> {
  await page.addInitScript(
    ({ target, how }) => {
      const waiting: (() => void)[] = [];
      let released = false;
      (window as unknown as { releaseReads: () => void }).releaseReads = () => {
        released = true;
        for (const run of waiting.splice(0)) {
          run();
        }
      };
      const disturbed = (store: IDBObjectStore, query: unknown) =>
        store.transaction.mode === 'readonly' &&
        (target === 'accounts'
          ? store.name === 'accounts'
          : store.name === 'settings' && query === target);
      const hold = (request: IDBRequest) => {
        let handler: ((event: Event) => void) | null = null;
        Object.defineProperty(request, 'onsuccess', {
          configurable: true,
          get: () => handler,
          set: (value: (event: Event) => void) => {
            handler = value;
          },
        });
        request.addEventListener('success', (event) => {
          const run = () => handler?.call(request, event);
          if (released) {
            run();
          } else {
            waiting.push(run);
          }
        });
      };
      for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype]) {
        for (const method of ['get', 'getAll'] as const) {
          const original = proto[method] as (...args: unknown[]) => IDBRequest;
          Object.defineProperty(proto, method, {
            configurable: true,
            writable: true,
            value(this: IDBObjectStore | IDBIndex, ...args: unknown[]) {
              const store = this instanceof IDBIndex ? this.objectStore : this;
              if (!disturbed(store, args[0]) || sessionStorage.getItem('readsRestored') !== null) {
                return original.apply(this, args);
              }
              if (how === 'reject') {
                throw new DOMException('read failed', 'UnknownError');
              }
              const request = original.apply(this, args);
              hold(request);
              return request;
            },
          });
        }
      }
    },
    { target, how },
  );
  await page.reload();
}
const loadingText = (page: Page, locale: 'ja' | 'en' | 'zh-TW' = 'ja') =>
  page.getByRole('status').filter({ hasText: m.home_entry_loading({}, { locale }) });
const failedBox = (page: Page, locale: 'ja' | 'en' | 'zh-TW' = 'ja') =>
  page.getByRole('alert').filter({ hasText: m.home_entry_failed({}, { locale }) });

for (const { target, title } of [
  { target: 'accounts', title: '科目' },
  { target: 'taxRegistration', title: '消費税の設定' },
] as const) {
  test(`${title}が届くまで記帳欄を出さず、届いた後は請求書を尋ねて按分する`, async ({ page }) => {
    await start(page);
    await seed(page, {
      settings: [...GENERAL_FILER, setting('homeOfficeAccountRatios', { '5200': '0.5' })],
    });
    await disturbReads(page, target, 'hold');
    const form = page.getByTestId('simple-entry-form');
    await expect(loadingText(page)).toBeVisible();
    // 他の読み込みが届いた後も出ないことを見る
    await page.waitForTimeout(500);
    await expect(loadingText(page)).toBeVisible();
    await expect(form).toHaveCount(0);

    await page.evaluate(() => (window as unknown as { releaseReads: () => void }).releaseReads());
    await expect(form).toBeVisible();
    await expect(loadingText(page)).toHaveCount(0);
    await pickResult(form, '文房具', '文房具');
    await choose(form, 'simplePayment', '1110');
    await form.locator('[name="simpleDate"]').fill('2026-06-30');
    await form.locator('[name="simple-amount"]').fill('10000');
    await expect(form.getByRole('button', { name: '仕訳を追加' })).toBeDisabled();
    await choose(form, 'simpleInvoiceAnswer', 'yes');
    await save(form);
    expect(await detailedLines(page)).toEqual([
      'credit 1110 10000',
      'debit 1610 5000',
      'debit 5200 5000 invoice',
    ]);
  });
}

test('科目を読めないと記帳欄の代わりに知らせ、読み込み直すと記帳できる', async ({ page }) => {
  await start(page);
  await disturbReads(page, 'accounts', 'reject');
  const form = page.getByTestId('simple-entry-form');
  await expect(failedBox(page)).toBeVisible();
  await expect(page.getByText(m.error_banner_message({}, ja))).toBeVisible();
  await expect(form).toHaveCount(0);

  await page.evaluate(() => sessionStorage.setItem('readsRestored', '1'));
  await press(failedBox(page).getByRole('button', { name: m.error_reload({}, ja) }));
  await expect(form).toBeVisible();
  await expect(failedBox(page)).toHaveCount(0);
  await expect(page.getByText(m.error_banner_message({}, ja))).toHaveCount(0);
});

for (const locale of ['ja', 'en', 'zh-TW'] as const) {
  for (const how of ['hold', 'reject'] as const) {
    test(`320px の ${locale} で、記帳欄の代わりの表示がはみ出さない（${how}）`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
      await start(page);
      await disturbReads(page, 'accounts', how);
      const box = how === 'hold' ? loadingText(page, locale) : failedBox(page, locale);
      await expect(box).toBeVisible();
      const outside = await box.evaluate((element) =>
        [element, ...element.querySelectorAll('*')]
          .filter((e) => {
            const rect = e.getBoundingClientRect();
            return rect.left < 0 || rect.right > 320 || e.scrollWidth > e.clientWidth + 1;
          })
          .map((e) => e.outerHTML),
      );
      expect(outside).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      );
    });
  }
}

test('自分の項目をキーボードだけで追加して記帳し、読み込み直しても残る', async ({ page }) => {
  const form = await start(page);
  const name = '推し活グッズ';
  const search = form.locator('[name="simpleSearch"]');
  const add = form.getByRole('button', { name: m.simple_item_add({}, ja) });
  const dialog = page.getByRole('alertdialog');
  const nameField = dialog.locator('[name="addItemName"]');
  await search.pressSequentially(name);

  await press(add);
  await expect(nameField).toBeFocused();
  await expect(nameField).toHaveValue(name);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();

  await press(add);
  await choose(dialog, 'addItemAccount', '5200');
  await press(dialog.getByRole('button', { name: m.common_cancel({}, ja) }));
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();

  await press(add);
  await expect(nameField).toBeFocused();
  await choose(dialog, 'addItemAccount', '5200');
  await press(dialog.getByRole('button', { name: m.frequent_items_register({}, ja) }));
  await expect(dialog).toHaveCount(0);
  await expect(form.locator('[data-selected]')).toBeFocused();
  await expect(form.getByText(m.frequent_items_saved({}, ja))).toBeVisible();
  await expect(form.locator('[name="simpleDescription"]')).toHaveValue(name);

  await choose(form, 'simplePayment', '1110');
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').pressSequentially('1200');
  await save(form);
  expect(await storedLines(page)).toEqual(['credit 1110 1200', 'debit 5200 1200']);
  await expect(page.getByRole('cell', { name })).toBeVisible();

  await page.reload();
  await press(form.getByRole('button', { name: m.simple_search_list_open({}, ja) }));
  const own = form
    .locator('section section')
    .filter({ has: page.getByRole('heading', { name: m.frequent_items_title({}, ja) }) });
  await press(own.getByRole('button', { name }));
  await expect(form.locator('[data-selected]')).toBeFocused();
  await expect(form.locator('[name="simpleDescription"]')).toHaveValue(name);
});

for (const locale of ['ja', 'en', 'zh-TW'] as const) {
  test(`${locale} 320px: 項目の追加と一覧は横にはみ出さず、ボタンに届く`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
    const form = await start(page);
    await enableRealEstate(page);
    const name = 'W'.repeat(60);
    const dialog = page.getByRole('alertdialog');
    await press(form.getByRole('button', { name: m.simple_next({}, { locale }) }));

    await press(form.getByRole('button', { name: m.simple_item_add({}, { locale }) }));
    const register = dialog.getByRole('button', {
      name: m.frequent_items_register({}, { locale }),
    });
    const cancel = dialog.getByRole('button', { name: m.common_cancel({}, { locale }) });
    const reachable = async () => {
      await expect(register).toBeInViewport({ ratio: 1 });
      await expect(cancel).toBeInViewport({ ratio: 1 });
    };
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await reachable();
    await dialog.locator('[name="addItemName"]').fill(name);
    // 私用の支払いは選択肢の最後にある
    const last = dialog.locator('input[name="addItemAccount"][value="1610"]');
    await last.locator('..').scrollIntoViewIfNeeded();
    await expect(last.locator('..')).toBeInViewport();
    await reachable();
    await press(register);
    await expect(dialog.getByRole('alert')).toHaveText(
      m.simple_item_add_error_which({}, { locale }),
    );
    await expect(dialog.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await reachable();
    expect(await overflowing(dialog)).toEqual([]);
    expect(
      await dialog
        .locator('form > div')
        .first()
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBe(0);

    await choose(dialog, 'addItemAccount', '1610');
    await press(register);
    await expect(dialog).toHaveCount(0);
    await expect(form.locator('[data-selected]')).toBeFocused();
    expect(await overflowing(page.locator('form'))).toEqual([]);
    await press(form.getByRole('button', { name: m.simple_change({}, { locale }) }));
    await press(form.getByRole('button', { name: m.simple_search_list_open({}, { locale }) }));
    await expect(
      form.getByRole('heading', { name: m.frequent_items_title({}, { locale }) }),
    ).toBeVisible();
    expect(await overflowing(page.locator('form'))).toEqual([]);
  });
}
