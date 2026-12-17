import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { buildPayload, type BackupPayload } from '../backup';
import { db } from '../db/db';
import { restoreFromJson } from '../domain/restore';
import { evaluateRegexRule } from '../domain/rule-regex-match';
import {
  createRegexRunner,
  type RegexWorkerLike,
  type RegexWorkerMessage,
  type RegexWorkerRequest,
} from '../domain/rule-regex-runner';
import { DISPLAY_UNSAFE_CHARS } from '../lib/unsafe-chars';
import type { CsvParser } from '../parsers/types';
import { m } from '../paraglide/messages';
// バックアップから戻した、向きの記号を含む正しくない正規表現のルールを、取込画面の知らせでは置き換えて出す。
const { parserA } = vi.hoisted(() => {
  const parserA: CsvParser = {
    name: 'parser-a',
    displayName: 'パーサーA',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: (text: string) =>
      text.split('\n').map((line, i) => ({
        date: `2026-01-${String(i + 1).padStart(2, '0')}`,
        description: line,
        amount: '1000',
        side: 'credit' as const,
        rawRow: {},
      })),
  };
  return { parserA };
});

vi.mock('../stores/csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('../stores/csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parserA]) };
});
vi.mock('../db/year-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/year-accounts')>()),
  findYearsMissingAccount: async () => [],
}));

const { default: Import } = await import('./Import.svelte');
const { importDraft } = await import('../stores/import-draft.svelte');
const DEFAULT_FACTORY = importDraft.regexRunnerFactory;
// 本物の照合を同じスレッドで動かす worker の代わり。
function inThreadWorker(): RegexWorkerLike {
  const worker: RegexWorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    terminate: () => {},
    postMessage: (request: RegexWorkerRequest) => {
      void Promise.resolve().then(() => {
        const send = (message: RegexWorkerMessage) =>
          worker.onmessage?.({ data: message } as MessageEvent<RegexWorkerMessage>);
        const { ruleIndex } = request;
        const result = evaluateRegexRule(
          request.pattern,
          request.descriptions,
          request.startIndex,
          request.mode,
          (lastCompletedIndex, matched) =>
            send({ type: 'progress', ruleIndex, lastCompletedIndex, matched }),
          () => 0,
        );
        if (result.kind === 'invalid') {
          send({ type: 'invalid', ruleIndex });
        } else if (result.kind === 'done') {
          send({ type: 'done', ruleIndex, matched: result.matched });
        }
      });
    },
  };
  void Promise.resolve().then(() =>
    worker.onmessage?.({ data: { type: 'ready' } } as MessageEvent<RegexWorkerMessage>),
  );
  return worker;
}

let container: HTMLElement;
let instance: Record<string, unknown> | undefined;

beforeEach(async () => {
  await db.delete();
  await db.open();
  importDraft.selectedParserName = 'parser-a';
  importDraft.regexRunnerFactory = async (signal) =>
    createRegexRunner({ createWorker: inThreadWorker, signal });
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  importDraft.reset();
  importDraft.regexRunnerFactory = DEFAULT_FACTORY;
  await db.delete();
});

test('復元したルールのパターンは、向きの記号を U+FFFD にして知らせる', async () => {
  const pattern = `${String.fromCharCode(0x202e)}(abc`;
  await db.parserRules.add({
    id: 'rlo',
    matchType: 'regex',
    pattern,
    accountCode: '5150',
    priority: 10,
    hitCount: 0,
  });
  const payload = JSON.parse(JSON.stringify(await buildPayload())) as BackupPayload;
  await db.delete();
  await db.open();
  await restoreFromJson(payload);
  expect((await db.parserRules.toArray()).map((r) => r.pattern)).toEqual([pattern]);

  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Import, { target: container, props: {} });
  flushSync();
  const file = new File(['row 1\nrow 2'], 'a.csv', { type: 'text/csv' });
  expect(await importDraft.loadFile(file)).toBe('clear-input');
  expect(importDraft.invalidRegexPatterns).toEqual([pattern]);
  flushSync();
  const text = container.textContent ?? '';
  expect(text).toContain(m.import_regex_invalid_note({ patterns: '\ufffd(abc' }));
  expect(new RegExp(DISPLAY_UNSAFE_CHARS.source, 'u').test(text)).toBe(false);
});
