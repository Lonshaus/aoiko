<script lang="ts">
  import { liveQuery } from 'dexie';
  import { deletePendingPhoto, listPendingPhotos } from '../domain/pending-items';
  import { safeAttachmentMimeType } from '../domain/restore-schema';
  import { getSetting, setSetting } from '../lib/settings';
  import { formatBytesOverLimit, MAX_IMAGE_BYTES } from '../lib/file-limit';
  import { describeStorageError } from '../lib/storage-error';
  import { releasePhotos, stagePhoto, type StagedPhoto } from '../stores/entry-draft.svelte';
  import { m } from '../paraglide/messages';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import FilePicker from './FilePicker.svelte';

  interface Props {
    photos: StagedPhoto[];
    // 保留中の項目を記帳するときの、保存済みの写真の持ち主
    pendingId?: string | undefined;
  }

  let { photos = $bindable(), pendingId }: Props = $props();
  let error = $state('');
  let confirmOpen = $state(false);
  let confirmPreview = $state<string | null>(null);
  let waitingFile: File | null = null;
  let waitingInput: HTMLInputElement | null = null;
  // 保存済みの写真は記帳のときに仕訳へ移るので、ここでは表示と削除だけを行う
  const stored = $derived(
    liveQuery(async () => (pendingId === undefined ? [] : await listPendingPhotos(pendingId))),
  );
  const storedPhotos = $derived(
    ($stored ?? []).map((a) => {
      // 許可していない型の Blob URL は文書として開かれ得るので、型無しに付け替えてから渡す。
      const type = safeAttachmentMimeType(a.blob.type);
      const blob = type === a.blob.type ? a.blob : a.blob.slice(0, a.blob.size, type);
      return { id: a.id, name: a.fileName, url: URL.createObjectURL(blob) };
    }),
  );
  $effect(() => {
    const list = storedPhotos;
    return () => {
      for (const photo of list) {
        URL.revokeObjectURL(photo.url);
      }
    };
  });

  async function handleFile(e: Event) {
    error = '';
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    if (!f) {
      return;
    }
    if (f.size > MAX_IMAGE_BYTES) {
      const sizes = formatBytesOverLimit(f.size, MAX_IMAGE_BYTES);
      error = m.common_file_too_large({
        ...sizes,
      });
      input.value = '';
      return;
    }
    if ((await getSetting('skipAttachmentConfirm')) !== true) {
      waitingFile = f;
      waitingInput = input;
      confirmPreview = URL.createObjectURL(f);
      confirmOpen = true;
      return;
    }
    add(f);
    input.value = '';
  }

  function add(f: File) {
    photos = [...photos, stagePhoto(f)];
  }

  function closeConfirm() {
    confirmOpen = false;
    if (confirmPreview) {
      URL.revokeObjectURL(confirmPreview);
      confirmPreview = null;
    }
  }

  async function onConfirm(dontAskAgain: boolean) {
    closeConfirm();
    const f = waitingFile;
    const input = waitingInput;
    waitingFile = null;
    waitingInput = null;
    if (!f) {
      return;
    }
    if (dontAskAgain) {
      await setSetting('skipAttachmentConfirm', true);
    }
    add(f);
    if (input) {
      input.value = '';
    }
  }

  function onCancel() {
    closeConfirm();
    waitingFile = null;
    if (waitingInput) {
      waitingInput.value = '';
      waitingInput = null;
    }
  }

  function remove(id: string) {
    releasePhotos(photos.filter((p) => p.id === id));
    photos = photos.filter((p) => p.id !== id);
  }

  async function removeStored(id: string) {
    error = '';
    if (pendingId === undefined) {
      return;
    }
    try {
      await deletePendingPhoto(pendingId, id);
    } catch (e) {
      error = describeStorageError(e);
    }
  }
</script>

<div class="block">
  <span class="text-xs text-muted-foreground">{m.journal_form_label_attachment()}</span>
  <span class="mt-1 block">
    <FilePicker accept="image/*" onchange={handleFile} />
  </span>
  {#if error}
    <p class="mt-1 text-xs text-destructive">{error}</p>
  {/if}
  {#if photos.length > 0 || storedPhotos.length > 0}
    <ul class="mt-2 flex flex-wrap gap-2">
      {#each storedPhotos as photo (photo.id)}
        <li class="relative">
          <img src={photo.url} alt={photo.name} class="h-16 w-16 object-cover rounded border" />
          <button
            type="button"
            onclick={() => removeStored(photo.id)}
            class="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-destructive text-destructive-foreground text-xs leading-none"
            aria-label={m.journal_form_attachment_remove()}
          >
            ×
          </button>
        </li>
      {/each}
      {#each photos as a (a.id)}
        <li class="relative">
          <img src={a.previewUrl} alt={a.file.name} class="h-16 w-16 object-cover rounded border" />
          <button
            type="button"
            onclick={() => remove(a.id)}
            class="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-destructive text-destructive-foreground text-xs leading-none"
            aria-label={m.journal_form_attachment_remove()}
          >
            ×
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#snippet previewImage()}
  {#if confirmPreview}
    <div class="border rounded-lg overflow-hidden bg-background flex items-center justify-center">
      <img src={confirmPreview} alt={m.receipt_preview_alt()} class="max-h-64 object-contain" />
    </div>
  {/if}
{/snippet}
<ConfirmDialog
  open={confirmOpen}
  title={m.attachment_confirm_title()}
  description={m.attachment_confirm_desc()}
  proceedLabel={m.attachment_confirm_proceed()}
  dontAskLabel={m.attachment_confirm_dont_ask()}
  preview={previewImage}
  onconfirm={onConfirm}
  oncancel={onCancel}
/>
