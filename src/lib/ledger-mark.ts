// 仕訳のある帳簿がこのブラウザにあったことの印。帳簿ごと消えた場合に知らせるため、IndexedDB の外に置く。
const KEY = 'aoiko:ledger-exists';

export function hasLedgerMark(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setLedgerMark(): void {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    // 保存できなければ、知らせないだけでよい。
  }
}

export function removeLedgerMark(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // 保存できなければ印も無い。
  }
}
