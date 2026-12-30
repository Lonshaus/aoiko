import Dexie from 'dexie';
// 保存先が満杯の実機で届いた形と、接続が切れたときの形。Dexie の本物の例外で組み立てる。
export function fullError(): Error {
  return new Dexie.AbortError(new DOMException('full', 'QuotaExceededError'));
}

export function closedError(): Error {
  return new Dexie.DatabaseClosedError(
    new DOMException('The connection was closed.', 'AbortError'),
  );
}
