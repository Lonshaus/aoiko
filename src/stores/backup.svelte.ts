import { liveQuery, type Subscription } from 'dexie';
import { db } from '../db/db';
import {
  ATTACHMENT_DIR,
  FsaBackupAdapter,
  NativeFolderBackupAdapter,
  OpfsBackupAdapter,
  SNAPSHOT_DIR,
  decideNativeState,
  buildBackupZipStream,
  buildPayload,
  iterateAttachmentBlobs,
  iterateAttachmentSources,
  pruneSnapshots,
  sweepUnreferencedBlobs,
  readLatestSnapshot,
  writeLooseBackup,
  type BackupAdapter,
  type FolderRestoreOptions,
  type FolderRestoreSource,
} from '../backup';
import { DeadlineExceededError, withDeadline } from '../lib/deadline';
import { deleteSetting, getSetting, setSetting } from '../lib/settings';
import {
  describeFileError,
  describeStorageError,
  isDatabaseError,
  isQuotaExceededError,
} from '../lib/storage-error';
import { m } from '../paraglide/messages';
import {
  daysSince,
  needsOffsiteBackupWarning,
  parseBackupRetentionCount,
  parseBlobRetentionDays,
} from '../backup/schedule';
import { todayISO } from '../lib/date';
import { saveFile } from '../lib/save-file';
import {
  BACKUP_PART_IDS,
  BACKUP_PART_SETTING_KEYS,
  BACKUP_PART_TABLES,
  normalizeAutoBackupParts,
  type BackupPartId,
} from '../backup/parts';
// 証憑写真を含めないときに実体の代わりに渡す。
async function* noAttachments<T>(): AsyncGenerator<T> {}

async function autoBackupParts(): Promise<ReadonlySet<BackupPartId>> {
  return new Set(normalizeAutoBackupParts(await getSetting('backupParts')));
}

async function backupZipStream(
  parts: ReadonlySet<BackupPartId>,
  unreadable: string[],
): Promise<ReadableStream<Uint8Array>> {
  const payload = await buildPayload({ parts });
  return buildBackupZipStream(
    payload,
    parts.has('attachments') ? iterateAttachmentBlobs(unreadable) : noAttachments(),
  );
}

// 整理の失敗は、バックアップ自体は保存できたと分かる文言にする。
function describeCleanupError(e: unknown): string {
  return isDatabaseError(e) ? describeStorageError(e) : m.backup_cleanup_failed();
}

// どの写真かは、付いている仕訳の日付と摘要で伝える。仕訳が無ければファイル名にする。
async function describeUnreadable(ids: readonly string[]): Promise<string> {
  if (ids.length === 0) {
    return '';
  }
  const photos: string[] = [];
  for (const id of ids) {
    const row = await db.attachments.get(id);
    const entry = row && (await db.journalEntries.get(row.entryId));
    photos.push(entry ? `${entry.date} ${entry.description}` : (row?.fileName ?? id));
  }
  return m.backup_photos_unreadable({ count: ids.length, photos: photos.join(' / ') });
}

function describeDownloadError(e: unknown): string {
  return !isDatabaseError(e) && isQuotaExceededError(e)
    ? m.backup_target_full()
    : describeFileError(e);
}

type BackupAdapterKind = 'native' | 'fsa' | 'opfs' | 'none';

type BackupStatus =
  | 'initializing'
  | 'unsupported'
  | 'unconfigured'
  // 保存先が失われ、選び直す以外に回復手段が無い状態。FSA 時代の handle しか無い
  // ラッパー版と、保存先への参照が失効した場合の両方で使う（回復動線が同じため）。
  | 'reconfigure-required'
  | 'permission-required'
  | 'idle'
  | 'writing'
  | 'error';

const DEBOUNCE_MS = 1000;
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SWEEP_DEADLINE_MS = 30 * 1000;

class BackupManager {
  status = $state<BackupStatus>('initializing');
  adapterKind = $state<BackupAdapterKind>('none');
  folderName = $state<string | null>(null);
  lastBackupAt = $state<number | null>(null);
  lastDownloadAt = $state<number | null>(null);
  lastError = $state<string>('');
  // 直近に成功したバックアップへ入らなかった証憑写真の知らせ。失敗ではないので lastError と分ける。
  unreadablePhotos = $state<string>('');
  // navigator.storage.persist() の結果。false ならブラウザは storage 逼迫時に
  // IndexedDB を勝手に破棄できる＝帳簿本体が消え得る。判定できない環境では null。
  storagePersisted = $state<boolean | null>(null);

  private adapter: BackupAdapter | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private subs: Subscription[] = [];
  // writing 中に来た要求を1件だけ覚えておき、書込完了後に追い掛けて再実行する
  private backupPending = false;
  // タイムアウトの後も裏で走り続けている掃除がある間は次を重ねない
  private sweepInFlight = false;
  private sweepDeadlineMs = SWEEP_DEADLINE_MS;

  constructor() {
    // 初期化が落ちたまま 'initializing' に留まると、表示は「初期化中…」のままなのに
    // scheduleBackup / backup() はその状態を弾かないため、保存要求だけが走り続けて
    // 毎回失敗する。アダプタ側の不調（ネイティブ層の IPC 失敗・権限拒否等）を
    // 利用者に見える形へ落とす。
    void this.initAdapter().catch((e: unknown) => {
      this.lastError = describeStorageError(e);
      this.status = 'error';
    });
  }
  // 自動保存の対象の変更を区分ごとに購読する。起動処理の書き込みで保存しないよう、それが済んでから呼ぶ。
  watchChanges(): void {
    if (this.subs.length > 0) {
      return;
    }
    for (const part of BACKUP_PART_IDS) {
      let first = true;
      this.subs.push(
        liveQuery(async () => {
          for (const table of BACKUP_PART_TABLES[part]) {
            await db.table(table).count();
          }
          const keys = BACKUP_PART_SETTING_KEYS[part];
          if (keys.length > 0) {
            // where().anyOf() はキーの範囲全体を監視し、backup() が書くキーに反応して止まらなくなる
            await db.settings.bulkGet([...keys]);
          }
        }).subscribe({
          next: () => {
            if (first) {
              first = false;
              return;
            }
            void this.scheduleIfSelected(part).catch(this.reportWatchError);
          },
          error: this.reportWatchError,
        }),
      );
    }
  }

  private async scheduleIfSelected(part: BackupPartId): Promise<void> {
    if ((await autoBackupParts()).has(part)) {
      this.scheduleBackup();
    }
  }

  private reportWatchError = (e: unknown): void => {
    this.lastError = describeStorageError(e);
    this.status = 'error';
  };
  // 永続化ストレージはアダプタに関係なく要求する。IndexedDB（帳簿本体）が
  // 破棄対象かどうかの話であり、FSA を使える環境でも同じく必要。
  // Firefox の persist() は利用者が許可の確認に答えるまで返らないため、完了を待たずに実行する。
  private persistRequest: Promise<void> | null = null;

  private requestPersistentStorage(): Promise<void> {
    this.persistRequest ??= this.askPersistentStorage().finally(() => {
      this.persistRequest = null;
    });
    return this.persistRequest;
  }

  private async askPersistentStorage(): Promise<void> {
    if (typeof navigator === 'undefined' || !('storage' in navigator)) {
      return;
    }
    try {
      if (
        typeof navigator.storage.persisted === 'function' &&
        (await navigator.storage.persisted())
      ) {
        this.storagePersisted = true;
        return;
      }
      if (typeof navigator.storage.persist === 'function') {
        this.storagePersisted = await navigator.storage.persist();
      }
    } catch {
      // 判定できない環境では null のままにし、警告も出さない
    }
  }

  private async initAdapter(): Promise<void> {
    void this.requestPersistentStorage();
    // showDirectoryPicker が無い環境があるため、ラッパー版はネイティブ層を先に見る。
    // これが無いとそこでは opfs 止まりになり、同期フォルダへの
    // 自動書き出しに到達できない。
    const native = new NativeFolderBackupAdapter(
      async () => (await getSetting('nativeBackupFolder')) ?? null,
      async (folder) => {
        await setSetting('nativeBackupFolder', folder);
        this.folderName = folder.name;
        // FSA 時代の handle は用済み。残すと次回起動でも再選択を促し続ける。
        await deleteSetting('backupFolderHandle');
      },
    );

    if (await native.isAvailable()) {
      this.adapter = native;
      this.adapterKind = 'native';
      await this.initNative(native);
      return;
    }

    const fsa = new FsaBackupAdapter(
      async () => (await getSetting('backupFolderHandle')) ?? null,
      async (h) => {
        await setSetting('backupFolderHandle', h);
        this.folderName = h.name;
      },
    );

    if (await fsa.isAvailable()) {
      this.adapter = fsa;
      this.adapterKind = 'fsa';
      await this.initFsa(fsa);
      return;
    }

    const opfs = new OpfsBackupAdapter();
    if (await opfs.isAvailable()) {
      this.adapter = opfs;
      this.adapterKind = 'opfs';
      await this.initOpfs(opfs);
      return;
    }

    this.status = 'unsupported';
  }

  private async initNative(adapter: NativeFolderBackupAdapter): Promise<void> {
    const folder = await getSetting('nativeBackupFolder');
    // FSA 時代の handle は名前しか使えない（ネイティブ層からは読めない）。どのフォルダ
    // だったかを名指しして選び直しを促すためだけに拾う。
    const legacy = folder ? null : ((await getSetting('backupFolderHandle')) ?? null);
    this.lastBackupAt = (await getSetting('lastBackupAt')) ?? null;
    this.lastDownloadAt = (await getSetting('lastDownloadAt')) ?? null;
    this.folderName = folder?.name ?? legacy?.name ?? null;
    // token が解決できない場合（保存先への参照の失効・フォルダの削除や移動）も、ネイティブ層に
    // 権限を取り直す手段は無く回復は選び直しだけ。permission-required には倒さない。
    this.status = decideNativeState({
      hasFolder: folder !== null && folder !== undefined,
      hasLegacyHandle: legacy !== null,
      ready: await adapter.isReady(),
    });
  }

  private async initFsa(adapter: FsaBackupAdapter): Promise<void> {
    const handle = await getSetting('backupFolderHandle');
    if (!handle) {
      this.status = 'unconfigured';
      this.lastDownloadAt = (await getSetting('lastDownloadAt')) ?? null;
      return;
    }
    this.folderName = handle.name;
    this.lastBackupAt = (await getSetting('lastBackupAt')) ?? null;
    this.lastDownloadAt = (await getSetting('lastDownloadAt')) ?? null;
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    this.status = perm === 'granted' ? 'idle' : 'permission-required';
  }

  private async initOpfs(adapter: OpfsBackupAdapter): Promise<void> {
    await adapter.ensurePermission();
    this.lastBackupAt = (await getSetting('lastBackupAt')) ?? null;
    this.lastDownloadAt = (await getSetting('lastDownloadAt')) ?? null;
    this.status = 'idle';
  }

  async configure(): Promise<void> {
    if ((this.adapterKind !== 'fsa' && this.adapterKind !== 'native') || !this.adapter) {
      return;
    }
    this.lastError = '';
    try {
      await this.adapter.configure();
      this.status = 'idle';
      await this.backup();
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        return;
      }
      this.lastError = describeFileError(e);
      this.status = 'error';
    }
  }

  async grantPermission(): Promise<void> {
    if (!this.adapter) {
      return;
    }
    this.lastError = '';
    try {
      const ok = await this.adapter.ensurePermission();
      if (ok) {
        this.status = 'idle';
        await this.backup();
      } else {
        this.status = 'permission-required';
      }
    } catch (e: unknown) {
      this.lastError = describeFileError(e);
      this.status = 'error';
    }
  }

  scheduleBackup(): void {
    if (
      this.status === 'unsupported' ||
      this.status === 'unconfigured' ||
      this.status === 'reconfigure-required'
    ) {
      return;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      void this.backup();
    }, DEBOUNCE_MS);
  }
  // 古いスナップショットを保持件数まで減らす。証憑写真の実体は消さない（コンテンツアドレス方式で、
  // 消したバージョン以外からも参照され得るため。参照されなくなった実体の掃除は別立て）。
  // 呼ばれる時点でバックアップ本体は成功しているため、設定の読み取り失敗も含めて
  // 例外を外へ出さない。ここで例外を投げると成功した保存が失敗として表示されてしまう。
  private async pruneOldBackups(): Promise<void> {
    try {
      const keepCount = parseBackupRetentionCount(await getSetting('backupRetentionCount'));
      if (keepCount === 0 || !this.adapter) {
        return;
      }
      await pruneSnapshots(this.adapter, keepCount);
    } catch (e: unknown) {
      this.lastError = describeCleanupError(e);
    }
  }
  // 参照されなくなった証憑の実体を掃除する。既定では何もしない。
  //
  // 判定に保持期間内の全スナップショットを読む必要があるので、保存のたびには走らせない。
  // 実体が増えるのは「帳簿から消した証憑」の分だけで放置しても膨らみ方は緩いため、
  // 1 日 1 回で足りる。pruneOldBackups と同じく例外は外へ出さない。
  //
  // 時限が要るのは、クラウド同期フォルダが端末から中身を追い出したスナップショットを
  // 読みに行くと、オフラインでは例外も返らないまま返ってこないため。ここは backup() の
  // 中で status = 'writing' のまま await されるので、止まると status が戻らず以降の
  // バックアップが 1 件も走らなくなる。
  private async sweepBlobs(): Promise<void> {
    try {
      const retentionDays = parseBlobRetentionDays(await getSetting('blobRetentionDays'));
      if (retentionDays === 0 || !this.adapter || this.sweepInFlight) {
        return;
      }
      const now = Date.now();
      const last = (await getSetting('lastBlobSweepAt')) ?? 0;
      // 端末の時計が戻って今の時刻が前回の掃除の時刻以前になったときは、間隔を待たずに掃除する。
      // 待つと時計が追いつくまで掃除されず、不要なファイルが溜まり続けるため。
      if (now > last && now - last < SWEEP_INTERVAL_MS) {
        return;
      }
      // 時限を過ぎても読み出し自体は止められない（中断する手段が無い）。裏で走り続けて
      // いる間は次を重ねないよう、フラグは元の処理が決着してから下ろす。
      this.sweepInFlight = true;
      const running = sweepUnreferencedBlobs(this.adapter, retentionDays, now)
        .then(async () => {
          await setSetting('lastBlobSweepAt', now);
        })
        .catch((e: unknown) => {
          this.lastError = describeCleanupError(e);
        })
        .finally(() => {
          this.sweepInFlight = false;
        });
      await withDeadline(running, this.sweepDeadlineMs);
    } catch (e: unknown) {
      // タイムアウトは異常ではない。クラウドから中身が降りてくるのを待っているだけで、
      // バックアップ本体は成功している。利用者に出さず次の機会へ持ち越す。
      if (!(e instanceof DeadlineExceededError)) {
        this.lastError = describeCleanupError(e);
      }
    }
  }
  // 復元画面から使う。保存先のハンドルは manager が持ったままにしたいのでアダプタは外へ出さない。
  async readLatestSnapshot(options?: FolderRestoreOptions): Promise<FolderRestoreSource | null> {
    if (!this.adapter || !this.canRead) {
      return null;
    }
    return readLatestSnapshot(this.adapter, options);
  }
  // 保存先が確定していて読み書きできる状態か。
  get canRead(): boolean {
    return (
      this.status !== 'initializing' &&
      this.status !== 'unsupported' &&
      this.status !== 'unconfigured' &&
      this.status !== 'reconfigure-required'
    );
  }
  // 「全データ削除」から呼ぶ。OPFS のバックアップは帳簿と証憑写真の完全な複製で
  // ありながら、利用者が端末のファイル管理から見ることも消すこともできない。
  // IndexedDB だけ消して放置すると、譲渡・廃棄した端末に帳簿が丸ごと残る。
  // FSA・ネイティブの保存先は利用者自身が選んだフォルダなので、こちらからは消さない。
  async clearStoredBackups(): Promise<void> {
    if (this.adapterKind !== 'opfs' || !this.adapter) {
      return;
    }
    for (const subdir of [SNAPSHOT_DIR, ATTACHMENT_DIR]) {
      for (const fileName of await this.adapter.list(subdir)) {
        await this.adapter.remove(`${subdir}/${fileName}`);
      }
    }
    // 直下には個別のファイル以前に書いた zip が残っている。帳簿と証憑写真の完全な複製な
    // ので、これも消さないと「全データ削除」の意味が無くなる。
    for (const fileName of await this.adapter.list()) {
      await this.adapter.remove(fileName);
    }
  }

  async backup(): Promise<void> {
    if (!this.adapter) {
      return;
    }
    if (
      this.status === 'unsupported' ||
      this.status === 'unconfigured' ||
      this.status === 'reconfigure-required'
    ) {
      return;
    }
    if (this.status === 'writing') {
      // 進行中の書込みが終わったら1回だけ追い掛ける。複数件来ても1回に合流させる。
      // scheduleBackup は間隔判定を挟まずここへ来るため、これが無いと圧縮中の
      // 保存はどのバックアップにも入らないまま捨てられる。
      this.backupPending = true;
      return;
    }
    const prev = this.status;
    // ループで追い掛ける（再帰だと高速な保存の連打でスタックが伸びる）。
    // 失敗時はループを抜ける＝失敗中のアダプタへ再突入して空回りしない。
    do {
      this.backupPending = false;
      this.status = 'writing';
      try {
        const parts = await autoBackupParts();
        // zip を作り直さず、変わった分だけ書く。証憑写真は中身が同じなら 1 つしか置かない
        // ので、写真が増えても毎回の同期量は帳簿本体＋新しい写真だけで済む（#397）。
        const payload = await buildPayload({ parts });
        const { unreadable } = await writeLooseBackup(
          this.adapter,
          payload,
          parts.has('attachments') ? iterateAttachmentSources() : noAttachments(),
        );
        this.lastBackupAt = Date.now();
        await setSetting('lastBackupAt', this.lastBackupAt);
        this.unreadablePhotos = await describeUnreadable(unreadable);
        this.lastError = '';
        // 古い世代の整理が終わるまで status は 'writing' のままにする。先に 'idle' へ戻すと
        // デバウンス経由の次のバックアップが再入ガードをすり抜けて並走する。
        await this.pruneOldBackups();
        await this.sweepBlobs();
        this.status = 'idle';
      } catch (e: unknown) {
        this.lastError = describeStorageError(e);
        this.status = prev === 'permission-required' ? 'permission-required' : 'error';
        return;
      }
    } while (this.backupPending);
  }
  private async stampDownloadedNow(): Promise<void> {
    this.lastDownloadAt = Date.now();
    await setSetting('lastDownloadAt', this.lastDownloadAt);
  }
  // <a download> 経路（FSA を持たないブラウザ）は保存できたか観測できないため、利用者に
  // 「保存できましたか？」の確認を出した後にこちらを呼んで刻む（issue#390）。
  async confirmDownloadSaved(): Promise<void> {
    await this.stampDownloadedNow();
  }
  // ブラウザのダウンロード機能で利用者の「ダウンロード」フォルダへ zip を書き出す
  // （帳簿データ + 証憑写真原本を同梱）。全環境で動作。
  // OPFS 使用環境では iCloud Drive 等への手動コピーの起点となる。
  //
  // 戻り値は「利用者に保存できたか確かめる必要があるか」。true のときだけ呼出側は
  // 確認ダイアログを出し、答えが来たら confirmDownloadSaved() を呼ぶ。それ以外の結果
  // （成功・取消・失敗）は lastDownloadAt / lastError に既に反映されている。
  //
  // parts を省略すると自動バックアップと同じ区分。帳簿データを含まないファイルは
  // 「端末外のバックアップが無い」警告を消す理由にならないので、時刻を刻まず確認もしない。
  async downloadBackup(parts?: ReadonlySet<BackupPartId>): Promise<boolean> {
    this.lastError = '';
    // 自動バックアップの区分は常に帳簿データを含む。
    const countsAsOffsite = parts === undefined || parts.has('books');
    // 「保存できたか聞くべきか」はダウンロードを押した時点の警告表示状態で決める。
    // 刻んだ後に判定すると、既に刻んだ時刻のせいで warning が偽になってしまう。
    const daysSinceDownload = daysSince(this.lastDownloadAt);
    const warningWasShowing = needsOffsiteBackupWarning(
      this.adapterKind,
      this.status,
      daysSinceDownload,
    );
    const unreadable: string[] = [];
    try {
      // zip の組み立ては saveFile が保存先を確定させた後に走らせる。先にやると
      // showSaveFilePicker の利用者操作の有効時間が切れる（issue#386）。
      const result = await saveFile(
        async () => backupZipStream(parts ?? (await autoBackupParts()), unreadable),
        `aoiko-ledger-${todayISO()}.zip`,
        'application/zip',
        { confirmCompletion: true },
      );
      // 取り消した場合に時刻を刻むと、書き出されていないバックアップのために
      // 「端末外バックアップがありません」の警告が抑止されてしまう。
      if (result === 'cancelled' || !countsAsOffsite) {
        return false;
      }
      this.unreadablePhotos = await describeUnreadable(unreadable);
      if (result === 'saved') {
        await this.stampDownloadedNow();
        return false;
      }
      // result === 'unknown'（<a download> 経路）。警告が出ていなければ取り違えても
      // 実害が無いので黙って刻む。抑止設定があれば従来どおり無条件に刻む。
      const skipConfirm = (await getSetting('skipDownloadSavedConfirm')) ?? false;
      if (!warningWasShowing || skipConfirm) {
        await this.stampDownloadedNow();
        return false;
      }
      return true;
    } catch (e: unknown) {
      this.lastError = describeDownloadError(e);
      return false;
    }
  }
}

export const backup = new BackupManager();
