<script lang="ts">
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { m } from '../../paraglide/messages';
  // 削除・組み込みへの戻しは取り消せないため、「次回から確認しない」は付けない。文言は文字列としてだけ出す。
  interface Props {
    open: boolean;
    title: string;
    description: string;
    proceedLabel: string;
    onconfirm: () => void;
    oncancel: () => void;
  }

  let { open, title, description, proceedLabel, onconfirm, oncancel }: Props = $props();
</script>

<AlertDialog.Root
  {open}
  onOpenChange={(next: boolean) => {
    if (!next) {
      oncancel();
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{title}</AlertDialog.Title>
      <AlertDialog.Description class="break-all">{description}</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel name="csvFormatDialogCancel" onclick={() => oncancel()}>
        {m.common_cancel()}
      </AlertDialog.Cancel>
      <AlertDialog.Action
        name="csvFormatDialogConfirm"
        onclick={() => onconfirm()}
        class="bg-destructive text-destructive-foreground hover:bg-red-700 [@media_screen_and_(prefers-color-scheme:dark)]:bg-red-700 [@media_screen_and_(prefers-color-scheme:dark)]:hover:bg-red-800"
      >
        {proceedLabel}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
