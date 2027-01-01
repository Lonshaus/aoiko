<script lang="ts">
  import { m } from '../paraglide/messages';

  let { hint, class: className = '' }: { hint: 'eight' | 'one' | null; class?: string } = $props();
</script>

{#if hint !== null}
  <p class={['text-xs text-muted-foreground', className]}>
    {hint === 'eight' ? m.tax_rate_hint_eight() : m.tax_rate_hint_one()}
  </p>
{/if}
