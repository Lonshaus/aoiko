import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { setSetting } from '../lib/settings';
import { saveTextFile } from '../lib/save-file';
import { toIndexable } from '../lib/decimal';
import { newId } from '../lib/id';
import { ledger } from '../stores/ledger.svelte';
import { m } from '../paraglide/messages';
import type { Account, JournalLine } from '../db/types';

vi.mock('../lib/save-file', () => ({
  saveTextFile: vi.fn(async () => 'saved' as const),
}));

const { default: Reports } = await import('./Reports.svelte');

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
}

async function seed(date: string, line: Partial<JournalLine>): Promise<string> {
  const entryId = newId();
  await db.journalEntries.add({
    id: entryId,
    date,
    year: Number(date.slice(0, 4)),
    description: 'テスト',
    status: 'confirmed',
    source: 'manual',
    createdAt: 1,
    confirmedAt: 1,
  });
  const amount = line.amount ?? '1100000';
  await db.journalLines.add({
    id: newId(),
    entryId,
    side: 'credit',
    accountCode: '4110',
    amount,
    amountIndexed: toIndexable(amount),
    taxRate: 0.1,
    taxIncluded: true,
    invoiceCompliant: true,
    ...line,
  });
  return entryId;
}

async function remove(entryId: string): Promise<void> {
  await db.journalEntries.delete(entryId);
  await db.journalLines.where('entryId').equals(entryId).delete();
}

async function mountReports(year: number): Promise<void> {
  await setSetting('currentYear', year);
  await waitFor(() => ledger.currentYear === year);
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Reports, { target: container, props: {} });
  await waitFor(() => container!.querySelector('input[name="interimPriorNenAmount"]') !== null);
}

function buttons(label: string): HTMLButtonElement[] {
  return Array.from(container!.querySelectorAll('button')).filter(
    (b) => (b.textContent ?? '').trim() === label,
  );
}

async function showInterim(label: string): Promise<void> {
  const el = container!.querySelector<HTMLInputElement>('input[name="interimPriorNenAmount"]')!;
  el.value = '600000';
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
  await waitFor(() => buttons(label).length === 2);
}

const EXPORTS = [
  ['2割特例', m.reports_consumption_tax_xtx_two_wari_download(), false],
  ['簡易課税', m.reports_consumption_tax_xtx_simplified_download(), false],
  ['一般課税', m.reports_consumption_tax_xtx_general_download(), false],
  ['仮決算', m.reports_consumption_tax_xtx_general_download(), true],
] as const;

async function exportButton(label: string, interim: boolean): Promise<HTMLButtonElement> {
  if (interim) {
    await showInterim(label);
  }
  await waitFor(() => buttons(label).length > 0);
  return buttons(label)[interim ? 1 : 0]!;
}

const saved = (): string[] => vi.mocked(saveTextFile).mock.calls.map((c) => c[0] as string);
const text = (): string => container!.textContent ?? '';

beforeEach(async () => {
  await db.delete();
  await db.open();
  for (const year of [2026, 2027]) {
    const accounts: Account[] = ACCOUNTS_2026.map((a) => ({ ...a, year }));
    await db.accounts.bulkPut(accounts);
  }
  await setSetting('userRiyoshaId', '1234567890123456');
  await setSetting('userFilerName', '青井 太郎');
  await setSetting('userFilerZip', '1800001');
  await setSetting('userFilerAddress', '東京都武蔵野市〇〇1-2-3');
  await setSetting('userZeimushoCode', '01101');
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  await db.delete();
  vi.clearAllMocks();
});

describe('消費税の .xtx は様式に書けない明細があると出力しない', () => {
  test.each(EXPORTS)(
    '%s：2026 年分は 1% の売上げや輸入消費税 1% が 1 件でもあると断り、無ければ同じ内容を出力する',
    async (_kind, label, interim) => {
      await seed('2026-02-01', {});
      await mountReports(2026);
      const target = await exportButton(label, interim);
      const error = m.reports_consumption_xtx_unsupported_rate({ count: 1 });
      target.click();
      await waitFor(() => saved().length === 1);

      const offending: Partial<JournalLine>[] = [
        { taxRate: 0.01, amount: '1010' },
        {
          side: 'debit',
          accountCode: '5200',
          taxRate: 0,
          amount: '780',
          taxCategory: 'importTax1',
        },
      ];
      for (const [index, line] of offending.entries()) {
        const entryId = await seed('2026-03-01', line);
        target.click();
        await waitFor(() => text().includes(error));
        await new Promise((r) => setTimeout(r, 50));
        expect(saved()).toHaveLength(index + 1);
        await remove(entryId);
        target.click();
        await waitFor(() => saved().length === index + 2);
        expect(text()).not.toContain(error);
      }
      expect(new Set(saved()).size).toBe(1);
    },
  );

  test.each(EXPORTS.slice(1))(
    '%s：2027 年分は新しい様式に対応していないため出力しない',
    async (_kind, label, interim) => {
      await seed('2027-02-01', {});
      await mountReports(2027);
      (await exportButton(label, interim)).click();
      await waitFor(() =>
        text().includes(m.reports_consumption_xtx_unsupported_year({ year: 2027 })),
      );
      expect(saved()).toHaveLength(0);
    },
  );
});

describe('計算に入らない税率の明細の案内', () => {
  test('件数を示し、1% の明細は数えない', async () => {
    await seed('2027-05-01', { taxRate: 0.01, amount: '1010000' });
    await mountReports(2027);
    await waitFor(() => text().includes('¥1,000,000'));
    expect(text()).not.toContain(m.reports_consumption_unsupported_rate({ count: 1 }));
    await seed('2027-05-02', { taxRate: 0.05, amount: '1000' });
    await waitFor(() => text().includes(m.reports_consumption_unsupported_rate({ count: 1 })));
  });
});
