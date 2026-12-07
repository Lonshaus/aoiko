<script lang="ts">
  import { m } from '../../paraglide/messages';

  interface Props {
    label: string;
    name: string;
    values: string[];
    min: number;
    max: number;
    path: string;
    problemsAt: (path: string) => string[];
    numeric?: boolean;
    list?: string | undefined;
    onedit?: () => void;
  }

  let {
    label,
    name,
    values = $bindable(),
    min,
    max,
    path,
    problemsAt,
    numeric = false,
    list,
    onedit,
  }: Props = $props();
</script>

<div role="group" aria-label={label} class="space-y-1">
  <span class="text-xs text-muted-foreground">{label}</span>
  {#each values as _, i (i)}
    <div class="flex items-center gap-2">
      <input
        type="text"
        name="{name}-{i}"
        autocomplete="off"
        inputmode={numeric ? 'numeric' : undefined}
        aria-label="{label} {i + 1}"
        {list}
        bind:value={values[i]}
        class="min-w-0 flex-1 px-3 h-10 bg-background border rounded text-foreground"
      />
      <button
        type="button"
        name="{name}Remove"
        value={String(i)}
        disabled={values.length <= min}
        onclick={() => {
          values.splice(i, 1);
          onedit?.();
        }}
        aria-label={m.csv_format_remove_aria({ label, n: i + 1 })}
        class="text-destructive hover:opacity-70 text-xs px-2 h-10 disabled:opacity-30 disabled:cursor-not-allowed"
      >
        ✕
      </button>
    </div>
    {#each problemsAt(`${path}[${i}]`) as text, j (j)}
      <p class="text-xs text-destructive">{text}</p>
    {/each}
  {/each}
  <button
    type="button"
    name="{name}Add"
    disabled={values.length >= max}
    onclick={() => {
      values.push('');
      onedit?.();
    }}
    aria-label={m.csv_format_add_aria({ label })}
    class="px-3 py-1 border rounded hover:bg-accent text-xs disabled:opacity-50 disabled:cursor-not-allowed"
  >
    + {m.csv_format_add_row()}
  </button>
  {#each problemsAt(path) as text, j (j)}
    <p class="text-xs text-destructive">{text}</p>
  {/each}
</div>
