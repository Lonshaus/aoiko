<script lang="ts">
  import { tick } from 'svelte';
  import { Dialog } from 'bits-ui';
  import type { FinderTarget } from './account-finder';
  import AccountFinderPanel from './AccountFinderPanel.svelte';
  import { m } from '../paraglide/messages';

  interface Props {
    target: FinderTarget | null;
    onclose: () => void;
  }

  let { target, onclose }: Props = $props();
  // 閉じる時点では target が null になっているので、戻り先は開くときに控える
  let opener: HTMLElement | null = null;
  let content = $state<HTMLElement | null>(null);
  // 既定では閉じるボタンにフォーカスが当たるので、検索欄へ移す
  async function focusSearch(e: Event) {
    opener = target?.opener ?? null;
    e.preventDefault();
    await tick();
    content?.querySelector<HTMLElement>('input[type="search"]')?.focus();
  }

  function choose(code: string) {
    const chosen = target;
    onclose();
    chosen?.onpick(code);
  }
</script>

<Dialog.Root
  open={target !== null}
  onOpenChange={(open) => {
    if (!open) {
      onclose();
    }
  }}
>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-black/50" />
    <Dialog.Content
      bind:ref={content}
      onOpenAutoFocus={focusSearch}
      onCloseAutoFocus={(e) => {
        e.preventDefault();
        opener?.focus();
      }}
      class="fixed top-1/2 left-1/2 z-50 max-h-[85vh] w-[calc(100%-1rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 space-y-3 overflow-y-auto rounded-xl bg-popover p-4 text-popover-foreground ring-1 ring-foreground/10 outline-none"
    >
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0 [overflow-wrap:anywhere]">
          <Dialog.Title class="text-base font-semibold">{m.account_finder_title()}</Dialog.Title>
          <Dialog.Description class="text-xs text-muted-foreground">
            {target?.field}
          </Dialog.Description>
        </div>
        <Dialog.Close class="shrink-0 rounded border px-3 py-1.5 text-sm hover:bg-accent">
          {m.account_finder_close()}
        </Dialog.Close>
      </div>
      {#if target}
        <AccountFinderPanel accounts={target.accounts()} onchoose={choose} />
      {/if}
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
