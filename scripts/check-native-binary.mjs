// 配布するネイティブのバイナリに、非公開の WebKit の設定名が入っていないことを確かめる。
// wry の更新で patches/wry が気づかないうちに使われなくなると名前が戻るので、Cargo.lock の未使用 patch も失敗にする。
// CI は iOS のバイナリをリンクしないので、iOS の分は Cargo.lock の確認で補う。
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRIVATE_NAMES = ['drawsBackground', 'fullScreenEnabled'];
const MACH_O_MAGICS = ['cffaedfe', 'cafebabe', 'cafebabf'];

export function findProblems({ binary, lockfile }) {
  const problems = [];
  if (binary === null) {
    problems.push('バイナリがありません。');
  } else if (!MACH_O_MAGICS.includes(binary.subarray(0, 4).toString('hex'))) {
    problems.push('macOS / iOS のバイナリではありません。');
  } else {
    for (const name of PRIVATE_NAMES) {
      if (binary.includes(name)) {
        problems.push(`バイナリに非公開の設定名「${name}」が含まれています。`);
      }
    }
  }
  if (lockfile.includes('[[patch.unused]]')) {
    problems.push('Cargo.lock に使われていない patch があります（[[patch.unused]]）。');
  }
  return problems;
}

function main(args) {
  const [path] = args;
  if (args.length !== 1) {
    console.error('使い方：node scripts/check-native-binary.mjs <バイナリのパス>');
    process.exit(1);
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const problems = findProblems({
    binary: existsSync(path) ? readFileSync(path) : null,
    lockfile: readFileSync(join(root, 'src-tauri', 'Cargo.lock'), 'utf8'),
  });
  if (problems.length > 0) {
    console.error(`ネイティブのバイナリの確認に失敗しました：${path}`);
    for (const problem of problems) {
      console.error(`  ${problem}`);
    }
    process.exit(1);
  }
  console.log(`非公開の設定名も未使用の patch もありません：${path}`);
}
// symlink 経由のパスで呼ばれても、何も確かめずに成功で終わらないように実体で比べる。
if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2));
}
