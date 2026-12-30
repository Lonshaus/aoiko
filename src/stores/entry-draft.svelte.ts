import type { HandedContent, Origin } from '../domain/hand-over';
import type { PendingRef } from '../domain/pending-items';
import type { IncomeType, PendingItem } from '../db/types';
import { newId } from '../lib/id';

export interface StagedPhoto {
  id: string;
  file: File;
  previewUrl: string;
}
export function stagePhoto(file: File): StagedPhoto {
  return { id: newId(), file, previewUrl: URL.createObjectURL(file) };
}
export function releasePhotos(photos: readonly StagedPhoto[]): void {
  for (const photo of photos) {
    URL.revokeObjectURL(photo.previewUrl);
  }
}
// 簡易入力と借方・貸方の入力の間で受け渡す、記帳前の内容
export interface EntryDraft extends HandedContent {
  attachments: StagedPhoto[];
  pending?: PendingRef | undefined;
  origin?: Origin | undefined;
  // 簡易入力から渡すときだけ持つ
  incomeType?: IncomeType;
}
export type Handover = { draft: EntryDraft } | { pendingItem: PendingItem };

class EntryDraftStore {
  private value: Handover | null = null;

  put(value: Handover): void {
    this.value = value;
  }
  // 受け取れるのは 1 回だけ
  take(): Handover | null {
    const value = this.value;
    this.value = null;
    return value;
  }
}

export const entryDraft = new EntryDraftStore();
