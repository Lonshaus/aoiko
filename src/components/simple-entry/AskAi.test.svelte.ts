import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../../db/db';
import { LlmTimeoutError } from '../../domain/llm';
import type { LlmConfig } from '../../lib/llm-adapter';
import { m } from '../../paraglide/messages';
import { ACCOUNTS_2026 } from '../../tax-schema/2026/accounts';

const { state } = vi.hoisted(() => ({
  state: { engine: 'gemini' as LlmConfig['engine'], sent: [] as string[] },
}));

vi.mock('../../lib/llm-adapter', () => ({
  createLlmAdapterWithConfig: async () => ({
    // localhost 宛と同じく external は false。区別はエンジンで付く。
    adapter: {
      external: false,
      destinationHost: '',
      generateJson: async (...args: unknown[]) => {
        state.sent.push(JSON.stringify(args));
        throw new LlmTimeoutError(30_000);
      },
    },
    config: { engine: state.engine },
  }),
}));

const { default: AskAi } = await import('./AskAi.svelte');
const { ledger } = await import('../../stores/ledger.svelte');

let container: HTMLElement;
let instance: Record<string, unknown>;

beforeEach(async () => {
  await db.delete();
  await db.open();
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(async () => {
  unmount(instance);
  container.remove();
  await db.delete();
});

describe('時間切れの文言', () => {
  test.each([
    ['apple-ai', m.suggest_timeout_on_device],
    ['chrome-ai', m.suggest_timeout_on_device],
    ['gemini', m.suggest_timeout],
    ['openai-compatible', m.suggest_timeout],
  ] as const)('%s', async (engine, message) => {
    state.engine = engine;
    instance = mount(AskAi, {
      target: container,
      props: { query: '文房具', kind: 'expense', onpick: () => {} },
    });
    flushSync();
    container.querySelector('button')!.click();
    const alert = await vi.waitFor(() => {
      const found = container.querySelector('[role="alert"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(alert.textContent).toBe(message());
  });
});

test('科目が届く前に押しても、届いた一覧を候補にして送る', async () => {
  let arrive = () => {};
  vi.spyOn(ledger, 'whenAccountsReady').mockReturnValue(
    new Promise<void>((resolve) => (arrive = resolve)),
  );
  ledger.selectableAccounts = [];
  state.sent = [];
  instance = mount(AskAi, {
    target: container,
    props: { query: '文房具', kind: 'expense', onpick: () => {} },
  });
  flushSync();
  container.querySelector('button')!.click();
  await new Promise((r) => setTimeout(r, 30));
  expect(state.sent).toEqual([]);

  ledger.selectableAccounts = ACCOUNTS_2026.map((a) => ({ ...a }));
  arrive();

  await vi.waitFor(() => expect(state.sent).toHaveLength(1));
  expect(state.sent[0]).toContain('消耗品費');
  vi.restoreAllMocks();
});
