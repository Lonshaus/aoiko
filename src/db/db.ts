import Dexie, { type Table } from 'dexie';
import { installFiledYearGuard } from './filed-year-guard';
import { noteDatabaseClosed } from '../lib/rescue-marker';
import { sha256Hex } from '../lib/sha256';
import type { Stamp } from '../domain/stamps';
import type {
  Account,
  ArApEntry,
  Attachment,
  Budget,
  CsvFormatRecord,
  FixedAsset,
  FrequentItem,
  ImportBatch,
  Invoice,
  InventoryItem,
  JournalEntry,
  JournalLine,
  ParserRule,
  PendingItem,
  PersonalDeductionInput,
  ReportSnapshot,
  Setting,
  SubAccount,
  Vendor,
} from './types';

class AoikoDB extends Dexie {
  journalEntries!: Table<JournalEntry, string>;
  journalLines!: Table<JournalLine, string>;
  accounts!: Table<Account, [string, number]>;
  subAccounts!: Table<SubAccount, string>;
  vendors!: Table<Vendor, string>;
  fixedAssets!: Table<FixedAsset, string>;
  parserRules!: Table<ParserRule, string>;
  importBatches!: Table<ImportBatch, string>;
  reportSnapshots!: Table<ReportSnapshot, string>;
  settings!: Table<Setting, string>;
  personalDeductions!: Table<PersonalDeductionInput, number>;
  inventoryItems!: Table<InventoryItem, string>;
  attachments!: Table<Attachment, string>;
  budgets!: Table<Budget, [number, number]>;
  arApEntries!: Table<ArApEntry, string>;
  invoices!: Table<Invoice, string>;
  // 支援のスタンプ帳。バックアップには含めない（backup/parts.ts の DEVICE_ONLY_TABLES）。
  stamps!: Table<Stamp, string>;
  csvFormats!: Table<CsvFormatRecord, string>;
  frequentItems!: Table<FrequentItem, string>;
  pendingItems!: Table<PendingItem, string>;

  constructor() {
    // Dexie のクエリキャッシュを使うと、科目を書き換えたあとの再実行でライブクエリの追跡が切れ、
    // 開いている画面がその後の書き込みで更新されなくなるため、キャッシュを使わない
    super('aoiko', { cache: 'disabled' });
    // 申告済み年度への書き込みを止める門。version() より先に差し込む（middleware は
    // open() までに登録されていればよいが、後から足すと登録漏れに気付きにくい）。
    installFiledYearGuard(this);
    // Dexie の close はどの閉じ方でも届くので、ブラウザが閉じたことは元の接続の close で見分ける。
    this.on(
      'ready',
      () => {
        this.backendDB()?.addEventListener('close', noteDatabaseClosed);
      },
      true,
    );

    this.version(1).stores({
      journalEntries: 'id, date, year, status, originalEntryId, [year+date], [date+status]',
      journalLines:
        'id, entryId, accountCode, vendorId, side, amountIndexed, [entryId+side], [accountCode+vendorId], [accountCode+amountIndexed], [vendorId+amountIndexed]',
      accounts: '[code+year], year, category, parentCode',
      subAccounts: 'id, accountCode, name',
      vendors: 'id, name, invoiceNumber, entityType, *aliases',
      fixedAssets: 'id, acquisitionDate, accountCode',
      homeOfficeRules: 'id, accountCode, [accountCode+validFrom]',
      candidateEntries: 'id, importBatchId, status, date, [importBatchId+status]',
      parserRules: 'id, matchType, vendorId, accountCode, priority',
      importBatches: 'id, parserName, fileHash, importedAt',
      reportSnapshots: 'id, year, type, status, [year+type+status]',
      settings: 'key, updatedAt',
    });
    // v2: sourceImportId 索引を追加（インポート履歴の全件走査・バッチ訂正の全件走査を解消）。
    // 既存 index への追加のみで、Dexie が既存データから自動でインデックスを再構築する。
    this.version(2).stores({
      journalEntries:
        'id, date, year, status, originalEntryId, sourceImportId, [year+date], [date+status]',
    });
    // v3: 未使用テーブルを削除。candidateEntries（候補ワークフローは未実装、確定仕訳を直接書く）と
    // homeOfficeRules（家事按分は入力時にインライン計算）はどちらも読み書きされていなかった。
    this.version(3).stores({
      homeOfficeRules: null,
      candidateEntries: null,
    });
    // v4: 所得控除・税額控除の入力（年度ごと、B5拡張）を追加。
    this.version(4).stores({
      personalDeductions: 'year',
    });
    // v5: 簡易在庫管理の商品マスタを追加。年度非依存（Vendor と同じく永続マスタ）。
    this.version(5).stores({
      inventoryItems: 'id, name',
    });
    // v6: 部門タグ。journalEntries に department 索引を追加。
    this.version(6).stores({
      journalEntries:
        'id, date, year, status, originalEntryId, sourceImportId, department, [year+date], [date+status]',
    });
    // v7: 証憑原本の保存。仕訳と 1:N、entryId で紐付け。
    this.version(7).stores({
      attachments: 'id, entryId',
    });
    // v8: 予算管理・資金繰り予測。budgets は年月複合キー、arApEntries は
    // 独立の補助簿（JournalLine とは紐付けない、詳細は types.ts のコメント参照）。
    this.version(8).stores({
      budgets: '[year+month], year',
      arApEntries: 'id, type, dueDate',
    });
    // v9: 請求書・見積書の発行。
    this.version(9).stores({
      invoices: 'id, documentType, status, vendorId, date, [documentType+date]',
    });
    // v10: 証憑写真の SHA-256（#397）。フォルダバックアップをコンテンツアドレス方式にするため、
    // 「この中身は既に保存先にあるか」を索引で引けるようにする。
    this.version(10)
      .stores({
        attachments: 'id, entryId, sha256',
      })
      .upgrade(async (tx) => {
        const table = tx.table<Attachment, string>('attachments');
        const ids = await table.toCollection().primaryKeys();
        for (const id of ids) {
          const row = await table.get(id);
          if (row === undefined || row.sha256 !== undefined) {
            continue;
          }
          // crypto.subtle も Blob.arrayBuffer も Dexie の外の Promise。素で await すると
          // 保留中の要求が無くなった時点で IndexedDB がトランザクションを閉じてしまうので、
          // Dexie.waitFor で繋ぎ止める。
          const sha256 = await Dexie.waitFor(sha256Hex(row.blob));
          await table.update(id, { sha256 });
        }
      });
    // 押した順に並べたいだけなので at の索引で足りる。絵柄では引かない。
    this.version(11).stores({
      stamps: 'id, at',
    });
    // v11 のスタンプは銅・銀・金の 3 段だった（#479 で 7 種 7 色へ）。索引は変わらないが
    // 欄の意味が変わるので、既に押されている分をここで移す。決め打ちの対応にするのは、
    // 同じスタンプが再読み込みのたびに違う絵柄になるのを避けるため。
    this.version(12)
      .stores({
        stamps: 'id, at, createdAt',
      })
      .upgrade(async (tx) => {
        const faces = {
          bronze: { shape: 'yarn', color: 'orange' },
          silver: { shape: 'bell', color: 'blue' },
          gold: { shape: 'butterfly', color: 'yellow' },
        } as const;
        // createdAt は v11 に無い。日付までしか手掛かりが無いので、同じ日の中は
        // それまでの並び（at の昇順）をそのまま通し番号にして固定する。
        const rows = await tx.table('stamps').orderBy('at').toArray();
        let i = 0;
        for (const row of rows) {
          const face = faces[row.tier as keyof typeof faces] ?? faces.bronze;
          await tx.table('stamps').update(row.id, {
            shape: face.shape,
            color: face.color,
            createdAt: Date.parse(`${row.at}T00:00:00Z`) + i,
            tier: undefined,
          });
          i += 1;
        }
      });
    // 利用者が作った CSV 形式と、編集した組み込み形式。表を足すだけなので移行は要らない。
    this.version(13).stores({
      csvFormats: 'id',
    });
    // よく使う項目。表を足すだけなので移行は要らない。
    this.version(14).stores({
      frequentItems: 'id, name',
    });
    // 保留中の項目と、摘要が同じ過去の仕訳を引く索引。追加だけなので移行は要らない。
    this.version(15).stores({
      journalEntries:
        'id, date, year, status, originalEntryId, sourceImportId, department, description, [year+date], [date+status]',
      pendingItems: 'id, createdAt',
    });
  }
}

export const db = new AoikoDB();
