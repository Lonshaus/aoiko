import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { fileURLToPath, URL } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPlatform, PLATFORMS, stripBuildOnly, type Platform } from './src/lib/build-only.ts';
import { execSync } from 'node:child_process';
import {
  tesseractCacheHash,
  tesseractCacheName,
  tesseractRuntimeCaching,
} from './scripts/tesseract-cache.ts';
import { preloadDynamicMain } from './scripts/preload-dynamic-main.ts';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as {
  version: string;
};
// scripts/copy-tesseract-assets.js が public/tesseract/ へ複製する元と同じ4ファイル。
// キャッシュ名はこれらのバイト列から導くため、複製結果（public/ 側）には依存しない
// （npm ci 直後、prebuild が走る前でもキャッシュ名は決まる）。
function tesseractCacheAssets(): Uint8Array[] {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const wasmDir = join(root, 'node_modules', 'tesseract-wasm', 'dist');
  const paths = [
    join(wasmDir, 'tesseract-worker.js'),
    join(wasmDir, 'tesseract-core.wasm'),
    join(wasmDir, 'tesseract-core-fallback.wasm'),
    join(root, 'node_modules', '@tesseract.js-data', 'jpn', '4.0.0_best_int', 'jpn.traineddata.gz'),
  ];
  return paths.map((path) => {
    if (!existsSync(path)) {
      throw new Error(`Tesseract のキャッシュ名を計算できない：ソースファイルが無い（${path}）`);
    }
    return readFileSync(path);
  });
}
const TESSERACT_CACHE_NAME = tesseractCacheName(tesseractCacheHash(tesseractCacheAssets()));
// 言語の決め方。paraglide の生成物はこの並びで中身が変わる。
const LOCALE_STRATEGY: NonNullable<Parameters<typeof paraglideVitePlugin>[0]['strategy']> = [
  'localStorage',
  'preferredLanguage',
  'baseLocale',
];
// 出し分けの唯一の入口。未設定は web の build。不正な値は黙って browser に落とさない
// （落とすとネイティブ版のビルド成果物に web 向けの文章が入る）。
function buildPlatform(): Platform {
  const value = process.env.AOIKO_PLATFORM ?? 'browser';
  if (!isPlatform(value)) {
    throw new Error(`AOIKO_PLATFORM が不正です：${value}（${PLATFORMS.join(' / ')} のみ）`);
  }
  return value;
}
// PWA キャッシュのバージョンの識別用。git の無いビルド環境（tarball 展開等）でも落ちないようフォールバック
function gitCommitShort(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
  } catch {
    return 'unknown';
  }
}
// tesseract-wasm の lib.js は worker とコアの既定位置を `new URL(..., import.meta.url)`
// で書いており、vite はこれを静的に見つけて assets/ へ複製する。aoiko は OCRClient に
// workerURL を明示で渡し、worker は自分の隣（/tesseract/）からコアを取るため、複製された
// ほうは実行時に一度も使われない。しかも vite が書き出した worker の中では
// tesseract-core-fallback.wasm の参照がハッシュ名へ書き換わっておらず、そもそも
// 使えば壊れる。放置すると配布物に約 1.9MB の不要なファイルが乗り、worker は .js なので
// precache にまで入る（OCR を使わない利用者まで取得してしまう）。
// 参照そのものは engine chunk の到達不能な分岐に残るが、実行されない。
function dropUnusedTesseractAssets() {
  const PATTERN = /^assets\/tesseract-(core|worker)-[^/]+\.(wasm|js)$/;
  return {
    name: 'aoiko-drop-unused-tesseract-assets',
    generateBundle(_options: unknown, bundle: Record<string, unknown>) {
      const hit = Object.keys(bundle).filter((f) => PATTERN.test(f));
      // 上流の作りが変わって複製が出なくなったら、この plugin は役目を終えている。
      // 黙って何もしないと消したつもりのものが残り続けるので気付けるようにする。
      if (hit.length === 0) {
        throw new Error(
          'tesseract-wasm の複製アセットが見つからない。上流の変更でこの plugin が不要になった可能性がある。',
        );
      }
      for (const file of hit) {
        delete bundle[file];
      }
    },
  };
}
// https://vite.dev/config/
export default defineConfig(({ command }) => {
  // 手引きは 1 つの markdown を両方の配布形態で読む。片方にしか当てはまらない節は
  // `<!-- only:… -->` で囲み、ビルド時にここで取り除く。表示時に隠すのではビルド成果物に文章が残り、
  // console から呼び出せてしまう（購入画面を __NATIVE__ で畳んでいるのと同じ理由）。
  // dev server では印の検査だけ行い、原文のまま返す（開発用プレビューが実行時に畳む）。
  function stripDocsForBuild(platform: Platform) {
    const MANUAL = /\/(docs\/manual\/[^/]+|DISCLAIMER|PRIVACY|SECURITY)(_[\w-]+)?\.md$/;
    return {
      name: 'aoiko-strip-docs-for-build',
      enforce: 'pre' as const,
      load(id: string) {
        const [file, query] = id.split('?');
        if (query !== 'raw' || file === undefined || !MANUAL.test(file)) {
          return null;
        }
        const name = file.slice(file.lastIndexOf('/') + 1);
        if (command === 'build') {
          return `export default ${JSON.stringify(stripBuildOnly(readFileSync(file, 'utf-8'), platform, name))}`;
        }
        const raw = readFileSync(file, 'utf-8');
        stripBuildOnly(raw, platform, name);
        return `export default ${JSON.stringify(raw)}`;
      },
    };
  }

  // バンドルしない dev server はメッセージ 1 件ごとの読み込みが遅いため、言語ごとにまとめる。
  // 出力先を分けるのは、動作中の dev server が読むファイルを build やテストに置き換えさせないため。
  const serve = command === 'serve';
  const paraglideDevDir = fileURLToPath(new URL('./src/paraglide-dev', import.meta.url));

  return {
    define: {
      // 同じソースから作る別の配布形態は独立したバージョン体系を持つため、環境変数で
      // 上書きできるようにする。未設定なら package.json の値。
      __APP_VERSION__: JSON.stringify(process.env.AOIKO_VERSION ?? pkg.version),
      __APP_COMMIT__: JSON.stringify(gitCommitShort()),
      // ネイティブ版のビルドでだけ true。ストアを持たない web に購入画面を含めないため、
      // 実行時の判定ではなくここで畳む。false になった側は import ごと落ちる。
      __NATIVE__: JSON.stringify(buildPlatform() !== 'browser'),
      // dev server だけ true。文書プレビュー用の選択肢とその文字列をビルド成果物に含めない。
      __DOC_PREVIEW__: JSON.stringify(command === 'serve'),
      __DOC_PLATFORM__: JSON.stringify(buildPlatform()),
      // 旧キャッシュの掃除で比較に使う。runtimeCaching が書き込む名前と揃える。
      __TESSERACT_CACHE_NAME__: JSON.stringify(TESSERACT_CACHE_NAME),
    },
    plugins: [
      stripDocsForBuild(buildPlatform()),
      dropUnusedTesseractAssets(),
      preloadDynamicMain(),
      tailwindcss(),
      paraglideVitePlugin({
        project: './project.inlang',
        outdir: serve ? './src/paraglide-dev' : './src/paraglide',
        // package.json の paraglide:compile と同じ並びにする。strategy は
        // project.inlang/settings.json に書けず、CLI と plugin がそれぞれ受け取る。
        // 食い違うと同じ src/paraglide/ を違う意味で上書きし合う（runtime.js の
        // TREE_SHAKE_*_STRATEGY_USED が変わる）。ずれは locale-strategy.test.ts が止める。
        strategy: LOCALE_STRATEGY,
        // 生成物は実際のファイルとして出す。e2e は Node から src/paraglide/messages を読み込むが、
        // 仮想モジュールは Node では読めない。build の出力方式は paraglide:compile（CLI）とそろう。
        outputStructure: serve ? 'locale-modules' : 'message-modules',
      }),
      svelte(),
      VitePWA({
        registerType: 'prompt',
        includeAssets: [
          'icons/icon-192.png',
          'icons/icon-512.png',
          'icons/maskable-192.png',
          'icons/maskable-512.png',
        ],
        manifest: {
          name: 'aoiko - 青色申告ツール',
          short_name: 'aoiko',
          description:
            '個人事業主向けの青色申告 75 万円控除（令和 9 年分以降、要 e-Tax + 優良な電子帳簿）対応の記帳ツール',
          lang: 'ja',
          theme_color: '#15374a',
          background_color: '#15374a',
          display: 'standalone',
          orientation: 'any',
          scope: '/',
          start_url: '/',
          icons: [
            {
              src: 'icons/icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'icons/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'icons/maskable-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'maskable',
            },
            {
              src: 'icons/maskable-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          // SPA の history routing と相性のよい navigateFallback
          navigateFallback: '/index.html',
          // 免責同意画面と設定画面から開く著作権表示は、SPA のルートではなく実ファイル。
          // 除外しないと navigation として index.html が返り、router が知らない経路として
          // 404 画面になる（SW 導入後のみ起きるため、開発中は気付けない）。
          navigateFallbackDenylist: [/^\/api\//, /^\/THIRD_PARTY_LICENSES\.txt$/],
          // .html / .css / .js / 画像 / フォントを precache
          globPatterns: ['**/*.{html,css,js,svg,png,ico,webmanifest,woff,woff2}'],
          // tesseract-wasm の worker・コア・日本語モデルは合計 6MB 超。OCR エンジンに
          // Tesseract を選んだ利用者だけが必要とするため precache から除外する
          // （選んだ時点で通常のリクエストとして取得され、下の runtimeCaching が保持する）。
          globIgnores: ['tesseract/**'],
          runtimeCaching: [tesseractRuntimeCaching(TESSERACT_CACHE_NAME)],
          // 解析完了の通知をクリックしたときの処理（public/analysis-notify-sw.js）。
          importScripts: ['analysis-notify-sw.js'],
          // 初回訪問でも SW が今のページを即座に制御する。既存の SW が居る更新時は
          // waiting のまま変わらず、UpdatePrompt の「更新する」操作を経る（SW の仕様）。
          clientsClaim: true,
        },
        devOptions: {
          // 開発時もサービスワーカーを動かして挙動確認できる（任意）
          enabled: false,
        },
      }),
    ],
    resolve: {
      alias: [
        { find: '$lib', replacement: fileURLToPath(new URL('./src/lib', import.meta.url)) },
        ...(serve
          ? [
              {
                find: /^(?:\.{1,2}\/)+(?:.*\/)?paraglide\/(messages|runtime)(?:\.js)?$/,
                replacement: `${paraglideDevDir}/$1.js`,
              },
            ]
          : []),
      ],
    },
    // Vite の既定値 5173 は他の Vite プロジェクトと衝突しやすいため、動的/private port 帯に変更。
    server: {
      port: 10708,
    },
    preview: {
      port: 31527,
    },
  };
});
