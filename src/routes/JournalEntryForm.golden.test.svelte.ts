import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { writeFileSync } from 'node:fs';
import { db } from '../db/db';
import { m } from '../paraglide/messages';
import type { DraftLine } from '../domain/frequent-items';
import { comparableEntry, GOLDEN_SCENARIOS } from '../domain/manual-entry.golden.test-helper';
import golden from '../domain/manual-entry.golden.fixture.json';

const { default: JournalEntryForm } = await import('./JournalEntryForm.svelte');

let container: HTMLElement;
let instance: Record<string, unknown>;

const settle = () => new Promise((r) => setTimeout(r, 50));

function setInput(name: string, value: string): void {
  const el = container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
// happy-dom では選んだ option が :checked に当たらず、bind は無効でない最初の option を読むため、他を無効にして選ぶ
function setSelect(name: string, value: string): void {
  const select = container.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
  const options = Array.from(select.options);
  if (!options.some((o) => o.value === value)) {
    const option = document.createElement('option');
    option.value = value;
    select.appendChild(option);
    options.push(option);
  }
  const disabled = options.map((o) => o.disabled);
  options.forEach((o) => (o.disabled = o.value !== value));
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
  options.forEach((o, i) => (o.disabled = disabled[i]!));
}
// 補助科目・品目・税率の欄は DB の読み込み後に届くので、欄と選択肢が現れるまで待つ。
async function loaded(name: string, value?: string): Promise<HTMLSelectElement> {
  return vi.waitFor(() => {
    const found = container.querySelector<HTMLSelectElement>(`select[name="${name}"]`);
    expect(found, name).not.toBeNull();
    if (value !== undefined) {
      expect(Array.from(found!.options).map((o) => o.value)).toContain(value);
    }
    return found!;
  });
}
async function setTaxRate(name: string, rate: number): Promise<void> {
  const select = await loaded(name);
  const options = Array.from(select.options);
  const index = [0, 0.08, 0.1].indexOf(rate);
  options.forEach((o, i) => (o.disabled = i !== index));
  select.selectedIndex = index;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
  options.forEach((o) => (o.disabled = false));
}
function click(label: string): void {
  Array.from(container.querySelectorAll('button'))
    .find((b) => b.textContent?.trim() === label)!
    .click();
  flushSync();
}

async function fillSide(side: 'debit' | 'credit', lines: Partial<DraftLine>[]): Promise<void> {
  for (let i = 1; i < lines.length; i++) {
    click(side === 'debit' ? m.journal_form_add_debit() : m.journal_form_add_credit());
  }
  for (const [i, line] of lines.entries()) {
    setSelect(`${side}-account-${i}`, line.accountCode!);
    // 科目の選択は既定比率を非同期で書き戻すため、待ってから他の欄を入れる
    await settle();
    if (line.subAccountId) {
      await loaded(`${side}-subaccount-${i}`, line.subAccountId);
      setSelect(`${side}-subaccount-${i}`, line.subAccountId);
    }
    if (line.taxRate !== undefined) {
      await setTaxRate(`${side}-tax-rate-${i}`, line.taxRate);
    }
    if (line.taxIncluded === false) {
      const row = container.querySelector(
        `select[name="${side}-usage-category-${i}"]`,
      )!.parentElement!;
      row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      flushSync();
    }
    if (line.homeOfficeRatio) {
      setInput(`${side}-home-office-ratio-${i}`, line.homeOfficeRatio);
    }
    if (line.taxCategory) {
      setSelect(`${side}-tax-category-${i}`, line.taxCategory);
    }
    if (line.inputUsageCategory) {
      setSelect(`${side}-usage-category-${i}`, line.inputUsageCategory);
    }
    if (line.itemId) {
      await loaded(`${side}-item-${i}`, line.itemId);
      setSelect(`${side}-item-${i}`, line.itemId);
      if (line.quantity) {
        setInput(`${side}-quantity-${i}`, line.quantity);
      }
    }
  }
  for (const [i, line] of lines.entries()) {
    setInput(`${side}-amount-${i}`, line.amount!);
  }
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.inventoryItems.add({ id: 'item1', name: '商品A' });
  await db.subAccounts.add({ id: 'sub1', accountCode: '1130', name: '銀行B' });
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(JournalEntryForm, { target: container, props: {} });
  await settle();
});

afterEach(async () => {
  unmount(instance);
  container.remove();
  await db.delete();
});

const recorded: Record<string, unknown> = {};

describe('記帳画面が書き込む仕訳の固定', () => {
  test.each(GOLDEN_SCENARIOS.map((s) => [s.name, s] as const))('%s', async (name, scenario) => {
    setInput('entryDate', scenario.date);
    setInput('entryDescription', scenario.description);
    setInput('entryDepartment', scenario.department);
    await fillSide('debit', scenario.debits);
    await fillSide('credit', scenario.credits);
    container.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    const entries = await vi.waitFor(async () => {
      const found = await db.journalEntries.toArray();
      expect(found).toHaveLength(1);
      return found;
    });
    const lines = await db.journalLines.toArray();
    const actual = comparableEntry(entries[0]!, lines);
    recorded[name] = actual;
    expect(actual).toEqual((golden as Record<string, unknown>)[name]);
  });
});
