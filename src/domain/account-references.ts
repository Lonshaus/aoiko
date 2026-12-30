import { db } from '../db/db';
import type { Account, AccountProfile } from '../db/types';
import { isAccountVisible } from './account-visibility';
// 使用中の科目コードを集める。仕訳明細は件数が多いので、渡されたプロフィールのどれかで
// 非表示になる科目だけを索引で 1 件引く。
export async function loadReferencedCodes(
  accounts: readonly Account[],
  profiles: readonly (AccountProfile | undefined)[],
): Promise<Set<string>> {
  const codes = new Set<unknown>();
  for (const row of await db.subAccounts.toArray()) {
    codes.add(row.accountCode);
  }
  for (const row of await db.vendors.toArray()) {
    codes.add(row.defaultAccountCode);
  }
  for (const row of await db.parserRules.toArray()) {
    codes.add(row.accountCode);
  }
  const ratios: unknown = (await db.settings.get('homeOfficeAccountRatios'))?.value;
  if (typeof ratios === 'object' && ratios !== null) {
    for (const code of Object.keys(ratios)) {
      codes.add(code);
    }
  }
  for (const row of await db.csvFormats.toArray()) {
    codes.add((row.definition as { accountCode?: unknown } | undefined)?.accountCode);
  }
  for (const row of await db.fixedAssets.toArray()) {
    codes.add(row.accountCode);
  }
  for (const row of await db.frequentItems.toArray()) {
    codes.add(row.accountCode);
    codes.add(row.paymentAccountCode);
  }
  for (const row of await db.pendingItems.toArray()) {
    codes.add(row.accountCode);
  }
  const referencedCodes = new Set([...codes].filter((c): c is string => typeof c === 'string'));
  for (const account of accounts) {
    if (
      typeof account.isActive === 'boolean' ||
      profiles.every((profile) => isAccountVisible(account, { profile, referencedCodes }))
    ) {
      continue;
    }
    const used = await db.journalLines
      .where('accountCode')
      .equals(account.code)
      .limit(1)
      .primaryKeys();
    if (used.length > 0) {
      referencedCodes.add(account.code);
    }
  }
  return referencedCodes;
}
