// 簡易入力の「AI に候補を聞く」。何を送るか、いつ送るか、遅れた答えをどう扱うかを画面の操作で確かめる。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { m } from '../paraglide/messages';
import { analysis } from '../stores/analysis.svelte';
import { entryDraft } from '../stores/entry-draft.svelte';
import { ledger } from '../stores/ledger.svelte';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import Home from './Home.svelte';

const QUERY = 'ヌイグルミQZ1';
const GEMINI = 'generativelanguage.googleapis.com';

type Sent = { url: string; body: string };
type Reply = { status: number; content: unknown } | 'pending';
let sent: Sent[] = [];
let reply: () => Reply;
let release: ((content: unknown) => void) | undefined;
let instance: Record<string, unknown> | undefined;
let container: HTMLElement;

function httpResponse(status: number, content: unknown): Response {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  return Response.json(
    {
      candidates: [{ content: { parts: [{ text }] } }],
      choices: [{ message: { content: text } }],
    },
    { status },
  );
}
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
const settle = async () => {
  await new Promise((r) => setTimeout(r, 60));
  flushSync();
};

const button = (root: ParentNode, label: string) =>
  Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
const askButton = () => button(container, m.suggest_button());
const dialog = () => document.body.querySelector<HTMLElement>('[data-slot="alert-dialog-content"]');
const suggestions = () =>
  Array.from(
    container.querySelectorAll<HTMLElement>(`ul[aria-label="${m.suggest_results()}"] button`),
  );
function press(root: ParentNode, label: string): void {
  const found = button(root, label);
  expect(found, label).toBeDefined();
  found!.click();
  flushSync();
}
function type(name: string, value: string): void {
  const el = container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  expect(el, name).not.toBeNull();
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
function choose(name: string, value: string): void {
  container.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!.click();
  flushSync();
}
async function open(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Home, { target: container, props: {} });
  flushSync();
  await waitFor(() => container.querySelector('[data-testid="simple-entry-form"]'));
}
async function close(): Promise<void> {
  if (instance) {
    await unmount(instance);
    instance = undefined;
    container.remove();
  }
}
async function openAndSearch(query = QUERY): Promise<void> {
  await open();
  type('simpleSearch', query);
  await waitFor(askButton);
}

beforeEach(async () => {
  sent = [];
  release = undefined;
  reply = () => ({ status: 200, content: { accounts: ['5200', '5170'] } });
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    sent.push({ url, body: String(init.body) });
    const next = reply();
    if (next !== 'pending') {
      return Promise.resolve(httpResponse(next.status, next.content));
    }
    return new Promise<Response>((resolve, reject) => {
      release = (content) => resolve(httpResponse(200, content));
      init.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
    });
  });
  await db.delete();
  await db.open();
  await db.accounts.bulkPut(ACCOUNTS_2026.map((a) => ({ ...a })));
  await setSetting('currentYear', 2026);
  await setSetting('entryFormMode', 'simple');
  await setSetting('aiEngine', 'gemini');
  await setSetting('geminiApiKey', 'KEYMARK');
  await setSetting('geminiModel', 'gemini-2.5-flash');
  await waitFor(() => ledger.currentYear === 2026 && ledger.allAccounts.length > 0);
  await waitFor(() => ledger.entryFormMode === 'simple' && ledger.selectableAccounts.length > 0);
});

afterEach(async () => {
  await close();
  delete (window as unknown as { __aoikoNative?: unknown }).__aoikoNative;
  entryDraft.take();
  await new Promise((r) => setTimeout(r, 200));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ボタンを出す条件', () => {
  test('候補が 1 つも無いときだけ出す', async () => {
    await open();
    expect(askButton()).toBeUndefined();
    type('simpleSearch', '電車');
    await settle();
    expect(askButton()).toBeUndefined();
    type('simpleSearch', QUERY);
    await waitFor(askButton);
    expect(sent).toEqual([]);
  });

  test('AI の設定が無ければ出さない', async () => {
    await db.settings.delete('geminiApiKey');
    await open();
    type('simpleSearch', QUERY);
    await waitFor(() => container.textContent?.includes(m.simple_search_none()));
    await settle();
    expect(askButton()).toBeUndefined();
  });
});

describe('送信前の確認', () => {
  test('ほかの機能の確認を省略していても、内容と送信先を見せてから送る', async () => {
    await setSetting('skipExternalSendConfirm', true);
    await openAndSearch(`  ${QUERY}\u202e<b>x</b>`);
    press(container, m.suggest_button());
    await waitFor(dialog);
    expect(sent).toEqual([]);
    expect(dialog()!.textContent).toContain(GEMINI);
    expect(dialog()!.textContent).toContain(`${QUERY} <b>x</b>`);
    expect(dialog()!.textContent).toContain(m.simple_kind_expense());
    expect(dialog()!.querySelector('b')).toBeNull();
    press(dialog()!, m.cloud_send_confirm_proceed());
    await waitFor(() => suggestions().length > 0);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body).contents[0].parts[0].text).toContain(`${QUERY} \\u003cb>`);
    expect(await getSetting('skipSuggestSendConfirm')).toBeUndefined();
  });

  test('取り消せば送らず、付けたチェックは次に残らない', async () => {
    await openAndSearch();
    press(container, m.suggest_button());
    await waitFor(dialog);
    const tick = () => dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    tick().click();
    expect(tick().checked).toBe(true);
    press(dialog()!, m.common_cancel());
    await waitFor(() => dialog() === null);
    await waitFor(() => askButton()?.disabled === false);
    press(container, m.suggest_button());
    await waitFor(dialog);
    expect(tick().checked).toBe(false);
    press(dialog()!, m.cloud_send_confirm_proceed());
    await waitFor(() => suggestions().length > 0);
    expect(sent).toHaveLength(1);
    expect(await getSetting('skipSuggestSendConfirm')).toBeUndefined();
  });

  test('「次回から確認しない」は、この機能の設定だけに入る', async () => {
    await openAndSearch();
    press(container, m.suggest_button());
    await waitFor(dialog);
    dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    press(dialog()!, m.cloud_send_confirm_proceed());
    await waitFor(() => suggestions().length > 0);
    expect(await getSetting('skipSuggestSendConfirm')).toBe(true);
    expect(await getSetting('skipExternalSendConfirm')).toBeUndefined();
    press(container, m.suggest_button());
    await waitFor(() => sent.length === 2);
    expect(dialog()).toBeNull();
  });

  test('確認を開いている間に設定が変わっても、見せた送信先へ送る', async () => {
    await openAndSearch();
    press(container, m.suggest_button());
    await waitFor(dialog);
    await setSetting('aiEngine', 'openai-compatible');
    await setSetting('openaiBaseUrl', 'https://other.example.com/v1');
    await setSetting('openaiClassifyModel', 'm');
    press(dialog()!, m.cloud_send_confirm_proceed());
    await waitFor(() => sent.length > 0);
    expect(new URL(sent[0]!.url).host).toBe(GEMINI);
  });
});

describe('送る内容', () => {
  const NOTE = 'MARKNOTE';
  // 記帳欄のほかの欄と帳簿に印を入れ、どれも外へ出ないことを見る。
  async function fillEverything(): Promise<string[]> {
    await db.vendors.add({ id: 'v', name: 'MARKVENDOR' });
    await db.journalEntries.add({
      id: 'e',
      date: '2026-01-05',
      year: 2026,
      description: 'MARKHISTORY',
      status: 'confirmed',
      source: 'manual',
      createdAt: 1,
      confirmedAt: 1,
    });
    await openAndSearch();
    choose('simplePayment', '1130');
    type('simple-amount', '987654');
    type('simpleDate', '2026-03-29');
    const filled = ['987654', '2026-03-29', 'MARKVENDOR', 'MARKHISTORY', 'KEYMARK', '1130', '1610'];
    const skip = new Set(['simpleSearch', 'simple-amount', 'simpleDate']);
    const fields = container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      '[data-testid="simple-entry-form"] :is(input:not([type="radio"]):not([type="checkbox"]):not([type="file"]), textarea)',
    );
    for (const [index, field] of Array.from(fields).entries()) {
      if (!skip.has(field.name)) {
        const mark = `${NOTE}${index}`;
        field.value = mark;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        filled.push(mark);
      }
    }
    flushSync();
    expect(filled.some((mark) => mark.startsWith(NOTE))).toBe(true);
    return filled;
  }
  function expectOnlyTheQuery(body: string, filled: readonly string[]): void {
    expect(body.split(QUERY)).toHaveLength(2);
    for (const mark of filled) {
      expect(body, mark).not.toContain(mark);
    }
  }

  test.each(['gemini', 'openai-compatible'] as const)(
    '%s：1 回押すと 1 回だけ、入力した内容と候補だけを送る',
    async (engine) => {
      await setSetting('aiEngine', engine);
      await setSetting('openaiBaseUrl', 'https://ai.example.com/v1');
      await setSetting('openaiClassifyModel', 'model-x');
      await setSetting('openaiApiKey', 'KEYMARK');
      const filled = await fillEverything();
      const ask = askButton()!;
      ask.click();
      ask.click();
      flushSync();
      await waitFor(dialog);
      const proceed = button(dialog()!, m.cloud_send_confirm_proceed())!;
      proceed.click();
      proceed.click();
      await waitFor(() => suggestions().length > 0);
      await settle();
      expect(sent).toHaveLength(1);
      expectOnlyTheQuery(sent[0]!.body, filled);
    },
  );

  test('OS 内蔵の AI：確認は出さず、同じ内容だけを 1 回渡す', async () => {
    const appleAiRun = vi.fn(async (_task: number, _data: string) => '{"accounts":["5200"]}');
    Object.assign(window, { __aoikoNative: { appleAiRun, appleAiAvailability: async () => 0 } });
    await setSetting('aiEngine', 'apple-ai');
    const filled = await fillEverything();
    press(container, m.suggest_button());
    await waitFor(() => suggestions().length > 0);
    expect(dialog()).toBeNull();
    expect(sent).toEqual([]);
    expect(appleAiRun).toHaveBeenCalledTimes(1);
    const [task, data] = appleAiRun.mock.calls[0]!;
    expect(task).toBe(3);
    expect(Object.keys(JSON.parse(data) as object).sort()).toEqual([
      'candidates',
      'description',
      'kind',
    ]);
    expectOnlyTheQuery(data, filled);
  });

  test('長すぎる内容は送らずに断る', async () => {
    await openAndSearch(`${QUERY}${'ゞ'.repeat(200)}`);
    press(container, m.suggest_button());
    await settle();
    expect(container.textContent).toContain(m.suggest_too_long({ max: 200 }));
    expect(dialog()).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe('答えの扱い', () => {
  beforeEach(async () => {
    await setSetting('skipSuggestSendConfirm', true);
  });

  test('候補は手元の科目名と説明で出し、選ぶまで何も入らない', async () => {
    reply = () => ({
      status: 200,
      content: { accounts: ['5200', 'モデルの文', '1610', '5170', '5200'], note: 'モデルの文' },
    });
    await openAndSearch();
    press(container, m.suggest_button());
    await waitFor(() => suggestions().length > 0);
    expect(suggestions().map((b) => b.textContent)).toEqual([
      expect.stringContaining('消耗品費'),
      expect.stringContaining('接待交際費'),
    ]);
    expect(container.textContent).not.toContain('モデルの文');
    expect(container.querySelector('[name="simpleSearch"]')).not.toBeNull();
    suggestions()[0]!.click();
    flushSync();
    expect(container.querySelector('[name="simpleSearch"]')).toBeNull();
    expect(container.textContent).toContain(m.simple_account_label({ account: '消耗品費' }));
    expect(container.querySelector<HTMLInputElement>('[name="simpleDescription"]')!.value).toBe(
      QUERY,
    );
  });

  test('収入の候補から売上高を選ぶと、どの取引かを尋ねる', async () => {
    reply = () => ({ status: 200, content: { accounts: ['4110', '5200'] } });
    await open();
    choose('simpleKind', 'income');
    type('simpleSearch', QUERY);
    await waitFor(askButton);
    press(container, m.suggest_button());
    await waitFor(() => suggestions().length > 0);
    expect(suggestions()).toHaveLength(1);
    suggestions()[0]!.click();
    flushSync();
    expect(container.textContent).toContain(m.simple_income_title());
  });

  test('当てはまるものが無い答え', async () => {
    reply = () => ({ status: 200, content: { accounts: ['9999'] } });
    await openAndSearch();
    press(container, m.suggest_button());
    await waitFor(() => container.textContent?.includes(m.suggest_none()));
    expect(suggestions()).toHaveLength(0);
  });

  test.each([
    ['サーバーの障害', { status: 500, content: 'DETAIL' }],
    ['読めない答え', { status: 200, content: 'DETAIL' }],
  ] as [string, Reply][])('%s は決まった短い文で知らせ、相手の文は出さない', async (_n, r) => {
    reply = () => r;
    await openAndSearch();
    press(container, m.suggest_button());
    await waitFor(() => container.textContent?.includes(m.suggest_error()));
    expect(container.textContent).not.toContain('DETAIL');
    expect(sent).toHaveLength(1);
    expect(analysis.busy).toBe(false);
    expect(analysis.notices).toEqual([]);
  });

  test('待っている間に入力が変われば中止し、遅れた答えを出さない', async () => {
    reply = () => 'pending';
    await openAndSearch();
    press(container, m.suggest_button());
    await waitFor(() => sent.length > 0 && analysis.isRunning('suggest'));
    type('simpleSearch', `${QUERY}2`);
    release!({ accounts: ['5200'] });
    await waitFor(() => !analysis.busy);
    await settle();
    expect(suggestions()).toHaveLength(0);
    type('simpleSearch', QUERY);
    await settle();
    expect(suggestions()).toHaveLength(0);
    expect(askButton()?.disabled).toBe(false);
  });

  test('待っている間に記帳欄を閉じれば中止する', async () => {
    reply = () => 'pending';
    await openAndSearch();
    press(container, m.suggest_button());
    await waitFor(() => sent.length > 0 && analysis.isRunning('suggest'));
    const { signal } = analysis.job!.controller;
    await close();
    expect(signal.aborted).toBe(true);
    await waitFor(() => !analysis.busy);
    expect(analysis.unseen).toEqual({});
  });

  test('止められない経路は、終わるまで次を始めさせない', async () => {
    let finish!: (json: string) => void;
    const appleAiRun = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
    Object.assign(window, { __aoikoNative: { appleAiRun, appleAiAvailability: async () => 0 } });
    await setSetting('aiEngine', 'apple-ai');
    await openAndSearch();
    press(container, m.suggest_button());
    await waitFor(() => appleAiRun.mock.calls.length > 0);
    type('simpleSearch', `${QUERY}2`);
    await waitFor(askButton);
    expect(askButton()!.disabled).toBe(true);
    expect(container.textContent).toContain(m.analysis_busy_other());
    expect(analysis.begin('classify')).toBeNull();
    finish('{"accounts":["5200"]}');
    await waitFor(() => !analysis.busy);
    await settle();
    expect(suggestions()).toHaveLength(0);
    expect(askButton()!.disabled).toBe(false);
  });
});

test('確認の送信は、別の解析が動いていれば始めない', async () => {
  await openAndSearch();
  press(container, m.suggest_button());
  await waitFor(dialog);
  const other = analysis.begin('receipt')!;
  press(dialog()!, m.cloud_send_confirm_proceed());
  await waitFor(() => container.querySelector('[role="alert"]'));
  expect(sent).toEqual([]);
  analysis.finish(other, 'cancelled');
});
