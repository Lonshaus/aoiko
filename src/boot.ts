import { prepareStart, startWithoutCopy } from './lib/rescue-boot';
import { renderRescueError, renderStartupError } from './lib/startup-error';
// アプリ本体のモジュール評価が main.ts 自身の try より前に落ちうる（ストレージ遮断下の Dexie の BroadcastChannel 等）ため、ここで受ける。
try {
  const start = await prepareStart();
  if (start.go) {
    await import('./main');
  } else if (start.failure === 'rescue') {
    renderRescueError(start.broken, start.button ? startWithoutCopy : null);
  } else {
    renderStartupError(start.error);
  }
} catch (e) {
  renderStartupError(e);
}
