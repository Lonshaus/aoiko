import { stashAssetPrefill } from '../../lib/asset-prefill';
import { stashSettingsTarget } from '../../lib/settings-target';
import { router } from '../../router.svelte';
// 固定資産の欄を、登録待ちの項目の内容で開く
export function openAssetRegistration(pendingId: string): void {
  stashAssetPrefill(pendingId);
  stashSettingsTarget('assets');
  router.goto('/settings');
}
