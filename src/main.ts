import './lib/preview-platform-init';
import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import { db, ensureAccountsForYears, seedAndReconcileAccounts } from './db';
import { startupAccountYears } from './db/year-accounts';
import { uniqueIndexKeys } from './db/unique-index-keys';
import { initialProcessingYear } from './lib/initial-processing-year';
import { getSetting, setSetting } from './lib/settings';
import {
  migrateBackupPartsSetting,
  migrateOcrEngineSetting,
  resetInvalidCurrentYear,
} from './lib/settings-migration';
import { applyUiLanguage } from './lib/ui-language';
import { cleanupStaleTesseractCaches } from './lib/ocr/tesseract-cache-cleanup';
import { installAnalysisNotifyListener } from './lib/analysis-notify-listener';
import { renderStartupError } from './lib/startup-error';
import { ledger } from './stores/ledger.svelte';
async function start(): Promise<void> {
  // 初回起動時に勘定科目をシードし、currentYear が未設定なら起動時点の西暦年を入れる。
  // 読めない値は同じ年へ置き換え、ホームでその旨を知らせる。
  // 科目の無い年度（処理年度と仕訳のある年度）には近い年度の科目を複製する。
  await seedAndReconcileAccounts();
  await migrateOcrEngineSetting();
  await migrateBackupPartsSetting();
  await resetInvalidCurrentYear(new Date());
  if ((await getSetting('currentYear')) === undefined) {
    await setSetting('currentYear', initialProcessingYear(new Date()));
  }
  const currentYear = await getSetting('currentYear');
  const entryYears = await uniqueIndexKeys(db.journalEntries.orderBy('year'));
  await ensureAccountsForYears(startupAccountYears(currentYear, entryYears));
  // 購読で値が届くのを待つと、アドレスから直接開いた画面が既定の年を読むことがある。
  if (currentYear !== undefined) {
    ledger.switchYear(currentYear);
  }
  mount(App, {
    target: document.getElementById('app')!,
  });
}
// ハッシュ違いで残った旧い Tesseract アセットのキャッシュを削除する。SW を使うのは web 版だけなので、
// __NATIVE__ で畳んで native 版のビルド成果物には残さない。http（非セキュアコンテキスト）では caches
// 自体が存在しないため、参照前に typeof で確かめる（修飾なしの参照は ReferenceError になる）。
if (!__NATIVE__) {
  void cleanupStaleTesseractCaches(
    typeof caches !== 'undefined' ? caches : undefined,
    __TESSERACT_CACHE_NAME__,
  );
}
// web ではサービスワーカーから、ネイティブ側では OS の通知から、画面を開く合図が届く。
installAnalysisNotifyListener();
// IndexedDB に触らないので、start() が落ちる環境でも先に済ませられる。
applyUiLanguage();
try {
  await start();
} catch (e) {
  renderStartupError(e);
}
