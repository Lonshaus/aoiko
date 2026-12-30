import { liveQuery, type Subscription } from 'dexie';
import { db } from '../db/db';
import { hasLedgerMark, removeLedgerMark, setLedgerMark } from '../lib/ledger-mark';
import { takeStartNotice, type StartNotice } from '../lib/rescue-boot';
import type { ClearFailure } from '../lib/rescue-clear';
import type { CopyOutcome } from '../lib/rescue-copy';
import { checksumOf, ledgerIdOf, storeNames } from '../lib/rescue-database';
import { deleteRescueFolder, openRescueFolder, readManifest } from '../lib/rescue-files';
import { tryRescueLock } from '../lib/rescue-lock';
import { isSet, onMarker, readMarker, writeReplaceMark } from '../lib/rescue-marker';
import { RescueWriter } from '../lib/rescue-writer';

const DELETE_WAIT_MS = 30_000;
const REPLACE_WINDOW_MS = 3000;

type RestoredNotice = Extract<StartNotice, { kind: 'restored' }>;
type OtherNotice = Extract<StartNotice, { kind: 'other' }>;

class RescueStore {
  copying = $state<'none' | 'active' | 'blocked'>('none');
  activeClosed = $state(false);
  unreadPhotos = $state(0);
  restored = $state<RestoredNotice | null>(null);
  other = $state<OtherNotice | null>(null);
  lost = $state(false);

  private writer: RescueWriter | null = null;
  private ledgerWatch: Subscription | null = null;
  // 画面を表示した後に呼ぶ。目印が無ければ、写しは取らずに現れるのを待つ。
  start(): void {
    const notice = takeStartNotice();
    if (notice?.kind === 'restored') {
      this.restored = notice;
      // 戻したことを知らせれば足りる。戻した帳簿に仕訳があれば、また付く。
      removeLedgerMark();
    } else if (notice !== null) {
      this.other = notice;
    }
    onMarker(() => this.beginCopies());
    this.beginCopies();
    this.watchLedger();
  }

  closeLost(): void {
    this.lost = false;
    removeLedgerMark();
    this.watchLedger();
  }
  // 消えたかどうかは最初の件数だけで決める。後から 0 件になるのは、利用者の操作による。
  private watchLedger(): void {
    this.ledgerWatch?.unsubscribe();
    let first = true;
    const watch = liveQuery(() => db.journalEntries.count()).subscribe({
      next: (count) => {
        if (count > 0) {
          if (!hasLedgerMark()) {
            setLedgerMark();
          }
          watch.unsubscribe();
        } else if (first && hasLedgerMark() && this.other === null) {
          this.lost = true;
        }
        first = false;
      },
      error: () => watch.unsubscribe(),
    });
    this.ledgerWatch = watch;
  }

  beginCopies(): void {
    const marker = readMarker();
    if (!isSet(marker)) {
      return;
    }
    if (this.writer !== null && [null, marker.id].includes(this.writer.markerId)) {
      return;
    }
    this.replaceWriter(false);
  }
  // 全データ削除が途中で失敗した後に、同じページで写しを取り直す。
  clearFailed({ marked, copyDeleted, opened }: ClearFailure): void {
    if (copyDeleted) {
      this.other = null;
    }
    if (!marked) {
      return;
    }
    if (!opened) {
      this.copying = 'blocked';
    }
    this.replaceWriter(!opened);
  }

  private replaceWriter(reopen: boolean): void {
    this.writer?.stop();
    this.writer = new RescueWriter((outcome) => this.show(outcome), reopen);
    this.writer.start();
  }

  private show(outcome: CopyOutcome): void {
    if (outcome.state === 'other') {
      const { time, counts } = outcome.manifest;
      const reason = this.other?.time === time ? this.other.reason : null;
      this.other = { kind: 'other', time, entries: counts.journalEntries ?? 0, reason };
      this.copying = 'none';
      return;
    }
    if (outcome.state === 'blocked') {
      this.copying = 'blocked';
      return;
    }
    this.other = null;
    if (outcome.state === 'copied') {
      if (outcome.unreadPhotos > this.unreadPhotos) {
        this.activeClosed = false;
      }
      this.unreadPhotos = outcome.unreadPhotos;
    }
    this.copying = outcome.state === 'copied' ? 'active' : 'none';
    if (outcome.state === 'stopped') {
      this.writer = null;
    }
  }

  async replaceWithCopy(): Promise<void> {
    await db.open();
    const connection = db.backendDB();
    const checksum = await checksumOf(connection.transaction(storeNames(connection)));
    const mark = () => writeReplaceMark(checksum);
    window.addEventListener('pagehide', mark, { once: true });
    location.reload();
    // 利用者がページに残ると選んだら、この確認は無かったことにする。
    setTimeout(() => window.removeEventListener('pagehide', mark), REPLACE_WINDOW_MS);
  }
  // 消せたときだけ true。
  async deleteOther(): Promise<boolean> {
    const locked = await tryRescueLock(DELETE_WAIT_MS, async () => {
      await db.open();
      const ledger = await ledgerIdOf(db.backendDB());
      const folder = await openRescueFolder();
      const manifest = folder.state === 'found' ? await readManifest(folder.value) : null;
      // 通知を出した後にほかのタブが消し、いまの帳簿の写しを取り始めていることがある。
      if (manifest?.state === 'found' && manifest.value.ledger === ledger) {
        return true;
      }
      return (await deleteRescueFolder()) === 'done';
    });
    if (!locked.had || !locked.value) {
      return false;
    }
    this.other = null;
    if (isSet(readMarker())) {
      this.replaceWriter(false);
    }
    return true;
  }
}

export const rescue = new RescueStore();
