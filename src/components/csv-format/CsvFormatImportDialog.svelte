<script lang="ts">
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { m } from '../../paraglide/messages';
  import type { ParserEncoding } from '../../parsers/types';
  import { ENCODING_LABEL } from './form-model';
  // 読み込む前に何が足されるか（表示名・勘定科目・文字コード・名前の重なり）を見せる。
  interface Entry {
    displayName: string;
    accountCode: string;
    accountName: string | null;
    encoding: ParserEncoding;
    collides: boolean;
    duplicates: boolean;
  }

  interface Props {
    open: boolean;
    entries: Entry[];
    onconfirm: () => void;
    oncancel: () => void;
  }

  let { open, entries, onconfirm, oncancel }: Props = $props();
</script>

<AlertDialog.Root
  {open}
  onOpenChange={(next: boolean) => {
    if (!next) {
      oncancel();
    }
  }}
>
  <AlertDialog.Content class="max-h-[85vh] overflow-y-auto">
    <AlertDialog.Header>
      <AlertDialog.Title>{m.csv_formats_import_title()}</AlertDialog.Title>
      <AlertDialog.Description>
        {m.csv_formats_import_desc({ count: entries.length })}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <ul class="space-y-2 text-sm" data-testid="csv-format-import-entries">
      {#each entries as entry, i (i)}
        <li
          class="space-y-1 border rounded px-3 py-2"
          data-collision={entry.collides}
          data-duplicate={entry.duplicates}
        >
          <div class="font-medium break-all">{entry.displayName}</div>
          {#if entry.collides}
            <div
              class="text-xs font-semibold text-destructive [@media_screen_and_(prefers-color-scheme:dark)]:text-red-300"
            >
              {m.csv_formats_import_collision()}
            </div>
          {/if}
          {#if entry.duplicates}
            <div
              class="text-xs font-semibold text-destructive [@media_screen_and_(prefers-color-scheme:dark)]:text-red-300"
            >
              {m.csv_formats_import_duplicate()}
            </div>
          {/if}
          <div class="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            <span>{m.csv_format_field_account()}</span>
            <span class="font-mono">{entry.accountCode}</span>
            <span
              class={[
                entry.accountName === null &&
                  'text-destructive [@media_screen_and_(prefers-color-scheme:dark)]:text-red-300',
              ]}
            >
              {entry.accountName ?? m.csv_format_account_not_in_chart()}
            </span>
          </div>
          <div class="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            <span>{m.csv_format_field_encoding()}</span>
            <span>{ENCODING_LABEL[entry.encoding]}</span>
          </div>
        </li>
      {/each}
    </ul>
    <AlertDialog.Footer>
      <AlertDialog.Cancel name="csvFormatImportCancel" onclick={() => oncancel()}>
        {m.common_cancel()}
      </AlertDialog.Cancel>
      <AlertDialog.Action name="csvFormatImportConfirm" onclick={() => onconfirm()}>
        {m.csv_formats_import_confirm()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
