import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findProblems, PRIVATE_NAMES } from './check-native-binary.mjs';

const lockfile = '[[package]]\nname = "wry"\nversion = "0.58.2"\n';
const binaryWith = (text: string, magic = 'cffaedfe') =>
  Buffer.concat([Buffer.from(magic, 'hex'), Buffer.from(`\0\x01${text}\x02\0`)]);

describe('findProblems', () => {
  it('バイナリに名前も未使用の patch も無ければ問題なし', () => {
    expect(findProblems({ binary: binaryWith('allowsInlineMediaPlayback'), lockfile })).toEqual([]);
  });

  it.each(['drawsBackground', 'fullScreenEnabled'])(
    '「%s」がバイナリにあれば問題として返す',
    (name) => {
      const problems = findProblems({ binary: binaryWith(name), lockfile });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(name);
    },
  );

  it('Cargo.lock の未使用 patch を問題として返す', () => {
    const unused = `${lockfile}\n[[patch.unused]]\nname = "wry"\nversion = "0.58.2"\n`;
    const problems = findProblems({ binary: binaryWith(''), lockfile: unused });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('[[patch.unused]]');
  });

  it('2 つのアーキテクチャをまとめたバイナリも確かめる', () => {
    expect(findProblems({ binary: binaryWith('', 'cafebabe'), lockfile })).toEqual([]);
    expect(
      findProblems({ binary: binaryWith('drawsBackground', 'cafebabe'), lockfile }),
    ).toHaveLength(1);
  });

  it.each([
    ['空のファイル', Buffer.alloc(0)],
    ['テキスト', Buffer.from('#!/bin/sh\n')],
  ])('バイナリではない%sを問題として返す', (_, binary) => {
    expect(findProblems({ binary, lockfile })).toHaveLength(1);
  });

  it('バイナリが無ければ問題として返す', () => {
    expect(findProblems({ binary: null, lockfile })).toHaveLength(1);
  });
});

describe('コマンドとして実行', () => {
  const script = fileURLToPath(new URL('./check-native-binary.mjs', import.meta.url));
  let dir = '';

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'aoiko-check-native-binary-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (entry: string, ...args: string[]) =>
    spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8' });
  const file = (name: string, content: Buffer) => {
    const path = join(dir, name);
    writeFileSync(path, content);
    return path;
  };

  it('名前が無いバイナリは終了コード 0', () => {
    expect(run(script, file('clean', binaryWith(''))).status).toBe(0);
  });

  it('名前があるバイナリは終了コード 1', () => {
    expect(run(script, file('dirty', binaryWith(PRIVATE_NAMES.join(' ')))).status).toBe(1);
  });

  it('無いファイル、パスの指定漏れ、余分な引数は終了コード 1', () => {
    expect(run(script, join(dir, 'missing')).status).toBe(1);
    expect(run(script).status).toBe(1);
    expect(run(script, file('clean-extra', binaryWith('')), 'extra').status).toBe(1);
  });

  it.skipIf(process.platform === 'win32')('symlink 経由で呼んでも確認する', () => {
    const link = join(dir, 'link.mjs');
    symlinkSync(script, link);
    expect(run(link, join(dir, 'missing')).status).toBe(1);
  });
});
