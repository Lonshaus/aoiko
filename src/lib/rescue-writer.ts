import Dexie, { RangeSet, rangesOverlap, type IndexableType, type ObservabilitySet } from 'dexie';
import { db } from '../db/db';
import { newCopySession, writeCopy, type CopyOutcome, type CopySession } from './rescue-copy';
import { openExisting } from './rescue-database';
import { hasWebLocks, withRescueLock } from './rescue-lock';
import { isSet, noteDatabaseClosed, readMarker } from './rescue-marker';
// 変更が続いている間は待ち、続き続けても古くなりすぎないうちに写す。
const QUIET_MS = 100;
const LONGEST_WAIT_MS = 5000;
const REOPEN_MS = 5000;
// ブラウザは接続を閉じた直後に保存領域を消すことがあり、その間に触ると次の起動が何秒も止まる。
const AFTER_CLOSE_MS = 2000;

export class RescueWriter {
  private session: CopySession = newCopySession();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private changedAt: number | null = null;
  private running = false;
  private rerun: 'none' | 'later' | 'now' = 'none';
  private stopped = false;
  private connection: IDBDatabase | null = null;

  // reopen はデータベースを開き直せなかったページで使い、開けるまで試し続ける。
  constructor(
    private readonly report: (outcome: CopyOutcome) => void,
    private reopen = false,
  ) {}

  get markerId(): string | null {
    return this.session.id;
  }

  start(): void {
    Dexie.on('storagemutated', this.onMutated);
    document.addEventListener('visibilitychange', this.onVisibility);
    void this.run();
  }

  stop(): void {
    this.stopped = true;
    this.cancelTimer();
    Dexie.on.storagemutated.unsubscribe(this.onMutated);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (!this.running) {
      this.disconnect();
    }
  }

  private disconnect(): void {
    this.connection?.close();
    this.connection = null;
  }
  // 満杯の間に Dexie で開こうとして失敗すると、空きができてもアプリが開き直せなくなるので、別の接続で読む。
  // 閉じるたびに帳簿を失う機会が増えるため、一度開けた接続は開いたままにする。
  private connect = async (): Promise<IDBDatabase> => {
    if (this.reopen) {
      await db.open();
    }
    if (this.connection !== null) {
      return this.connection;
    }
    const opened = await openExisting();
    if (opened === null) {
      throw new Error('IndexedDB');
    }
    const forget = () => {
      if (this.connection === opened) {
        this.connection = null;
      }
    };
    opened.addEventListener('versionchange', () => {
      opened.close();
      forget();
    });
    opened.addEventListener('close', () => {
      forget();
      noteDatabaseClosed();
    });
    this.connection = opened;
    return opened;
  };

  private onMutated = (parts: ObservabilitySet): void => {
    const prefix = `idb://${db.name}/`;
    if (!Object.keys(parts).some((part) => part.startsWith(prefix))) {
      return;
    }
    for (const [slot, { store, key }] of this.session.photoHashes) {
      const changed = parts[`${prefix}${store}/`];
      if (changed !== undefined && rangesOverlap(changed, new RangeSet(key as IndexableType))) {
        this.session.photoHashes.delete(slot);
      }
    }
    this.schedule();
  };

  private onVisibility = (): void => {
    if (document.visibilityState === 'hidden') {
      void this.run();
    }
  };

  private cancelTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(): void {
    if (this.running) {
      this.rerun = this.rerun === 'now' ? 'now' : 'later';
      return;
    }
    const now = Date.now();
    this.changedAt ??= now;
    this.wait(Math.min(QUIET_MS, Math.max(0, this.changedAt + LONGEST_WAIT_MS - now)));
  }

  private wait(ms: number): void {
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, ms);
  }

  private async run(): Promise<void> {
    if (this.stopped) {
      return;
    }
    if (this.running) {
      this.rerun = 'now';
      return;
    }
    const marker = readMarker();
    const sinceClosed = isSet(marker) ? Date.now() - marker.since : AFTER_CLOSE_MS;
    if (sinceClosed >= 0 && sinceClosed < AFTER_CLOSE_MS) {
      this.wait(AFTER_CLOSE_MS - sinceClosed);
      return;
    }
    this.cancelTimer();
    this.changedAt = null;
    this.rerun = 'none';
    this.running = true;
    const outcome = await this.copy();
    this.running = false;
    if (this.stopped) {
      this.disconnect();
      return;
    }
    if (outcome.state === 'stopped') {
      this.stop();
    }
    this.report(outcome);
    if (this.stopped) {
      return;
    }
    const unopened = outcome.state === 'blocked' && outcome.code === 'database';
    this.reopen &&= unopened;
    this.follow();
  }

  private follow(): void {
    // run の間に届いた変更は rerun に残っている。
    const rerun = this.rerun as 'none' | 'later' | 'now';
    if (rerun === 'now') {
      void this.run();
    } else if (rerun === 'later') {
      this.schedule();
    } else if (this.reopen) {
      this.wait(REOPEN_MS);
    }
  }

  private async copy(): Promise<CopyOutcome> {
    if (!hasWebLocks()) {
      return { state: 'blocked', code: 'no-locks' };
    }
    try {
      return await withRescueLock(() => writeCopy(this.session, this.connect));
    } catch {
      return { state: 'blocked', code: 'write' };
    }
  }
}
