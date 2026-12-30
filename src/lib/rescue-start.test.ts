import { describe, expect, test } from 'vitest';
import type { SetMarker } from './rescue-marker';
import { countStart, decideStart, type StartAction, type StartFacts } from './rescue-start';

const MARKERS = [
  ['none', false],
  ['set', false],
  ['cleared', false],
  ['cleared', true],
] as const;
const DATABASES = ['missing', 'shell', 'same', 'empty', 'other', 'error'] as const;
const COPIES = ['none', 'unreadable', 'valid'] as const;
const CONTENTS = ['unread', 'good', 'broken', 'unreadable'] as const;

type Row = [name: string, when: { [K in keyof StartFacts]?: StartFacts[K][] }, then: StartAction];

const unlocked = { lock: [false] };
const locked = { lock: [true] };
const uncleared = { marker: ['none', 'set'] as StartFacts['marker'][] };
const valid = { ...locked, ...uncleared, copy: ['valid'] as StartFacts['copy'][] };
const lost = ['missing', 'shell', 'empty'] as StartFacts['database'][];
const replacing = { ...valid, database: ['other'] as StartFacts['database'][], replace: [true] };
const button = (broken: boolean, shown: boolean): StartAction => ({
  do: 'rescue-error',
  broken,
  button: shown,
});
// 計画の表をそのまま書き写したもの。どの組み合わせも、ちょうど 1 行に当てはまる。
const ROWS: Row[] = [
  [
    'ロックあり・削除済みの印・前に目印があり、データベースが残っている',
    {
      ...locked,
      marker: ['cleared'],
      marked: [true],
      database: ['shell', 'same', 'empty', 'other', 'error'],
    },
    { do: 'finish-clear', marker: 'new' },
  ],
  [
    'ロックあり・削除済みの印・前に目印があり、データベースが無い',
    { ...locked, marker: ['cleared'], marked: [true], database: ['missing'] },
    { do: 'finish-clear', marker: 'remove' },
  ],
  [
    'ロックあり・削除済みの印・前に目印が無い',
    { ...locked, marker: ['cleared'], marked: [false] },
    { do: 'finish-clear', marker: 'remove' },
  ],
  [
    'ロックあり・目印なし・写しなし',
    { ...locked, marker: ['none'], copy: ['none'] },
    { do: 'delete-folder' },
  ],
  [
    'ロックあり・目印あり・写しなし',
    { ...locked, marker: ['set'], copy: ['none'] },
    { do: 'start' },
  ],
  [
    'ロックあり・写しを読めない',
    { ...locked, ...uncleared, copy: ['unreadable'] },
    { do: 'start' },
  ],
  [
    'ロックあり・目印なし・同じ帳簿の写し',
    { ...valid, marker: ['none'], database: ['same'] },
    { do: 'new-marker' },
  ],
  [
    'ロックあり・目印あり・同じ帳簿の写し',
    { ...valid, marker: ['set'], database: ['same'] },
    { do: 'count' },
  ],
  ['ロックあり・データベースがエラー', { ...valid, database: ['error'] }, { do: 'database-error' }],
  [
    'ロックあり・帳簿が無いか空・中身は未確認',
    { ...valid, database: lost, contents: ['unread'] },
    { do: 'read-contents' },
  ],
  [
    'ロックあり・帳簿が無いか空・中身は良い',
    { ...valid, database: lost, contents: ['good'] },
    { do: 'put-back' },
  ],
  [
    'ロックあり・帳簿が無いか空・中身が壊れている',
    { ...valid, database: lost, contents: ['broken'] },
    button(true, true),
  ],
  [
    'ロックあり・帳簿が無いか空・中身を読めない',
    { ...valid, database: lost, contents: ['unreadable'] },
    button(false, false),
  ],
  [
    'ロックあり・別の帳簿・入れ替えの印なし',
    { ...valid, database: ['other'], replace: [false] },
    { do: 'start-other', reason: null },
  ],
  [
    'ロックあり・別の帳簿・入れ替えの印あり・中身は未確認',
    { ...replacing, contents: ['unread'] },
    { do: 'read-contents' },
  ],
  [
    'ロックあり・別の帳簿・入れ替えの印あり・中身は良い',
    { ...replacing, contents: ['good'] },
    { do: 'put-back' },
  ],
  [
    'ロックあり・別の帳簿・入れ替えの印あり・中身が壊れている',
    { ...replacing, contents: ['broken'] },
    { do: 'start-other', reason: 'broken' },
  ],
  [
    'ロックあり・別の帳簿・入れ替えの印あり・中身を読めない',
    { ...replacing, contents: ['unreadable'] },
    { do: 'start-other', reason: 'unreadable' },
  ],
  ['ロックなし・削除済みの印', { ...unlocked, marker: ['cleared'] }, { do: 'start' }],
  [
    'ロックなし・有効な写しが無い',
    { ...unlocked, ...uncleared, copy: ['none', 'unreadable'] },
    { do: 'start' },
  ],
  [
    'ロックなし・有効な写しがあり、帳簿が無いか空かエラー',
    {
      ...unlocked,
      ...uncleared,
      copy: ['valid'],
      database: ['missing', 'shell', 'empty', 'error'],
    },
    button(false, false),
  ],
  [
    'ロックなし・同じ帳簿の写し',
    { ...unlocked, ...uncleared, copy: ['valid'], database: ['same'] },
    { do: 'start' },
  ],
  [
    'ロックなし・別の帳簿・入れ替えの印なし',
    { ...unlocked, ...uncleared, copy: ['valid'], database: ['other'], replace: [false] },
    { do: 'start' },
  ],
  [
    'ロックなし・別の帳簿・入れ替えの印あり',
    { ...unlocked, ...uncleared, copy: ['valid'], database: ['other'], replace: [true] },
    { do: 'start-other', reason: 'unreadable' },
  ],
];

const ALL: StartFacts[] = MARKERS.flatMap(([marker, marked]) =>
  [true, false].flatMap((lock) =>
    DATABASES.flatMap((database) =>
      COPIES.flatMap((copy) =>
        CONTENTS.flatMap((contents) =>
          [true, false].map((replace) => ({
            marker,
            marked,
            lock,
            database,
            copy,
            contents,
            replace,
          })),
        ),
      ),
    ),
  ),
);

function matches(facts: StartFacts, when: Row[1]): boolean {
  return Object.entries(when).every(([key, values]) =>
    (values as unknown[]).includes(facts[key as keyof StartFacts]),
  );
}

describe('起動のときの判断', () => {
  test.each(ROWS)('%s', (_name, when, then) => {
    const cases = ALL.filter((facts) => matches(facts, when));
    expect(cases.length).toBeGreaterThan(0);
    for (const facts of cases) {
      expect(decideStart(facts), JSON.stringify(facts)).toEqual(then);
    }
  });

  test('すべての組み合わせが、ちょうど 1 行に当てはまる', () => {
    expect(ALL).toHaveLength(4 * 2 * 6 * 3 * 4 * 2);
    for (const facts of ALL) {
      const rows = ROWS.filter(([, when]) => matches(facts, when)).map(([name]) => name);
      expect(rows, JSON.stringify(facts)).toHaveLength(1);
    }
  });
});

describe('起動の数え方', () => {
  const NOW = 100 * 24 * 60 * 60 * 1000;
  const DAY = 24 * 60 * 60 * 1000;
  const base = { now: NOW, closedAt: NOW - 60_000, anotherPage: false, dataHash: 'new' };
  const old: SetMarker = { id: 'm', since: NOW - 7 * DAY, starts: 2, seen: 'old' };

  test('初めて数えるときは、いまの写しを覚えるだけ', () => {
    const { marker, end } = countStart({ id: 'm', since: 1, starts: 0 }, base);
    expect(marker).toEqual({ id: 'm', since: 1, starts: 0, seen: 'new' });
    expect(end).toBe(false);
  });

  test('前に数えたときから変わっていれば 1 つ増える', () => {
    expect(countStart({ ...old, starts: 0 }, base).marker).toMatchObject({
      seen: 'new',
      starts: 1,
    });
  });

  test('変わっていなければ増えない', () => {
    expect(countStart({ ...old, seen: 'new' }, base).marker.starts).toBe(2);
  });

  test('3 回に達し、7 日たっていれば終わる', () => {
    expect(countStart(old, base)).toMatchObject({ marker: { starts: 3 }, end: true });
  });

  test('3 回に達していても、7 日たつまでは終わらない', () => {
    expect(countStart({ ...old, since: old.since + 1 }, base).end).toBe(false);
  });

  test('3 回に満たなければ、7 日たっても終わらない', () => {
    expect(countStart({ ...old, starts: 1 }, base).end).toBe(false);
  });

  test.each([
    ['閉じてから 60 秒たっていない', { closedAt: NOW - 59_999 }],
    ['閉じた時刻が無い', { closedAt: null }],
    ['閉じた時刻が未来', { closedAt: NOW + 1 }],
    ['ほかのページが開いている', { anotherPage: true }],
  ])('%sなら数えず、終わりもしない', (_name, change) => {
    const marker = { ...old, starts: 3 };
    expect(countStart(marker, { ...base, ...change })).toEqual({ marker, end: false });
  });
});
