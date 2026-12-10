// Unicode の confusables.txt（UTS #39）から、CSV 形式の表示名の見分けにくさを比べる対応表を作る。
// 元のファイルは大きいので repo には入れず、生成した src/lib/confusables-data.ts だけを置く。
// バージョンとハッシュを固定し、取り込んだファイルがその内容でなければ書き出さない。
//
//   node scripts/gen-confusables.js                 unicode.org から取得して生成
//   node scripts/gen-confusables.js <path>          手元の confusables.txt から生成
//   node scripts/gen-confusables.js --check [path]  生成結果が今のファイルと同じかだけ確かめる
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const UNICODE_VERSION = '18.0.0';
// 17.0.0 以降、セキュリティのデータは /Public/security/ ではなく各バージョンの下に置かれる。
export const SOURCE_URL = `https://www.unicode.org/Public/${UNICODE_VERSION}/security/confusables.txt`;
export const SOURCE_SHA256 = '6ed3ee967c9dfdf6677d563c9985182fbc50a2efb7d6059cd57b2e2ce18f5b92';
export const OUTPUT_FILE = 'src/lib/confusables-data.ts';

const MAX_CODE_POINT = 0x10ffff;
const HEX = /^[0-9A-F]{4,6}$/;

function codePoint(hex, line) {
  const value = HEX.test(hex) ? Number.parseInt(hex, 16) : Number.NaN;
  if (!(value <= MAX_CODE_POINT) || (value >= 0xd800 && value <= 0xdfff)) {
    throw new Error(`confusables.txt ${line} 行目：コードポイントが不正（${hex}）`);
  }
  return value;
}
// 先頭のコメント（著作権表示・バージョン）と、元の文字 → 見本の文字列の対応を読む。
export function parseConfusables(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const header = [];
  let inHeader = true;
  const entries = new Map();
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (line.startsWith('#')) {
      if (inHeader) {
        header.push(line.replace(/^#\s?/, ''));
      }
      continue;
    }
    if (line === '') {
      continue;
    }
    inHeader = false;
    const fields = line
      .split('#', 1)[0]
      .split(';')
      .map((f) => f.trim());
    if (fields.length !== 3 || fields[2] !== 'MA') {
      throw new Error(`confusables.txt ${i + 1} 行目：形が想定と違う`);
    }
    const source = codePoint(fields[0], i + 1);
    const target = fields[1].split(/\s+/).map((hex) => codePoint(hex, i + 1));
    if (entries.has(source)) {
      throw new Error(`confusables.txt ${i + 1} 行目：同じ文字が 2 回出てくる`);
    }
    entries.set(source, target);
  }
  const version = header
    .find((l) => l.startsWith('Version:'))
    ?.slice('Version:'.length)
    .trim();
  if (version === undefined) {
    throw new Error('confusables.txt にバージョンの行が無い');
  }
  if (entries.size === 0) {
    throw new Error('confusables.txt に対応が 1 件も無い');
  }
  return { version, header: header.filter((l) => l !== ''), entries };
}
// 元の文字の昇順に「前の文字との差:見本の各文字」を 36 進で並べる。これを読む処理は src/lib/confusables.ts。
export function encodeEntries(entries) {
  let previous = 0;
  return [...entries.keys()]
    .sort((a, b) => a - b)
    .map((source) => {
      const delta = source - previous;
      previous = source;
      const target = entries.get(source).map((cp) => cp.toString(36));
      return `${delta.toString(36)}:${target.join('.')}`;
    })
    .join(',');
}

export function renderModule({ version, header, data }) {
  if (header.some((l) => l.includes('*/'))) {
    throw new Error('confusables.txt の見出しにコメントを閉じる記号がある');
  }
  const notice = header.map((l) => ` * ${l}`).join('\n');
  return [
    '/*!',
    ` * scripts/gen-confusables.js が ${SOURCE_URL} から生成する。手で編集しない。`,
    ' *',
    notice,
    ' */',
    `export const CONFUSABLES_VERSION = '${version}';`,
    'export const CONFUSABLES_DATA =',
    `  '${data}';`,
    '',
  ].join('\n');
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function generate(bytes) {
  const actual = sha256(bytes);
  if (actual !== SOURCE_SHA256) {
    throw new Error(
      `confusables.txt のハッシュが固定した値と違う（${actual}）。バージョンを上げるときは UNICODE_VERSION と SOURCE_SHA256 を一緒に直す。`,
    );
  }
  const parsed = parseConfusables(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (parsed.version !== UNICODE_VERSION) {
    throw new Error(
      `confusables.txt のバージョンが ${parsed.version}（固定は ${UNICODE_VERSION}）`,
    );
  }
  return renderModule({ ...parsed, data: encodeEntries(parsed.entries) });
}

async function readSource(path) {
  if (path !== undefined) {
    return new Uint8Array(readFileSync(path));
  }
  const res = await fetch(SOURCE_URL);
  if (!res.ok) {
    throw new Error(`${SOURCE_URL} を取得できない（${res.status}）`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const path = args.find((a) => a !== '--check');
  const out = join(dirname(fileURLToPath(import.meta.url)), '..', OUTPUT_FILE);
  const generated = generate(await readSource(path));
  if (check) {
    if (readFileSync(out, 'utf-8') !== generated) {
      console.error(`${OUTPUT_FILE} が生成結果と違います。`);
      process.exit(1);
    }
    console.log(`${OUTPUT_FILE} は生成結果と同じです。`);
    return;
  }
  writeFileSync(out, generated);
  console.log(`${OUTPUT_FILE} を書き出しました（${generated.length} 文字）。`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
