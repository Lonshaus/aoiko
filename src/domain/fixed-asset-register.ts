import { db } from '../db/db';
import type { FixedAsset } from '../db/types';
import { PendingItemGoneError } from './pending-items';
// 資産を台帳へ登録する。registrationId は登録待ちの項目で、同じ取引で消す。項目が無ければ
// （購入が訂正されたか登録済み）何も書かない
export async function addFixedAsset(asset: FixedAsset, registrationId?: string): Promise<void> {
  await db.transaction('rw', db.fixedAssets, db.pendingItems, async () => {
    if (registrationId === undefined) {
      await db.fixedAssets.add(asset);
      return;
    }
    const row = await db.pendingItems.get(registrationId);
    if (row?.type !== 'assetRegistration' || row.entryId === undefined) {
      throw new PendingItemGoneError();
    }
    await db.fixedAssets.add({ ...asset, purchaseEntryId: row.entryId });
    await db.pendingItems.delete(registrationId);
  });
}
