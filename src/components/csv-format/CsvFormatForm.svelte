<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { clearUnsavedGuard, setUnsavedGuard } from '../../router.svelte';
  import AccountSelect from '../AccountSelect.svelte';
  import FilePicker from '../FilePicker.svelte';
  import ListField from './ListField.svelte';
  import { ledger } from '../../stores/ledger.svelte';
  import { m } from '../../paraglide/messages';
  import { parseCsv } from '../../lib/csv';
  import { decodeCsv } from '../../lib/encoding';
  import { formatBytes, MAX_CSV_BYTES } from '../../lib/file-limit';
  import { collidesWithBuiltin } from '../../domain/csv-formats-file';
  import { definitionParser } from '../../parsers/_declarative/engine';
  import type { ParserDefinition, Side } from '../../parsers/_declarative/types';
  import {
    DEFINITION_LIMITS as L,
    validateParserDefinition,
  } from '../../parsers/_declarative/validate';
  import type { ParsedTransaction, ParserEncoding } from '../../parsers/types';
  import {
    blankFormModel,
    ENCODING_LABEL,
    fromFormModel,
    switchHeaderMode,
    toFormModel,
    type FormModel,
    type HeaderMode,
  } from './form-model';
  import { problemText } from './problem-text';

  interface Props {
    initial: ParserDefinition | null;
    editing: boolean;
    custom: boolean;
    builtinDisplayNames: readonly string[];
    onsave: (definition: ParserDefinition) => Promise<string | null>;
    ondiscard: () => void;
  }

  let { initial, editing, custom, builtinDisplayNames, onsave, ondiscard }: Props = $props();

  const SAMPLE_ROWS = 10;
  const PREVIEW_ROWS = 20;
  const PREVIEW_DELAY_MS = 300;
  const COLUMN_OPTIONS_ID = 'csvFormatColumnOptions';
  // 開いた時点の定義から始める。親は保存・破棄のたびにこのフォームを作り直す。
  const startModel = untrack(() => (initial ? toFormModel(initial) : blankFormModel()));
  const startJson = JSON.stringify(startModel);
  let model = $state(startModel);

  const snapshot = $derived($state.snapshot(model));
  const validation = $derived(validateParserDefinition(fromFormModel(snapshot)));
  const problems = $derived(validation.ok ? [] : validation.problems);
  const dirty = $derived(JSON.stringify(snapshot) !== startJson);
  const collides = $derived(custom && collidesWithBuiltin(model.displayName, builtinDisplayNames));
  const named = $derived(model.headerMode !== 'none');

  function problemsAt(path: string): string[] {
    return problems.filter((p) => p.path === path).map((p) => problemText(p, snapshot));
  }

  const guardOwner = {};
  $effect(() => {
    setUnsavedGuard(guardOwner, dirty);
    return () => clearUnsavedGuard(guardOwner);
  });
  // 見本はメモリにだけ置く。保存・書き出しの対象にせず、フォームを閉じれば消える。
  let sampleBytes = $state.raw<Uint8Array | null>(null);
  let sampleError = $state('');
  const sample = $derived.by(() => {
    if (sampleBytes === null) {
      return null;
    }
    try {
      const text = decodeCsv(sampleBytes, model.encoding);
      return { ok: true as const, text, head: parseCsv(text).slice(0, SAMPLE_ROWS) };
    } catch {
      return { ok: false as const };
    }
  });
  const sampleWidth = $derived(
    sample?.ok ? Math.max(0, ...sample.head.map((row) => row.length)) : 0,
  );
  const columnOptions = $derived(
    named
      ? [
          ...new Set([...model.requiredColumns, ...(sample?.ok ? (sample.head[0] ?? []) : [])]),
        ].filter((name) => name !== '')
      : [],
  );

  type Preview =
    | { kind: 'none' }
    | { kind: 'blocked' }
    | { kind: 'rows'; rows: ParsedTransaction[] }
    | { kind: 'error'; message: string };
  let preview = $state.raw<Preview>({ kind: 'none' });
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  // 読み取り結果は入力が落ち着いてから作り直す。$effect で状態を書かないよう、入力のイベントから予約する。
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(runPreview, PREVIEW_DELAY_MS);
  }

  function runPreview() {
    const current = sample;
    if (current === null || !current.ok) {
      preview = { kind: 'none' };
      return;
    }
    if (!validation.ok) {
      preview = { kind: 'blocked' };
      return;
    }
    try {
      const rows = definitionParser('preview', validation.definition).parse(current.text);
      preview = { kind: 'rows', rows: rows.slice(0, PREVIEW_ROWS) };
    } catch (e) {
      preview = { kind: 'error', message: e instanceof Error ? e.message : String(e) };
    }
  }

  onDestroy(() => clearTimeout(previewTimer));

  async function onSampleChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    sampleError = '';
    sampleBytes = null;
    preview = { kind: 'none' };
    if (!file) {
      return;
    }
    if (file.size > MAX_CSV_BYTES) {
      sampleError = m.common_file_too_large({
        size: formatBytes(file.size),
        limit: formatBytes(MAX_CSV_BYTES),
      });
      return;
    }
    sampleBytes = new Uint8Array(await file.arrayBuffer());
    schedulePreview();
  }

  function onHeaderModeChange(e: Event & { currentTarget: HTMLSelectElement }) {
    switchHeaderMode(model, e.currentTarget.value as HeaderMode);
  }

  function addSource() {
    model.sources.push({ column: '', defaultSide: 'credit' });
    schedulePreview();
  }

  function removeSource(i: number) {
    model.sources.splice(i, 1);
    schedulePreview();
  }

  function addMemoPart() {
    model.memoParts.push({ column: '', exclude: [], template: '' });
    schedulePreview();
  }

  function removeMemoPart(i: number) {
    model.memoParts.splice(i, 1);
    schedulePreview();
  }

  let saving = $state(false);
  let saveError = $state('');

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!validation.ok || saving) {
      return;
    }
    saving = true;
    saveError = '';
    try {
      saveError = (await onsave(validation.definition)) ?? '';
    } finally {
      saving = false;
    }
  }

  const inputClass = 'w-full px-3 h-10 bg-background border rounded text-foreground';
  const selectClass = 'w-full px-3 h-10 bg-background border rounded text-foreground';
  const labelClass = 'block space-y-1';
  const captionClass = 'text-xs text-muted-foreground';
  const fieldsetClass = 'min-w-0 space-y-3 border rounded-lg p-4';
  const legendClass = 'px-1 text-sm font-semibold';
  const smallButtonClass =
    'px-3 py-1 border rounded hover:bg-accent text-xs disabled:opacity-50 disabled:cursor-not-allowed';
</script>

{#snippet problemList(path: string)}
  {#each problemsAt(path) as text, j (j)}
    <p class="text-xs text-destructive">{text}</p>
  {/each}
{/snippet}

<section class="space-y-4 border rounded-lg p-6 bg-card text-card-foreground">
  <h3 class="text-lg font-semibold">
    {editing ? m.csv_format_form_title_edit() : m.csv_format_form_title_new()}
  </h3>
  <form
    class="space-y-4"
    novalidate
    onsubmit={save}
    oninput={schedulePreview}
    onchange={schedulePreview}
  >
    <datalist id={COLUMN_OPTIONS_ID}>
      {#each columnOptions as option (option)}
        <option value={option}></option>
      {/each}
    </datalist>
    <fieldset class={fieldsetClass}>
      <legend class={legendClass}>{m.csv_format_section_basic()}</legend>
      <label class={labelClass}>
        <span class={captionClass}>{m.csv_format_field_display_name()}</span>
        <input
          type="text"
          name="csvFormatDisplayName"
          autocomplete="off"
          bind:value={model.displayName}
          class={inputClass}
        />
      </label>
      {@render problemList('displayName')}
      {#if collides}
        <p class="text-xs text-amber-700 dark:text-amber-400" role="status">
          {m.csv_format_collision_warning()}
        </p>
      {/if}
      <div class="space-y-1">
        <span class={captionClass}>{m.csv_format_field_account()}</span>
        <AccountSelect
          bind:value={model.accountCode}
          groups={ledger.groupedAccounts()}
          placeholder={m.csv_format_account_placeholder()}
          name="csvFormatAccountCode"
          ariaLabel={m.csv_format_field_account()}
          class={selectClass}
        />
        <p class={captionClass}>{m.csv_format_account_hint()}</p>
        {#if model.accountCode !== '' && !ledger.accounts.some((a) => a.code === model.accountCode)}
          <p class="text-xs text-amber-700 dark:text-amber-400">
            {model.accountCode}: {m.csv_format_account_not_in_chart()}
          </p>
        {/if}
      </div>
      {@render problemList('accountCode')}
      <label class={labelClass}>
        <span class={captionClass}>{m.csv_format_field_encoding()}</span>
        <select
          name="csvFormatEncoding"
          value={model.encoding}
          onchange={(e) => {
            model.encoding = e.currentTarget.value as ParserEncoding;
          }}
          class={selectClass}
        >
          <option value="utf-8">{ENCODING_LABEL['utf-8']}</option>
          <option value="shift_jis">{ENCODING_LABEL.shift_jis}</option>
        </select>
      </label>
    </fieldset>

    <fieldset class={fieldsetClass}>
      <legend class={legendClass}>{m.csv_format_section_header()}</legend>
      <label class={labelClass}>
        <span class={captionClass}>{m.csv_format_field_header_mode()}</span>
        <select
          name="csvFormatHeaderMode"
          value={model.headerMode}
          onchange={onHeaderModeChange}
          class={selectClass}
        >
          <option value="firstRow">{m.csv_format_header_first_row()}</option>
          <option value="search">{m.csv_format_header_search()}</option>
          <option value="none">{m.csv_format_header_none()}</option>
        </select>
      </label>
      {#if named}
        <ListField
          label={m.csv_format_field_required_columns()}
          name="csvFormatRequiredColumn"
          bind:values={model.requiredColumns}
          min={1}
          max={L.requiredColumnsMax}
          path="header.requiredColumns"
          {problemsAt}
          onedit={schedulePreview}
        />
      {:else}
        <ListField
          label={m.csv_format_field_column_names()}
          name="csvFormatColumnName"
          bind:values={model.columnNames}
          min={1}
          max={L.columnsMax}
          path="header.columnNames"
          {problemsAt}
          onedit={schedulePreview}
        />
        <label class={labelClass}>
          <span class={captionClass}>{m.csv_format_field_min_columns()}</span>
          <input
            type="text"
            inputmode="numeric"
            name="csvFormatMinColumns"
            autocomplete="off"
            bind:value={model.minColumns}
            class={inputClass}
          />
        </label>
        {@render problemList('header.minColumns')}
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="csvFormatFirstRowMustNotBeDate"
            bind:checked={model.firstRowMustNotBeDate}
          />
          {m.csv_format_field_first_row_not_date()}
        </label>
      {/if}
      <ListField
        label={m.csv_format_field_empty_values()}
        name="csvFormatEmptyValue"
        bind:values={model.emptyValues}
        min={0}
        max={L.emptyValuesMax}
        path="emptyValues"
        {problemsAt}
        onedit={schedulePreview}
      />
    </fieldset>

    <fieldset class={fieldsetClass}>
      <legend class={legendClass}>{m.csv_format_section_rows()}</legend>
      <label class={labelClass}>
        <span class={captionClass}>{m.csv_format_field_date()}</span>
        <input
          type="text"
          name="csvFormatDate"
          autocomplete="off"
          inputmode={named ? undefined : 'numeric'}
          list={named ? COLUMN_OPTIONS_ID : undefined}
          bind:value={model.date}
          class={inputClass}
        />
      </label>
      {@render problemList('date')}
      <label class={labelClass}>
        <span class={captionClass}>{m.csv_format_field_row_filter()}</span>
        <select
          name="csvFormatRowFilter"
          value={model.rowFilter}
          onchange={(e) => {
            model.rowFilter = e.currentTarget.value as FormModel['rowFilter'];
          }}
          class={selectClass}
        >
          <option value="dateNotEmpty">{m.csv_format_row_filter_not_empty()}</option>
          <option value="dateLike">{m.csv_format_row_filter_date_like()}</option>
        </select>
      </label>
      <ListField
        label={m.csv_format_field_description()}
        name="csvFormatDescription"
        bind:values={model.description}
        min={1}
        max={L.descriptionMax}
        path="description"
        {problemsAt}
        onedit={schedulePreview}
        numeric={!named}
        list={named ? COLUMN_OPTIONS_ID : undefined}
      />
    </fieldset>

    <fieldset class={fieldsetClass}>
      <legend class={legendClass}>{m.csv_format_section_amount()}</legend>
      <label class={labelClass}>
        <span class={captionClass}>{m.csv_format_field_amount_mode()}</span>
        <select
          name="csvFormatAmountMode"
          value={model.amountMode}
          onchange={(e) => {
            model.amountMode = e.currentTarget.value as FormModel['amountMode'];
          }}
          class={selectClass}
        >
          <option value="signed">{m.csv_format_amount_signed()}</option>
          <option value="split">{m.csv_format_amount_split()}</option>
        </select>
      </label>
      {#if model.amountMode === 'signed'}
        <div role="group" aria-label={m.csv_format_field_sources()} class="space-y-1">
          <span class={captionClass}>{m.csv_format_field_sources()}</span>
          {#each model.sources as source, i (i)}
            <div class="flex flex-wrap items-center gap-2">
              <input
                type="text"
                name="csvFormatAmountSource-{i}-column"
                autocomplete="off"
                inputmode={named ? undefined : 'numeric'}
                list={named ? COLUMN_OPTIONS_ID : undefined}
                aria-label="{m.csv_format_field_sources()} {i + 1}"
                bind:value={source.column}
                class="min-w-0 flex-1 px-3 h-10 bg-background border rounded text-foreground"
              />
              <select
                name="csvFormatAmountSource-{i}-side"
                aria-label={m.csv_format_field_default_side()}
                value={source.defaultSide}
                onchange={(e) => {
                  source.defaultSide = e.currentTarget.value as Side;
                }}
                class="px-2 h-10 bg-background border rounded text-foreground text-sm"
              >
                <option value="credit">{m.csv_format_side_credit()}</option>
                <option value="debit">{m.csv_format_side_debit()}</option>
              </select>
              <button
                type="button"
                name="csvFormatAmountSourceRemove"
                value={String(i)}
                disabled={model.sources.length <= 1}
                onclick={() => removeSource(i)}
                aria-label={m.csv_format_remove_aria({
                  label: m.csv_format_field_sources(),
                  n: i + 1,
                })}
                class="text-destructive hover:opacity-70 text-xs px-2 h-10 disabled:opacity-30 disabled:cursor-not-allowed"
              >
                ✕
              </button>
            </div>
            {@render problemList(`amount.sources[${i}].column`)}
          {/each}
          <button
            type="button"
            name="csvFormatAmountSourceAdd"
            disabled={model.sources.length >= L.sourcesMax}
            onclick={addSource}
            aria-label={m.csv_format_add_aria({ label: m.csv_format_field_sources() })}
            class={smallButtonClass}
          >
            + {m.csv_format_add_row()}
          </button>
          {@render problemList('amount.sources')}
        </div>
      {:else}
        <label class={labelClass}>
          <span class={captionClass}>{m.csv_format_field_out_column()}</span>
          <input
            type="text"
            name="csvFormatAmountOut"
            autocomplete="off"
            inputmode={named ? undefined : 'numeric'}
            list={named ? COLUMN_OPTIONS_ID : undefined}
            bind:value={model.outColumn}
            class={inputClass}
          />
        </label>
        {@render problemList('amount.outColumn')}
        <label class={labelClass}>
          <span class={captionClass}>{m.csv_format_field_in_column()}</span>
          <input
            type="text"
            name="csvFormatAmountIn"
            autocomplete="off"
            inputmode={named ? undefined : 'numeric'}
            list={named ? COLUMN_OPTIONS_ID : undefined}
            bind:value={model.inColumn}
            class={inputClass}
          />
        </label>
        {@render problemList('amount.inColumn')}
        <label class={labelClass}>
          <span class={captionClass}>{m.csv_format_field_precedence()}</span>
          <select
            name="csvFormatAmountPrecedence"
            value={model.precedence}
            onchange={(e) => {
              model.precedence = e.currentTarget.value as FormModel['precedence'];
            }}
            class={selectClass}
          >
            <option value="exclusive">{m.csv_format_precedence_exclusive()}</option>
            <option value="outFirst">{m.csv_format_precedence_out_first()}</option>
          </select>
        </label>
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="csvFormatInOnlyWhenEnabled"
            bind:checked={model.inOnlyWhenEnabled}
          />
          {m.csv_format_field_in_only_when()}
        </label>
        {#if model.inOnlyWhenEnabled}
          <label class={labelClass}>
            <span class={captionClass}>{m.csv_format_field_in_only_when_column()}</span>
            <input
              type="text"
              name="csvFormatInOnlyWhenColumn"
              autocomplete="off"
              inputmode={named ? undefined : 'numeric'}
              list={named ? COLUMN_OPTIONS_ID : undefined}
              bind:value={model.inOnlyWhenColumn}
              class={inputClass}
            />
          </label>
          {@render problemList('amount.inOnlyWhen.column')}
          <ListField
            label={m.csv_format_field_keywords()}
            name="csvFormatInOnlyWhenKeyword"
            bind:values={model.containsAny}
            min={1}
            max={L.containsAnyMax}
            path="amount.inOnlyWhen.containsAny"
            {problemsAt}
            onedit={schedulePreview}
          />
        {/if}
      {/if}
      <label class={labelClass}>
        <span class={captionClass}>{m.csv_format_field_balance()}</span>
        <input
          type="text"
          name="csvFormatBalance"
          autocomplete="off"
          inputmode={named ? undefined : 'numeric'}
          list={named ? COLUMN_OPTIONS_ID : undefined}
          bind:value={model.balance}
          class={inputClass}
        />
      </label>
      {@render problemList('balance')}
    </fieldset>

    <fieldset class={fieldsetClass}>
      <legend class={legendClass}>{m.csv_format_section_memo()}</legend>
      {#each model.memoParts as part, i (i)}
        <div
          role="group"
          aria-label={m.csv_format_memo_part({ n: i + 1 })}
          class="space-y-2 border rounded p-3"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm font-medium">{m.csv_format_memo_part({ n: i + 1 })}</span>
            <button
              type="button"
              name="csvFormatMemoPartRemove"
              value={String(i)}
              onclick={() => removeMemoPart(i)}
              class="text-destructive hover:opacity-70 text-xs px-2 h-8"
            >
              {m.csv_format_remove_memo_part()}
            </button>
          </div>
          <label class={labelClass}>
            <span class={captionClass}>{m.csv_format_field_memo_column()}</span>
            <input
              type="text"
              name="csvFormatMemo-{i}-column"
              autocomplete="off"
              inputmode={named ? undefined : 'numeric'}
              list={named ? COLUMN_OPTIONS_ID : undefined}
              bind:value={part.column}
              class={inputClass}
            />
          </label>
          {@render problemList(`memo.parts[${i}].column`)}
          <ListField
            label={m.csv_format_field_memo_exclude()}
            name="csvFormatMemo-{i}-exclude"
            bind:values={part.exclude}
            min={0}
            max={L.excludeMax}
            path="memo.parts[{i}].exclude"
            {problemsAt}
            onedit={schedulePreview}
          />
          <label class={labelClass}>
            <span class={captionClass}>
              {m.csv_format_field_memo_template({ placeholder: '{value}' })}
            </span>
            <input
              type="text"
              name="csvFormatMemo-{i}-template"
              autocomplete="off"
              bind:value={part.template}
              class={inputClass}
            />
          </label>
          {@render problemList(`memo.parts[${i}].template`)}
        </div>
      {/each}
      <button
        type="button"
        name="csvFormatMemoPartAdd"
        disabled={model.memoParts.length >= L.memoPartsMax}
        onclick={addMemoPart}
        class={smallButtonClass}
      >
        + {m.csv_format_add_memo_part()}
      </button>
      {@render problemList('memo.parts')}
      <label class={labelClass}>
        <span class={captionClass}>{m.csv_format_field_separator()}</span>
        <input
          type="text"
          name="csvFormatMemoSeparator"
          autocomplete="off"
          bind:value={model.separator}
          class={inputClass}
        />
      </label>
      {@render problemList('memo.separator')}
    </fieldset>

    <fieldset class={fieldsetClass}>
      <legend class={legendClass}>{m.csv_format_section_sample()}</legend>
      <p class={captionClass}>{m.csv_format_sample_intro()}</p>
      <div id="csvFormatSample">
        <FilePicker accept=".csv,text/csv" onchange={onSampleChange} />
      </div>
      {#if sampleError !== ''}
        <p class="text-sm text-destructive">{sampleError}</p>
      {:else if sample !== null && !sample.ok}
        <p class="text-sm text-destructive">
          {m.csv_format_sample_decode_error({ encoding: ENCODING_LABEL[model.encoding] })}
        </p>
      {:else if sample?.ok}
        <div class="space-y-1">
          <span class={captionClass}>{m.csv_format_sample_rows({ count: SAMPLE_ROWS })}</span>
          <div class="overflow-x-auto border rounded">
            <table class="text-xs" data-testid="csv-format-sample">
              <thead>
                <tr>
                  {#each { length: sampleWidth } as _, c (c)}
                    <th
                      class="px-2 py-1 text-left font-mono text-muted-foreground whitespace-nowrap"
                    >
                      {m.csv_format_sample_column({ n: c })}
                    </th>
                  {/each}
                </tr>
              </thead>
              <tbody>
                {#each sample.head as row, r (r)}
                  <tr class="border-t">
                    {#each { length: sampleWidth } as _, c (c)}
                      <td class="px-2 py-1 whitespace-nowrap">{row[c] ?? ''}</td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      {/if}
      {#if preview.kind === 'blocked'}
        <p class={captionClass}>{m.csv_format_preview_blocked()}</p>
      {:else if preview.kind === 'error'}
        <p class="text-sm text-destructive" data-testid="csv-format-preview-error">
          {preview.message}
        </p>
      {:else if preview.kind === 'rows'}
        <div class="space-y-1">
          <span class={captionClass}>{m.csv_format_preview_title({ count: PREVIEW_ROWS })}</span>
          {#if preview.rows.length === 0}
            <p class={captionClass}>{m.csv_format_preview_empty()}</p>
          {:else}
            <div class="overflow-x-auto border rounded">
              <table class="text-xs" data-testid="csv-format-preview">
                <thead>
                  <tr class="text-left text-muted-foreground">
                    <th class="px-2 py-1">{m.csv_format_preview_date()}</th>
                    <th class="px-2 py-1">{m.csv_format_preview_description()}</th>
                    <th class="px-2 py-1 text-right">{m.csv_format_preview_amount()}</th>
                    <th class="px-2 py-1">{m.csv_format_preview_side()}</th>
                    <th class="px-2 py-1 text-right">{m.csv_format_preview_balance()}</th>
                    <th class="px-2 py-1">{m.csv_format_preview_memo()}</th>
                  </tr>
                </thead>
                <tbody>
                  {#each preview.rows as tx, r (r)}
                    <tr class="border-t">
                      <td class="px-2 py-1 whitespace-nowrap">{tx.date}</td>
                      <td class="px-2 py-1">{tx.description}</td>
                      <td class="px-2 py-1 text-right tabular-nums">{tx.amount}</td>
                      <td class="px-2 py-1 whitespace-nowrap">
                        {tx.side === 'debit'
                          ? m.csv_format_side_debit()
                          : m.csv_format_side_credit()}
                      </td>
                      <td class="px-2 py-1 text-right tabular-nums">{tx.balance ?? ''}</td>
                      <td class="px-2 py-1" data-column="memo">{tx.memo ?? ''}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </div>
      {/if}
    </fieldset>

    {#if problems.length > 0}
      <p class="text-sm text-destructive" role="status">
        {m.csv_format_problems_summary({ count: problems.length })}
      </p>
    {/if}
    {#if saveError !== ''}
      <p class="text-sm text-destructive" role="alert">{saveError}</p>
    {/if}
    <div class="flex flex-wrap items-center justify-end gap-3">
      <button
        type="button"
        name="csvFormatDiscard"
        onclick={() => ondiscard()}
        class="px-4 h-11 border rounded hover:bg-accent"
      >
        {m.csv_format_discard()}
      </button>
      <button
        type="submit"
        name="csvFormatSave"
        disabled={!validation.ok || saving}
        class="px-4 h-11 bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {saving ? m.common_saving() : m.csv_format_save()}
      </button>
    </div>
  </form>
</section>
