import { db } from '../db/db';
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
  restored = $state<RestoredNotice | null>(null);
  other = $state<OtherNotice | null>(null);

  private writer: RescueWriter | null = null;
  // 画面を表示した後に呼ぶ。目印が無ければ、現れるのを待つだけで何もしない。
  start(): void {
    const notice = takeStartNotice();
    if (notice?.kind === 'restored') {
      this.restored = notice;
    } else if (notice !== null) {
      this.other = notice;
    }
    onMarker(() => this.beginCopies());
    this.beginCopies();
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
