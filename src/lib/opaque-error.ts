// クロスオリジンのスクリプト例外は、ブラウザが内容を伏せて `Script error.` だけを渡す。
// 何が起きたか分からず利用者にできることも無いので、エラーバナーの対象から外す。
// 共有シートを開くだけでこの形の error を投げるブラウザがある（#459）。
export function isOpaqueError(event: Event): boolean {
  if (!(event instanceof ErrorEvent)) {
    return false;
  }
  return !event.filename && (event.message === '' || event.message === 'Script error.');
}
// ResizeObserver の通知が 1 回の描画で終わらないと、ブラウザは例外でなくても window に error を送る。
// 残りの通知は次の描画で届き、利用者にできることも無いので、エラーバナーの対象から外す。
export function isResizeObserverNotice(event: Event): boolean {
  return (
    event instanceof ErrorEvent &&
    (event.error === null || event.error === undefined) &&
    event.message.startsWith('ResizeObserver loop ')
  );
}
