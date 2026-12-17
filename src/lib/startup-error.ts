// 起動時の例外を握りつぶして白画面にせず、状況を表示する。
// paraglide（多言語メッセージ）はまだ読み込まれておらず、失敗の理由次第では
// ロケール判定自体が動く保証もないため、この画面だけは日本語・英語・繁体中国語を
// すべて直書きで同時表示する（1 言語を選んで外すという判断ができない場面）。
interface Copy {
  heading: string;
  lead: string;
  items: string[];
}

const STORAGE: Copy[] = [
  {
    heading: 'aoiko を起動できませんでした',
    lead: 'ブラウザのストレージ（IndexedDB）にアクセスできませんでした。次をお試しください：',
    items: [
      'プライベート／シークレットモードを解除して通常ウィンドウで開く',
      'サイトのストレージ許可を確認する（ブラウザ設定）',
      '端末の空き容量を確認する',
    ],
  },
  {
    heading: 'aoiko failed to start',
    lead: 'Could not access browser storage (IndexedDB). Please try:',
    items: [
      'Leaving private/incognito mode and opening a normal window',
      "Checking the site's storage permission in your browser settings",
      "Checking your device's free storage space",
    ],
  },
  {
    heading: 'aoiko 無法啟動',
    lead: '無法存取瀏覽器儲存空間（IndexedDB）。請嘗試：',
    items: [
      '關閉隱私／無痕模式，改用一般視窗開啟',
      '確認瀏覽器設定中此網站的儲存權限',
      '確認裝置的可用儲存空間',
    ],
  },
];

const CHUNK_LOAD: Copy[] = [
  {
    heading: 'aoiko を起動できませんでした',
    lead: 'アプリの一部を読み込めませんでした。次をお試しください：',
    items: [
      'ページを再読み込みする',
      'インターネットへの接続を確認する',
      '直らないときは、ブラウザのキャッシュを消してから開き直す',
    ],
  },
  {
    heading: 'aoiko failed to start',
    lead: 'Could not load part of the app. Please try:',
    items: [
      'Reloading the page',
      'Checking your internet connection',
      'If the problem continues, clearing the browser cache and opening the page again',
    ],
  },
  {
    heading: 'aoiko 無法啟動',
    lead: '無法載入應用程式的一部分。請嘗試：',
    items: ['重新載入頁面', '確認網路連線', '若仍無法解決，請清除瀏覽器快取後重新開啟'],
  },
];
// 動的 import の失敗はエンジンごとに文言が違う（Chromium / Firefox / WebKit の順）。捕まえた場所ではなく例外の形で見分ける。
const CHUNK_LOAD_MESSAGE =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i;

function isChunkLoadError(e: unknown): boolean {
  return e instanceof Error && CHUNK_LOAD_MESSAGE.test(e.message);
}

function section(copy: Copy): string {
  return `
      <section>
        <h1 style="font-size:1.25rem;margin:0 0 1rem">${copy.heading}</h1>
        <p>${copy.lead}</p>
        <ul style="padding-left:1.4rem">
          ${copy.items.map((item) => `<li>${item}</li>`).join('\n          ')}
        </ul>
      </section>`;
}

export function renderStartupError(e: unknown): void {
  const target = document.getElementById('app');
  if (!target) {
    return;
  }
  const detail = (e instanceof Error ? e.message : String(e)).replace(/[<>&]/g, '');
  const divider = '<hr style="margin:1.5rem 0;border:none;border-top:1px solid #cbd5e1" />';
  const sections = (isChunkLoadError(e) ? CHUNK_LOAD : STORAGE)
    .map(section)
    .join(`\n      ${divider}`);
  target.innerHTML = `
    <div style="max-width:36rem;margin:4rem auto;padding:0 1.5rem;font-family:system-ui,sans-serif;line-height:1.8;color:#15374a">${sections}
      <p style="color:#64748b;font-size:0.85rem;margin-top:1.5rem">詳細 / Detail / 詳細：${detail}</p>
    </div>`;
}
