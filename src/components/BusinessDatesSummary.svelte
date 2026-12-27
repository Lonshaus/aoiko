<script lang="ts">
  import { selectEffectiveBusinessDates, type BusinessDateSources } from '../domain/depreciation';
  import { m } from '../paraglide/messages';

  interface Props {
    sources: BusinessDateSources;
  }

  let { sources }: Props = $props();

  const selection = $derived(selectEffectiveBusinessDates(sources));
</script>

<div class="space-y-1">
  <h4 class="text-sm font-medium">{m.settings_business_dates_effective_title()}</h4>
  {#if selection.startSources.length > 0}
    <ul class="text-sm space-y-0.5 tabular-nums">
      {#each selection.startSources as src (src.year)}
        <li>
          {m.settings_business_dates_effective_row({
            year: src.year,
            date: src.date,
            source:
              src.source === 'setting'
                ? m.settings_business_dates_source_setting()
                : m.settings_business_dates_source_opening_entry(),
          })}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-sm text-muted-foreground">{m.settings_business_dates_effective_none()}</p>
  {/if}
  {#if selection.businessCloseDate !== undefined}
    <p class="text-sm tabular-nums">
      {m.settings_business_dates_effective_close({ date: selection.businessCloseDate })}
    </p>
  {/if}
  {#each sources.invalidOpeningDates as value, i (i)}
    <p class="text-xs text-destructive">
      {m.settings_business_dates_opening_entry_unreadable({ value: value.slice(0, 40) })}
    </p>
  {/each}
</div>
