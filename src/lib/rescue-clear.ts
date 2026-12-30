import { db } from '../db/db';
import { removeLedgerMark } from './ledger-mark';
import { deleteRescueFolder } from './rescue-files';
import { tryRescueLock } from './rescue-lock';
import { isCleared, newMarker, readMarker, removeMarker, writeMarker } from './rescue-marker';

const LOCK_WAIT_MS = 30_000;

export interface ClearFailure {
  // 消す前に目印があり、新しい目印で写しを取り直す必要があるか。
  marked: boolean;
  copyDeleted: boolean;
  // 帳簿のデータベースを開いた状態に戻せたか。
  opened: boolean;
}

export interface ClearSteps {
  clearStoredBackups: () => Promise<void>;
  // 途中で失敗し、このページを使い続けられる状態に戻すときに呼ぶ。
  onfailure: (failure: ClearFailure) => void;
}

function markCleared(): boolean {
  const marker = readMarker();
  const marked = isCleared(marker) ? marker.marked : marker !== null;
  if (!writeMarker({ cleared: true, marked })) {
    removeMarker();
  }
  return marked;
}
// 帳簿は残っているので、写しを取っていたならまた取れる状態に戻す。
function restoreMarker(marked: boolean): void {
  if (marked) {
    writeMarker(newMarker());
  } else {
    removeMarker();
  }
}

// 消し終えたら null。失敗したところで止め、残りは消さない。
async function clearInOrder(clearStoredBackups: () => Promise<void>): Promise<ClearFailure | null> {
  removeLedgerMark();
  const failure: ClearFailure = { marked: markCleared(), copyDeleted: false, opened: true };
  try {
    if ((await deleteRescueFolder()) !== 'failed') {
      failure.copyDeleted = true;
      await clearStoredBackups();
      failure.opened = false;
      await db.delete();
      return null;
    }
  } catch {
    // 下で元に戻す。
  }
  if (!failure.opened) {
    // db.delete() は自動で開き直す働きを止めるので、明示して開く。
    failure.opened = await db.open().then(
      () => true,
      () => false,
    );
  }
  restoreMarker(failure.marked);
  return failure;
}
// 消し終えたら、再読み込みでページが消えるまでロックを手放さない。ほかのタブが写しを書き戻せないようにするため。
export function clearAllData({ clearStoredBackups, onfailure }: ClearSteps): Promise<boolean> {
  return new Promise((resolve) => {
    const run = async () => {
      const locked = await tryRescueLock(LOCK_WAIT_MS, async () => {
        const failure = await clearInOrder(clearStoredBackups);
        if (failure !== null) {
          return failure;
        }
        location.reload();
        resolve(true);
        return new Promise<never>(() => {});
      });
      if (locked.had) {
        onfailure(locked.value);
      }
      resolve(false);
    };
    run().catch(() => resolve(false));
  });
}
