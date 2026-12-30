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
      '端末の空き容量を増やしてから、ページを再読み込みする',
      'プライベート／シークレットモードを解除して通常ウィンドウで開く',
      'サイトのストレージ許可を確認する（ブラウザ設定）',
      '端末の空き容量を確認する',
    ],
  },
  {
    heading: 'aoiko failed to start',
    lead: 'Could not access browser storage (IndexedDB). Please try:',
    items: [
      'Freeing up space on your device, then reloading the page',
      'Leaving private/incognito mode and opening a normal window',
      "Checking the site's storage permission in your browser settings",
      "Checking your device's free storage space",
    ],
  },
  {
    heading: 'aoiko 無法啟動',
    lead: '無法存取瀏覽器儲存空間（IndexedDB）。請嘗試：',
    items: [
      '騰出裝置的儲存空間後，重新載入頁面',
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

interface RescueCopy {
  heading: string;
  kept: string;
  broken: string;
  button: string;
  confirm: string;
}

const RESCUE: RescueCopy[] = [
  {
    heading: 'aoiko を起動できませんでした',
    kept: '帳簿を写しから戻せませんでした。写しは残っています。端末の空き容量を増やしてから、ページを再読み込みしてください。サイトのデータは消さないでください。',
    broken:
      '帳簿を写しから戻せませんでした。写しが壊れています。バックアップがあれば、写しを使わずに始めてから復元できます。',
    button: '写しを使わずに始める',
    confirm: '写しを削除して始めます。削除した写しは元に戻せません。',
  },
  {
    heading: 'aoiko failed to start',
    kept: "The ledger could not be put back from the copy. The copy is still there. Free up space on your device, then reload the page. Do not clear the site's data.",
    broken:
      'The ledger could not be put back because the copy is damaged. If you have a backup, start without the copy and restore it.',
    button: 'Start without the copy',
    confirm: 'The copy is deleted. It cannot be brought back.',
  },
  {
    heading: 'aoiko 無法啟動',
    kept: '無法用副本放回帳簿，但副本仍保留著。請騰出裝置的儲存空間後，重新載入頁面，並且不要清除網站資料。',
    broken: '副本已損壞，無法放回帳簿。若有備份，可以不使用副本直接開始，再還原備份。',
    button: '不使用副本直接開始',
    confirm: '將刪除副本後開始。刪除的副本無法復原。',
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

const DIVIDER = '<hr style="margin:1.5rem 0;border:none;border-top:1px solid #cbd5e1" />';

function frame(sections: string[], footer: string): string {
  return `
    <div style="max-width:36rem;margin:4rem auto;padding:0 1.5rem;font-family:system-ui,sans-serif;line-height:1.8;color:#15374a">${sections.join(`\n      ${DIVIDER}`)}${footer}
    </div>`;
}

export function renderStartupError(e: unknown): void {
  const target = document.getElementById('app');
  if (!target) {
    return;
  }
  const detail = (e instanceof Error ? e.message : String(e)).replace(/[<>&]/g, '');
  target.innerHTML = frame(
    (isChunkLoadError(e) ? CHUNK_LOAD : STORAGE).map(section),
    `
      <p style="color:#64748b;font-size:0.85rem;margin-top:1.5rem">詳細 / Detail / 詳細：${detail}</p>`,
  );
}
// broken は写しが壊れているとき。start を渡すと、写しを消して始めるボタンを言語ごとに出す。
export function renderRescueError(broken: boolean, start: (() => Promise<void>) | null): void {
  const target = document.getElementById('app');
  if (!target) {
    return;
  }
  const button = (copy: RescueCopy) => `
        <button type="button" style="padding:0.5rem 1rem;border:1px solid #15374a;border-radius:0.375rem;background:#fff;color:inherit;font:inherit;cursor:pointer">${copy.button}</button>`;
  target.innerHTML = frame(
    RESCUE.map(
      (copy) => `
      <section data-startup-error="rescue">
        <h1 style="font-size:1.25rem;margin:0 0 1rem">${copy.heading}</h1>
        <p>${broken ? copy.broken : copy.kept}</p>${start === null ? '' : button(copy)}
      </section>`,
    ),
    '',
  );
  target.querySelectorAll('button').forEach((element, i) => {
    element.addEventListener('click', () => {
      if (start !== null && window.confirm(RESCUE[i]!.confirm)) {
        void start();
      }
    });
  });
}
