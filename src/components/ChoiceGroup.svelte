<script lang="ts" generics="T extends string">
  interface Option {
    value: T;
    label: string;
    hint?: string;
  }
  interface Props {
    legend: string;
    name: string;
    options: readonly Option[];
    value: string;
    onchange: (value: T) => void;
    // 見出しを別の場所に出しているときは、読み上げ用だけにする
    hideLegend?: boolean;
    class?: string;
  }

  let {
    legend,
    name,
    options,
    value,
    onchange,
    hideLegend = false,
    class: className = 'grid-cols-1 sm:grid-cols-2',
  }: Props = $props();
</script>

<fieldset class="min-w-0">
  <legend class={hideLegend ? 'sr-only' : 'mb-1 text-sm text-muted-foreground'}>{legend}</legend>
  <div class={['grid gap-2', className]}>
    {#each options as option (option.value)}
      <label class="flex min-w-0 cursor-pointer">
        <input
          type="radio"
          {name}
          value={option.value}
          checked={value === option.value}
          onchange={() => onchange(option.value)}
          class="peer sr-only"
        />
        <span
          class="flex w-full min-w-0 flex-col justify-center rounded-lg border bg-background px-3 py-2 text-sm text-foreground [overflow-wrap:anywhere] hover:bg-accent peer-checked:border-primary peer-checked:bg-accent peer-checked:font-semibold peer-checked:shadow-[inset_0_0_0_1px_var(--primary)] peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2"
        >
          <span>{option.label}</span>
          {#if option.hint}
            <span class="text-xs font-normal text-muted-foreground">{option.hint}</span>
          {/if}
        </span>
      </label>
    {/each}
  </div>
</fieldset>
