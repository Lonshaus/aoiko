<script lang="ts">
  import { rescue } from '../stores/rescue.svelte';
  import { link } from '../router.svelte';
  import { stashSettingsTarget } from '../lib/settings-target';
  import { describeStorageError } from '../lib/storage-error';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { m } from '../paraglide/messages';
  import { getLocale } from '../paraglide/runtime';

  let confirming = $state<'replace' | 'delete' | null>(null);
  let working = $state(false);
  let failure = $state('');

  const active = $derived(
    rescue.copying === 'active' && !rescue.activeClosed && rescue.restored === null && !rescue.lost,
  );
  const visible = $derived(
    active ||
      rescue.copying === 'blocked' ||
      rescue.restored !== null ||
      rescue.other !== null ||
      rescue.lost,
  );

  function formatTime(time: number): string {
    return new Date(time).toLocaleString(getLocale());
  }

  function closeRestored(): void {
    rescue.restored = null;
    rescue.activeClosed = true;
  }
  // 設定画面を開いているときはリンクを押しても画面が変わらないので、その場で送る。
  function toBackup(): void {
    const section = document.getElementById('settings-backup');
    if (section === null) {
      stashSettingsTarget('backup');
    } else {
      section.scrollIntoView({ block: 'start' });
    }
  }

  async function run(action: () => Promise<string>): Promise<void> {
    confirming = null;
    working = true;
    failure = '';
    try {
      failure = await action();
    } catch (e) {
      failure = describeStorageError(e);
    }
    working = false;
  }

  function replace(): Promise<void> {
    return run(async () => {
      await rescue.replaceWithCopy();
      return '';
    });
  }

  function remove(): Promise<void> {
    return run(async () => ((await rescue.deleteOther()) ? '' : m.settings_clear_failed()));
  }
</script>

{#snippet backupLink()}
  <a
    href="/settings"
    {@attach link}
    onclick={toBackup}
    class="text-primary hover:underline py-2 -my-2"
  >
    {m.backup_notice_action_operate()}
  </a>
{/snippet}

{#if visible}
  <div
    data-testid="rescue-notice"
    class="print:hidden container mx-auto max-w-5xl px-4 md:px-8 pt-4 space-y-2 text-xs"
  >
    {#if rescue.lost}
      <div
        data-rescue="lost"
        class="flex flex-wrap items-center justify-between gap-3 border border-destructive/50 rounded-lg px-3 py-2 bg-card text-card-foreground"
      >
        <p class="text-destructive">{m.rescue_lost()}</p>
        <div class="flex flex-wrap items-center gap-4">
          {@render backupLink()}
          <button
            type="button"
            class="text-primary hover:underline py-2 -my-2"
            onclick={() => rescue.closeLost()}
          >
            {m.common_close()}
          </button>
        </div>
      </div>
    {/if}
    {#if rescue.restored !== null}
      <div
        data-rescue="restored"
        class="flex flex-wrap items-center justify-between gap-3 border border-destructive/50 rounded-lg px-3 py-2 bg-card text-card-foreground"
      >
        <div class="space-y-1 text-destructive">
          <p>
            {m.rescue_restored({
              time: formatTime(rescue.restored.time),
              count: rescue.restored.entries,
            })}
          </p>
          {#if rescue.restored.lostPhotos > 0}
            <p>{m.rescue_restored_photos({ count: rescue.restored.lostPhotos })}</p>
          {/if}
          {#if rescue.restored.leftOut}
            <p>{m.rescue_restored_settings()}</p>
          {/if}
        </div>
        <div class="flex flex-wrap items-center gap-4">
          {@render backupLink()}
          <button
            type="button"
            class="text-primary hover:underline py-2 -my-2"
            onclick={closeRestored}
          >
            {m.common_close()}
          </button>
        </div>
      </div>
    {/if}
    {#if rescue.other !== null}
      <div
        data-rescue="other"
        class="flex flex-wrap items-center justify-between gap-3 border border-destructive/50 rounded-lg px-3 py-2 bg-card text-card-foreground"
      >
        <div class="space-y-1 text-destructive">
          {#if rescue.other.reason === 'broken'}
            <p>{m.rescue_other_broken()}</p>
          {:else if rescue.other.reason === 'unreadable'}
            <p>{m.rescue_other_unreadable()}</p>
          {/if}
          <p>
            {m.rescue_other({ time: formatTime(rescue.other.time), count: rescue.other.entries })}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-4">
          <button
            type="button"
            disabled={working}
            class="text-primary hover:underline py-2 -my-2 disabled:opacity-50"
            onclick={() => (confirming = 'replace')}
          >
            {m.rescue_other_put_back()}
          </button>
          <button
            type="button"
            disabled={working}
            class="text-primary hover:underline py-2 -my-2 disabled:opacity-50"
            onclick={() => (confirming = 'delete')}
          >
            {m.rescue_other_delete()}
          </button>
          {@render backupLink()}
        </div>
        {#if failure !== ''}
          <p role="alert" class="basis-full text-destructive">{failure}</p>
        {/if}
      </div>
    {/if}
    {#if rescue.copying === 'blocked'}
      <div
        data-rescue="blocked"
        class="flex flex-wrap items-center justify-between gap-3 border border-destructive rounded-lg px-3 py-2 bg-card text-card-foreground"
      >
        <p class="text-destructive">{m.rescue_blocked()}</p>
        {@render backupLink()}
      </div>
    {:else if active}
      <div
        data-rescue="active"
        class="flex flex-wrap items-center justify-between gap-3 border rounded-lg px-3 py-2 bg-card text-card-foreground"
      >
        <div class="space-y-1">
          <p class="text-muted-foreground">{m.rescue_active()}</p>
          {#if rescue.unreadPhotos > 0}
            <p class="text-destructive">
              {m.rescue_active_photos({ count: rescue.unreadPhotos })}
            </p>
          {/if}
        </div>
        <div class="flex flex-wrap items-center gap-4">
          {@render backupLink()}
          <button
            type="button"
            class="text-primary hover:underline py-2 -my-2"
            onclick={() => (rescue.activeClosed = true)}
          >
            {m.common_close()}
          </button>
        </div>
      </div>
    {/if}
  </div>
{/if}

<AlertDialog.Root
  open={confirming !== null}
  onOpenChange={(open: boolean) => {
    if (!open) {
      confirming = null;
    }
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>
        {confirming === 'delete' ? m.rescue_other_delete() : m.rescue_other_put_back()}
      </AlertDialog.Title>
      <AlertDialog.Description>
        {confirming === 'delete'
          ? m.rescue_other_delete_confirm()
          : m.rescue_other_put_back_confirm()}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action
        onclick={() => void (confirming === 'delete' ? remove() : replace())}
        class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
      >
        {confirming === 'delete' ? m.rescue_other_delete() : m.rescue_other_put_back()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
