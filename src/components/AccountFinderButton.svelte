<script lang="ts">
  import { m } from '../paraglide/messages';

  interface Props {
    // 読み上げで区別できるよう、横の欄の名前を渡す
    field: string;
    disabled?: boolean;
    onopen: (opener: HTMLElement) => void;
    class?: string;
  }

  let { field, disabled = false, onopen, class: className = 'h-11' }: Props = $props();
</script>

<button
  type="button"
  {disabled}
  aria-haspopup="dialog"
  aria-label={m.account_finder_open({ field })}
  onclick={(e) => onopen(e.currentTarget)}
  class={[
    'shrink-0 whitespace-nowrap rounded border bg-background px-2 text-sm text-foreground hover:bg-accent disabled:opacity-50',
    className,
  ]}
>
  {m.account_finder_button()}
</button>
