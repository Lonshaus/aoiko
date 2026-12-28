import { liveQuery, type Subscription } from 'dexie';
import { db } from '../db/db';
import { loadAccountsForYear } from '../db/year-accounts';
import { uniqueIndexKeys } from '../db/unique-index-keys';
import { D, type Decimal } from '../lib/decimal';
import { readStoredAmount } from '../lib/amount-input';
import { countsTowardTotals, plContribution } from '../domain/journal';
import { isAccountVisible, readAccountProfile } from '../domain/account-visibility';
import { loadReferencedCodes } from '../domain/account-references';
import { groupByCategory, isOfferedFor, type AccountGroup } from '../domain/account-groups';
// 現状の勘定科目スキーマは 2026 年分のみ。年度セレクタ／翌年分スキーマ追加までの既定値。
const DEFAULT_YEAR = 2026;
import type {
  Account,
  AccountProfile,
  FixedAsset,
  FrequentItem,
  IncomeType,
  InventoryItem,
  JournalEntry,
  ParserRule,
  SubAccount,
  Vendor,
} from '../db/types';

export type { AccountGroup };

interface LedgerRowSide {
  code: string;
  name: string;
  subAccountName?: string;
  amount: string;
  taxRate: number;
  memo?: string;
}

export interface LedgerRow {
  entry: JournalEntry;
  debits: LedgerRowSide[];
  credits: LedgerRowSide[];
  // 借方に読めない金額があると合計できないため null
  totalAmount: string | null;
}

interface MonthlyOverview {
  year: number;
  month: number;
  revenue: string;
  expense: string;
  netIncome: string;
  entryCount: number;
  // 金額を読めず、合計に含めなかった明細の数
  unreadableCount: number;
}
// 仕訳一覧 / 直近の仕訳で共通利用する LedgerRow 構築ヘルパー。
// 与えられた entries に対して lines / accounts / subAccounts を一括取得して結合する。
export async function buildLedgerRows(entries: JournalEntry[], year: number): Promise<LedgerRow[]> {
  if (entries.length === 0) {
    return [];
  }
  const lines = await db.journalLines
    .where('entryId')
    .anyOf(entries.map((e) => e.id))
    .toArray();
  const accounts = await loadAccountsForYear(year);
  const subAccounts = await db.subAccounts.toArray();

  const accountMap = new Map(accounts.map((a) => [a.code, a.name]));
  const subMap = new Map(subAccounts.map((s) => [s.id, s.name]));

  return entries.map((entry) => {
    const entryLines = lines.filter((l) => l.entryId === entry.id);
    const buildSide = (side: 'debit' | 'credit'): LedgerRowSide[] =>
      entryLines
        .filter((l) => l.side === side)
        .map((l) => {
          const subName = l.subAccountId ? subMap.get(l.subAccountId) : undefined;
          return {
            code: l.accountCode,
            name: accountMap.get(l.accountCode) ?? l.accountCode,
            ...(subName ? { subAccountName: subName } : {}),
            amount: l.amount,
            taxRate: l.taxRate,
            ...(l.memo ? { memo: l.memo } : {}),
          };
        });

    const debits = buildSide('debit');
    const credits = buildSide('credit');
    let total: Decimal | null = D(0);
    for (const l of debits) {
      const amount = readStoredAmount(l.amount);
      total = amount === undefined || total === null ? null : total.plus(amount);
    }
    const totalAmount = total === null ? null : total.toString();
    return { entry, debits, credits, totalAmount };
  });
}

function emptyOverview(): MonthlyOverview {
  const now = new Date();
  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    revenue: '0',
    expense: '0',
    netIncome: '0',
    entryCount: 0,
    unreadableCount: 0,
  };
}
// 科目・プロフィール・使用状況を 1 回の読み取りにまとめ、途中の状態が画面に出ないようにする。
async function loadAccountLists(year: number) {
  const all = (await loadAccountsForYear(year)).sort((a, b) => (a.code < b.code ? -1 : 1));
  const profile = readAccountProfile((await db.settings.get('accountProfile'))?.value);
  const referencedCodes = await loadReferencedCodes(all, [profile]);
  return {
    all,
    profile,
    visible: all.filter((a) => isAccountVisible(a, { profile, referencedCodes })),
    selectable: all.filter((a) => a.isActive !== false),
  };
}
// Dexie の liveQuery を Svelte 5 のルーンへ橋渡しするシングルトン。
// SPA のライフサイクル全体で生存するので unsubscribe は不要。
class LedgerStore {
  // 選択肢に出す科目
  accounts = $state<Account[]>([]);
  allAccounts = $state<Account[]>([]);
  // 利用者が切っていない科目すべて。AI の分類候補はプロフィールで絞らない
  selectableAccounts = $state<Account[]>([]);
  accountProfile = $state<AccountProfile | undefined>(undefined);
  frequentItems = $state<FrequentItem[]>([]);
  subAccounts = $state<SubAccount[]>([]);
  vendors = $state<Vendor[]>([]);
  parserRules = $state<ParserRule[]>([]);
  fixedAssets = $state<FixedAsset[]>([]);
  recentLedgerRows = $state<LedgerRow[]>([]);
  monthlyOverview = $state<MonthlyOverview>(emptyOverview());
  currentYear = $state<number>(DEFAULT_YEAR);
  // 不動産所得を使うか（Settings.svelte のオプトイン設定、既定 false）。
  realEstateIncomeEnabled = $state<boolean>(false);
  // 自作・編集した CSV 形式を使うか（Settings.svelte のオプトイン設定、既定 false）。
  customCsvFormatsEnabled = $state<boolean>(false);
  inventoryItems = $state<InventoryItem[]>([]);
  // 部門タグ。既存の journalEntries.department に実際に使われている値の一覧
  // （入力補完用、マスタテーブルは持たない——軽量な自由記述タグのため）。
  departments = $state<string[]>([]);
  // 簡易在庫管理の期末棚卸高自動計算を使うか（既定 true、未設定時は法定デフォルトの
  // 最終仕入原価法が適用されるため）。
  inventoryAutoValuationEnabled = $state<boolean>(true);
  // liveQuery がエラー（DB 障害・容量超過等）を出した場合のメッセージ。null＝正常。
  lastError = $state<string | null>(null);

  private subs: Subscription[] = [];
  private yearSubs: Subscription[] = [];

  constructor() {
    // 年度に依存しない購読
    this.subs.push(
      this.sub(
        () => db.subAccounts.orderBy('name').toArray(),
        (v) => {
          this.subAccounts = v;
        },
      ),
      this.sub(
        () => db.vendors.orderBy('name').toArray(),
        (v) => {
          this.vendors = v;
        },
      ),
      this.sub(
        () => db.parserRules.orderBy('priority').reverse().toArray(),
        (v) => {
          this.parserRules = v;
        },
      ),
      this.sub(
        () => db.fixedAssets.orderBy('acquisitionDate').toArray(),
        (v) => {
          this.fixedAssets = v;
        },
      ),
      this.sub(
        () => db.settings.get('realEstateIncomeEnabled'),
        (v) => {
          this.realEstateIncomeEnabled = v?.value === true;
        },
      ),
      this.sub(
        () => db.settings.get('customCsvFormatsEnabled'),
        (v) => {
          this.customCsvFormatsEnabled = v?.value === true;
        },
      ),
      this.sub(
        () => db.frequentItems.orderBy('name').toArray(),
        (v) => {
          this.frequentItems = v;
        },
      ),
      this.sub(
        () => db.inventoryItems.orderBy('name').toArray(),
        (v) => {
          this.inventoryItems = v;
        },
      ),
      this.sub(
        () => db.settings.get('inventoryAutoValuationEnabled'),
        (v) => {
          this.inventoryAutoValuationEnabled = v?.value !== false;
        },
      ),
      this.sub(
        () => uniqueIndexKeys(db.journalEntries.orderBy('department')),
        (v) => {
          this.departments = v.filter((d): d is string => typeof d === 'string' && d.trim() !== '');
        },
      ),
      // 復元（restore.ts）が settings を書き換えても追従できるよう liveQuery で購読する。
      this.sub(
        () => db.settings.get('currentYear'),
        (v) => {
          if (typeof v?.value === 'number') {
            this.switchYear(v.value);
          }
        },
      ),
    );
    // 年度依存の購読は既定値で先に張っておき、上の currentYear 購読が届き次第張り直す。
    this.subscribeYearScoped();
  }
  // 処理年度を切り替え、年度スコープの購読を張り直す（Settings 保存時に呼ぶ）。
  // 永続化は呼び出し元が setSetting で行う。同一年度なら何もしない（冪等）。
  switchYear(year: number): void {
    if (year === this.currentYear) {
      return;
    }
    this.currentYear = year;
    this.subscribeYearScoped();
  }
  // liveQuery を購読し、エラーを lastError に集約する共通ラッパー。
  private sub<T>(query: () => T | Promise<T>, next: (v: T) => void): Subscription {
    return liveQuery(query).subscribe({
      next: (v) => {
        this.lastError = null;
        next(v);
      },
      error: (e: unknown) => {
        this.lastError = e instanceof Error ? e.message : String(e);
      },
    });
  }
  // currentYear に依存する購読を張り直す（年度切替時に呼ぶ）。
  private subscribeYearScoped(): void {
    for (const s of this.yearSubs) {
      s.unsubscribe();
    }
    const year = this.currentYear;
    this.yearSubs = [
      // Dexie は async 関数の querier だけ、await をまたいで読み取りを追跡する
      this.sub(
        async () => await loadAccountLists(year),
        (v) => {
          this.allAccounts = v.all;
          this.accounts = v.visible;
          this.selectableAccounts = v.selectable;
          this.accountProfile = v.profile;
        },
      ),
      this.sub(
        () => this.computeRecentRows(year),
        (v) => {
          this.recentLedgerRows = v;
        },
      ),
      this.sub(
        () => this.computeMonthlyOverview(year),
        (v) => {
          this.monthlyOverview = v;
        },
      ),
    ];
  }

  subAccountsFor(accountCode: string): SubAccount[] {
    return this.subAccounts.filter((s) => s.accountCode === accountCode);
  }

  groupedAccounts(incomeType: IncomeType = 'business'): AccountGroup[] {
    return groupByCategory(this.accounts.filter((a) => isOfferedFor(a, incomeType)));
  }
  // 登録用の欄は、まだ使っていない非表示の科目も選べるようにする。
  selectableGroupedAccounts(): AccountGroup[] {
    return groupByCategory(this.selectableAccounts.filter((a) => isOfferedFor(a, 'business')));
  }

  private async computeRecentRows(year: number): Promise<LedgerRow[]> {
    const entries = (await db.journalEntries.where('year').equals(year).sortBy('date'))
      .reverse()
      .slice(0, 10);
    return buildLedgerRows(entries, year);
  }

  private async computeMonthlyOverview(year: number): Promise<MonthlyOverview> {
    const month = new Date().getMonth() + 1;
    const monthStart = `${year}-${String(month).padStart(2, '0')}-01`;
    const nextMonthStart =
      month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;

    const entries = await db.journalEntries
      .where('[year+date]')
      .between([year, monthStart], [year, nextMonthStart], true, false)
      .toArray();
    const confirmed = entries.filter(countsTowardTotals);

    if (confirmed.length === 0) {
      return {
        year,
        month,
        revenue: '0',
        expense: '0',
        netIncome: '0',
        entryCount: 0,
        unreadableCount: 0,
      };
    }

    const lines = await db.journalLines
      .where('entryId')
      .anyOf(confirmed.map((e) => e.id))
      .toArray();
    const accounts = await loadAccountsForYear(year);
    const accountMap = new Map(accounts.map((a) => [a.code, a]));

    let revenue = D(0);
    let expense = D(0);
    let unreadableCount = 0;
    for (const line of lines) {
      const acc = accountMap.get(line.accountCode);
      if (!acc) {
        continue;
      }
      if (
        (acc.category === 'revenue' || acc.category === 'expense') &&
        readStoredAmount(line.amount) === undefined
      ) {
        unreadableCount += 1;
        continue;
      }
      const contrib = plContribution(acc.category, line);
      if (contrib === null) {
        continue;
      }
      if (acc.category === 'revenue') {
        revenue = revenue.plus(contrib);
      } else {
        expense = expense.plus(contrib);
      }
    }
    return {
      year,
      month,
      revenue: revenue.toString(),
      expense: expense.toString(),
      netIncome: revenue.minus(expense).toString(),
      entryCount: confirmed.length,
      unreadableCount,
    };
  }
}

export const ledger = new LedgerStore();
