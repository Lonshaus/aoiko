<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { hasUnsavedChanges, link } from '../router.svelte';
  import { m } from '../paraglide/messages';
  import { csvFormats } from '../stores/csv-formats.svelte';
  import { ledger } from '../stores/ledger.svelte';
  import { updateCard } from '../stores/update-card.svelte';
  import { analysisToastStack } from '../stores/analysis-toast.svelte';
  import { BUILTIN_DEFINITIONS } from '../parsers';
  import { BUILTIN_PREFIX, MAX_CSV_FORMATS } from '../parsers/_declarative/record';
  import type { ResolvedFormat, UnusableRow } from '../parsers/_declarative/resolve';
  import type { ParserDefinition } from '../parsers/_declarative/types';
  import { todayISO } from '../lib/date';
  import { formatBytesOverLimit } from '../lib/file-limit';
  import { saveTextFile } from '../lib/save-file';
  import { describeStorageError } from '../lib/storage-error';
  import { loadSkeleton, type Skeleton } from '../lib/confusables';
  import FilePicker from '../components/FilePicker.svelte';
  import CsvFormatForm from '../components/csv-format/CsvFormatForm.svelte';
  import CsvFormatConfirmDialog from '../components/csv-format/CsvFormatConfirmDialog.svelte';
  import CsvFormatImportDialog from '../components/csv-format/CsvFormatImportDialog.svelte';
  import { invalidEntryText } from '../components/csv-format/problem-field-label';
  import {
    CsvFormatInvalidError,
    CsvFormatLimitError,
    CsvFormatNotFoundError,
    createCustomFormat,
    deleteFormat,
    duplicateFormat,
    importFormats,
    listExportEntries,
    loadStoredDefinition,
    restoreBuiltin,
    saveEditedBuiltin,
    updateFormat,
    withCopySuffix,
  } from '../domain/csv-formats';
  import {
    CSV_FORMATS_FILE_MAX_BYTES,
    CSV_FORMATS_FILE_MAX_ENTRIES,
    buildCsvFormatsFile,
    collidesWithBuiltin,
    markDuplicateNames,
    readCsvFormatsFile,
    type CsvFormatsFileProblem,
  } from '../domain/csv-formats-file';

  type Editing =
    | { kind: 'new'; initial: ParserDefinition | null }
    | { kind: 'builtin'; name: string; initial: ParserDefinition }
    | {
        kind: 'record';
        recordId: string;
        custom: boolean;
        builtinName: string | null;
        initial: ParserDefinition;
      };

  interface PendingConfirm {
    title: string;
    description: string;
    proceedLabel: string;
    run: () => Promise<void>;
    // 編集画面についての確認はその編集画面と一緒に閉じる。
    editor?: Editing | null;
  }

  let ready = $state(false);
  let editing = $state.raw<Editing | null>(null);
  let newBase = $state('');
  let notice = $state('');
  let error = $state('');
  let pendingConfirm = $state.raw<PendingConfirm | null>(null);
  let pendingImport = $state.raw<ParserDefinition[] | null>(null);
  let keptWhileOff = $state(false);
  let orphaned = $state(false);
  let skeleton = $state.raw<Skeleton | null>(null);
  let listScrollY = 0;
  // 画面を離れた後に終わった読み込みや保存で、移った先の画面を動かさない。
  let destroyed = false;
  // 行やファイルの読み込みは後から終わることがあるため、最後の操作のぶんだけを有効にする。
  let openRequest = 0;
  // 解析の通知があるときの高さは下端の余白と safe area を含むので、足すのは間隔だけでよい。
  const messageBottom = $derived.by(() => {
    if (analysisToastStack.offset > 0) {
      return `${analysisToastStack.offset + 8}px`;
    }
    const lift = updateCard.offset > 0 ? updateCard.offset + 8 : 0;
    return `calc(1rem + env(safe-area-inset-bottom) + ${lift}px)`;
  });

  const builtinFormats = $derived(
    csvFormats.available.filter(
      (f) => f.origin !== 'custom' && BUILTIN_DEFINITIONS.has(f.parser.name),
    ),
  );
  const customFormats = $derived(csvFormats.available.filter((f) => f.origin === 'custom'));
  // 名前の重なりは、設定がオフでも保存済みの形式で確かめる。
  // 組み込みの元の名前と、編集後の名前の両方を「組み込みの名前」とみなす。
  const builtinDisplayNames = $derived([
    ...new Set([
      ...[...BUILTIN_DEFINITIONS.values()].map((d) => d.displayName),
      ...csvFormats.stored.filter((f) => f.origin !== 'custom').map((f) => f.parser.displayName),
    ]),
  ]);
  const storedCustom = $derived(csvFormats.stored.filter((f) => f.origin === 'custom'));
  const otherCustomNames = $derived(
    storedCustom
      .filter((f) => editing?.kind !== 'record' || f.recordId !== editing.recordId)
      .map((f) => f.parser.displayName),
  );
  const importDuplicates = $derived(
    markDuplicateNames(
      (pendingImport ?? []).map((d) => d.displayName),
      storedCustom.map((f) => f.parser.displayName),
      skeleton,
    ),
  );
  const importEntries = $derived(
    (pendingImport ?? []).map((d, i) => ({
      displayName: d.displayName,
      accountCode: d.accountCode,
      accountName: ledger.allAccounts.find((a) => a.code === d.accountCode)?.name ?? null,
      encoding: d.encoding,
      collides: collidesWithBuiltin(d.displayName, builtinDisplayNames, skeleton),
      duplicates: importDuplicates[i] ?? false,
    })),
  );

  onMount(() => {
    // 似た形の文字の対応表が読めなくても画面は使えるようにし、名前の比べ方だけ従来どおりにする。
    const skeletonLoaded = loadSkeleton().then(
      (s) => {
        skeleton = s;
      },
      () => {},
    );
    void Promise.all([csvFormats.whenReady(), skeletonLoaded]).then(() => {
      ready = true;
    });
    let wasEnabled = csvFormats.enabled;
    const unsubscribe = csvFormats.onChange(() => {
      if (csvFormats.enabled !== wasEnabled) {
        wasEnabled = csvFormats.enabled;
        openRequest += 1;
        clearMessages();
      }
      if (csvFormats.enabled) {
        keptWhileOff = false;
      } else if (editing !== null && hasUnsavedChanges()) {
        keptWhileOff = true;
      }
    });
    return () => {
      destroyed = true;
      unsubscribe();
    };
  });

  async function showEditor(next: Editing): Promise<void> {
    if (editing !== null) {
      return;
    }
    listScrollY = window.scrollY;
    editing = next;
    await tick();
    if (!destroyed) {
      window.scrollTo(0, 0);
    }
  }

  async function closeEditor(): Promise<void> {
    if (destroyed || editing === null) {
      return;
    }
    if (pendingConfirm?.editor === editing) {
      pendingConfirm = null;
    }
    editing = null;
    keptWhileOff = false;
    orphaned = false;
    await tick();
    if (!destroyed && editing === null) {
      window.scrollTo(0, listScrollY);
    }
  }
  // 保存を待つ間に破棄や切り替えがあると、保存を始めた編集画面はもう無い。別の編集画面には触れない。
  function finishSave(target: Editing | null, done: string): void {
    if (destroyed || (editing !== null && editing !== target)) {
      return;
    }
    void closeEditor();
    clearMessages();
    notice = done;
  }

  function clearMessages() {
    notice = '';
    error = '';
  }

  function describeError(e: unknown): string {
    if (e instanceof CsvFormatLimitError) {
      return m.csv_formats_limit_error({ max: MAX_CSV_FORMATS });
    }
    if (e instanceof CsvFormatNotFoundError) {
      return m.csv_formats_not_found_error();
    }
    if (e instanceof CsvFormatInvalidError) {
      return m.csv_formats_invalid_error();
    }
    return m.csv_formats_action_error({ message: describeStorageError(e) });
  }

  async function run(action: () => Promise<unknown>, done: string): Promise<void> {
    clearMessages();
    try {
      await action();
      notice = done;
    } catch (e) {
      error = describeError(e);
    }
  }

  function openNew() {
    clearMessages();
    openRequest += 1;
    const base = newBase === '' ? undefined : BUILTIN_DEFINITIONS.get(newBase);
    void showEditor({
      kind: 'new',
      initial: base
        ? { ...base, displayName: withCopySuffix(base.displayName, m.csv_formats_copy_suffix()) }
        : null,
    });
  }

  async function openEdit(format: ResolvedFormat) {
    clearMessages();
    const request = ++openRequest;
    const builtin =
      format.origin === 'custom' ? undefined : BUILTIN_DEFINITIONS.get(format.parser.name);
    // 組み込みの形式も行を読む。書き込み中の保存や別のタブの保存を、元の定義で上書きしないため。
    const recordId = builtin ? `${BUILTIN_PREFIX}${format.parser.name}` : format.recordId;
    if (recordId === null) {
      return;
    }
    // 待つ間に別の形式を開いたり画面を離れたりした読み込みは、結果も失敗の文も捨てる。
    const isStale = () => destroyed || request !== openRequest || editing !== null;
    let initial: ParserDefinition | null;
    try {
      initial = await loadStoredDefinition(recordId);
    } catch (e) {
      // 保存済みの行があるかもしれないので、組み込みの定義は開かない。
      if (!isStale()) {
        error = describeError(e);
      }
      return;
    }
    if (isStale()) {
      return;
    }
    if (initial !== null) {
      void showEditor({
        kind: 'record',
        recordId,
        custom: format.origin === 'custom',
        builtinName: builtin ? format.parser.name : null,
        initial,
      });
    } else if (builtin) {
      void showEditor({ kind: 'builtin', name: format.parser.name, initial: builtin });
    } else {
      error = m.csv_formats_not_found_error();
    }
  }
  // 失敗の文は保存を始めた編集画面に返す。破棄して一覧に戻っていれば一覧に出し、別の編集画面には出さない。
  function reportFailure(target: Editing | null, e: unknown): string | null {
    if (editing === target) {
      return describeError(e);
    }
    if (!destroyed && editing === null) {
      clearMessages();
      error = describeError(e);
    }
    return null;
  }

  async function save(definition: ParserDefinition): Promise<string | null> {
    const target = editing;
    if (target === null) {
      return null;
    }
    let done = m.csv_formats_saved();
    try {
      if (target.kind === 'new') {
        await createCustomFormat(definition);
      } else if (target.kind === 'builtin') {
        await saveEditedBuiltin(target.name, definition);
      } else {
        try {
          await updateFormat(target.recordId, definition);
        } catch (e) {
          if (!(e instanceof CsvFormatNotFoundError)) {
            throw e;
          }
          if (target.builtinName === null) {
            if (editing !== target) {
              return reportFailure(target, e);
            }
            orphaned = true;
            return null;
          }
          await saveEditedBuiltin(target.builtinName, definition);
          done = m.csv_formats_restored_elsewhere_saved();
        }
      }
    } catch (e) {
      return reportFailure(target, e);
    }
    // 保存した行が一覧に無いまま閉じると、ページが短くて元の位置まで戻れない。
    await csvFormats.refresh();
    finishSave(target, done);
    return null;
  }

  async function saveAsNew(definition: ParserDefinition): Promise<string | null> {
    const target = editing;
    try {
      await createCustomFormat(definition);
    } catch (e) {
      return reportFailure(target, e);
    }
    await csvFormats.refresh();
    finishSave(target, m.csv_formats_saved());
    return null;
  }

  function discard() {
    if (!hasUnsavedChanges()) {
      void closeEditor();
      return;
    }
    pendingConfirm = {
      title: m.csv_format_discard_title(),
      description: m.csv_format_discard_desc(),
      proceedLabel: m.csv_format_discard_confirm(),
      run: closeEditor,
      editor: editing,
    };
  }
  // ダイアログの後ろで編集画面が開かないよう、出すときに読み込み中の行を捨てる。
  function askRestore(format: ResolvedFormat) {
    openRequest += 1;
    pendingConfirm = {
      title: m.csv_formats_restore_title(),
      description: m.csv_formats_restore_desc({ name: format.parser.displayName }),
      proceedLabel: m.csv_formats_restore_confirm(),
      run: () => run(() => restoreBuiltin(format.parser.name), m.csv_formats_restored()),
    };
  }

  function askDelete(format: ResolvedFormat, recordId: string) {
    openRequest += 1;
    pendingConfirm = {
      title: m.csv_formats_delete_title(),
      description: m.csv_formats_delete_desc({ name: format.parser.displayName }),
      proceedLabel: m.csv_formats_delete_confirm(),
      run: () => run(() => deleteFormat(recordId), m.csv_formats_deleted()),
    };
  }

  function askDeleteUnusable(row: UnusableRow) {
    openRequest += 1;
    pendingConfirm = {
      title: m.csv_formats_delete_title(),
      description: m.csv_formats_delete_desc({
        name: row.name ?? m.csv_formats_unusable_unnamed(),
      }),
      proceedLabel: m.csv_formats_delete_confirm(),
      run: () => run(() => deleteFormat(row.id), m.csv_formats_deleted()),
    };
  }

  function confirmPending() {
    const pending = pendingConfirm;
    pendingConfirm = null;
    void pending?.run();
  }

  function duplicate(recordId: string) {
    void run(
      () => duplicateFormat(recordId, m.csv_formats_copy_suffix()),
      m.csv_formats_duplicated(),
    );
  }

  async function exportFormats(recordId?: string) {
    clearMessages();
    try {
      const entries = await listExportEntries(recordId);
      if (entries.length === 0) {
        error = m.csv_formats_export_empty();
        return;
      }
      await saveTextFile(
        buildCsvFormatsFile(entries),
        `aoiko-csv-formats-${todayISO()}.json`,
        'application/json',
      );
    } catch (e) {
      error = describeError(e);
    }
  }

  function importProblemText(problem: CsvFormatsFileProblem): string {
    switch (problem.code) {
      case 'too_large':
        return m.csv_formats_import_too_large(
          formatBytesOverLimit(problem.size, CSV_FORMATS_FILE_MAX_BYTES),
        );
      case 'unreadable':
        return m.csv_formats_import_unreadable();
      case 'invalid_json':
        return m.csv_formats_import_invalid_json();
      case 'wrong_version':
        return m.csv_formats_import_wrong_version();
      case 'entry_count':
        return m.csv_formats_import_entry_count({ max: CSV_FORMATS_FILE_MAX_ENTRIES });
      case 'newer_entry_version':
        return m.csv_formats_import_newer_entry({ index: problem.index + 1 });
      case 'invalid_entry':
        return invalidEntryText(problem.index + 1, problem.problems[0]);
      default:
        return m.csv_formats_import_wrong_file();
    }
  }

  async function onImportFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    clearMessages();
    if (!file) {
      return;
    }
    const request = ++openRequest;
    const result = await readCsvFormatsFile(file);
    if (destroyed || request !== openRequest) {
      return;
    }
    if (!result.ok) {
      error = importProblemText(result.problem);
      return;
    }
    pendingImport = result.definitions;
  }

  function confirmImport() {
    const definitions = pendingImport;
    pendingImport = null;
    if (definitions === null) {
      return;
    }
    void run(
      () => importFormats(definitions),
      m.csv_formats_imported({ count: definitions.length }),
    );
  }

  const rowClass =
    'flex flex-wrap gap-3 items-center border rounded px-3 py-2 bg-background text-sm';
  const actionClass = 'px-3 py-1 border rounded hover:bg-accent text-xs';
  const dangerClass =
    'px-3 py-1 border rounded text-xs text-muted-foreground hover:text-destructive [@media_screen_and_(prefers-color-scheme:dark)]:hover:text-red-300';
  const sectionClass = 'space-y-4 border rounded-lg p-6 bg-card text-card-foreground';
  // dark: は OS の配色の設定に追従しないため、メディアクエリで指定する。
  const noticeColor =
    'text-emerald-700 [@media_screen_and_(prefers-color-scheme:dark)]:text-emerald-400';
  const errorColor =
    'text-destructive [@media_screen_and_(prefers-color-scheme:dark)]:text-red-300';
</script>

<div class="space-y-6">
  <h2 class="text-2xl font-bold">{m.csv_formats_title()}</h2>
  {#if ready && !csvFormats.enabled && !keptWhileOff}
    {#if notice !== ''}
      <p class="text-sm {noticeColor}" role="status">{notice}</p>
    {/if}
    <section class={sectionClass} id="csvFormatsDisabled">
      <p class="text-sm">{m.csv_formats_disabled_notice()}</p>
      <a href="/settings" {@attach link} class="text-sm underline">{m.csv_formats_go_settings()}</a>
    </section>
  {:else if ready && editing !== null}
    {#if keptWhileOff}
      <p class="text-sm text-muted-foreground" role="status" id="csvFormatsKeptWhileOff">
        {m.csv_formats_kept_while_off()}
      </p>
    {/if}
    {#if orphaned}
      <section class={sectionClass} id="csvFormatOrphaned">
        <p class="text-sm" role="status">{m.csv_formats_deleted_elsewhere()}</p>
      </section>
    {/if}
    {#key editing}
      <CsvFormatForm
        initial={editing.initial}
        editing={editing.kind !== 'new'}
        custom={editing.kind === 'new' || (editing.kind === 'record' && editing.custom)}
        {builtinDisplayNames}
        {otherCustomNames}
        {skeleton}
        onsave={save}
        onsaveasnew={orphaned ? saveAsNew : undefined}
        ondiscard={discard}
      />
    {/key}
  {:else if ready}
    <p class="text-sm text-muted-foreground">{m.csv_formats_intro()}</p>

    <section class={sectionClass}>
      <h3 class="text-lg font-semibold">{m.csv_formats_new_heading()}</h3>
      <div class="flex flex-wrap gap-3 items-end">
        <div class="flex-1 min-w-48 space-y-1">
          <label for="csvFormatNewBase" class="block text-xs text-muted-foreground">
            {m.csv_formats_new_base()}
          </label>
          <select
            id="csvFormatNewBase"
            name="csvFormatNewBase"
            value={newBase}
            onchange={(e) => {
              newBase = e.currentTarget.value;
            }}
            class="w-full px-3 h-11 bg-background border rounded text-foreground"
          >
            <option value="">{m.csv_formats_new_blank()}</option>
            {#each builtinFormats as f (f.parser.name)}
              <option value={f.parser.name}>
                {BUILTIN_DEFINITIONS.get(f.parser.name)?.displayName ?? f.parser.displayName}
              </option>
            {/each}
          </select>
        </div>
        <button
          type="button"
          name="csvFormatNew"
          onclick={openNew}
          class="px-4 h-11 bg-primary text-primary-foreground rounded hover:opacity-90"
        >
          {m.csv_formats_action_new()}
        </button>
      </div>
    </section>

    <section class={sectionClass}>
      <h3 class="text-lg font-semibold">{m.csv_formats_builtin_heading()}</h3>
      <ul class="space-y-1" id="csvFormatBuiltinList">
        {#each builtinFormats as f (f.parser.name)}
          <li id="csvFormatRow-{f.parser.name}" class={rowClass}>
            <span class="flex-1 min-w-32 break-all">{f.parser.displayName}</span>
            {#if f.origin === 'edited'}
              <span
                class="text-xs rounded border border-primary/40 px-2 py-0.5 text-primary"
                data-badge="edited"
              >
                {m.csv_formats_badge_edited()}
              </span>
            {/if}
            <span class="font-mono text-xs text-muted-foreground">{f.parser.accountCode}</span>
            <div class="ml-auto flex flex-wrap gap-2">
              <button
                type="button"
                name="csvFormatEdit"
                value={f.parser.name}
                onclick={() => openEdit(f)}
                class={actionClass}
              >
                {m.csv_formats_action_edit()}
              </button>
              {#if f.origin === 'edited' && f.recordId !== null}
                {const recordId = $derived(f.recordId)}
                <button
                  type="button"
                  name="csvFormatExport"
                  value={f.parser.name}
                  onclick={() => exportFormats(recordId)}
                  class={actionClass}
                >
                  {m.csv_formats_action_export_one()}
                </button>
                <button
                  type="button"
                  name="csvFormatRestore"
                  value={f.parser.name}
                  onclick={() => askRestore(f)}
                  class={dangerClass}
                >
                  {m.csv_formats_action_restore()}
                </button>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    </section>

    <section class={sectionClass}>
      <h3 class="text-lg font-semibold">{m.csv_formats_custom_heading()}</h3>
      {#if customFormats.length === 0}
        <p class="text-sm text-muted-foreground">{m.csv_formats_custom_empty()}</p>
      {:else}
        <ul class="space-y-1" id="csvFormatCustomList">
          {#each customFormats as f (f.parser.name)}
            {#if f.recordId !== null}
              {const recordId = $derived(f.recordId)}
              <li id="csvFormatRow-{f.parser.name}" class={rowClass}>
                <span class="flex-1 min-w-32 break-all">{f.parser.displayName}</span>
                <span class="font-mono text-xs text-muted-foreground">
                  {f.parser.accountCode}
                </span>
                <div class="ml-auto flex flex-wrap gap-2">
                  <button
                    type="button"
                    name="csvFormatEdit"
                    value={f.parser.name}
                    onclick={() => openEdit(f)}
                    class={actionClass}
                  >
                    {m.csv_formats_action_edit()}
                  </button>
                  <button
                    type="button"
                    name="csvFormatDuplicate"
                    value={f.parser.name}
                    onclick={() => duplicate(recordId)}
                    class={actionClass}
                  >
                    {m.csv_formats_action_duplicate()}
                  </button>
                  <button
                    type="button"
                    name="csvFormatExport"
                    value={f.parser.name}
                    onclick={() => exportFormats(recordId)}
                    class={actionClass}
                  >
                    {m.csv_formats_action_export_one()}
                  </button>
                  <button
                    type="button"
                    name="csvFormatDelete"
                    value={f.parser.name}
                    onclick={() => askDelete(f, recordId)}
                    class={dangerClass}
                  >
                    {m.csv_formats_action_delete()}
                  </button>
                </div>
              </li>
            {/if}
          {/each}
        </ul>
      {/if}
    </section>

    {#if csvFormats.unusable.length > 0}
      <section class={sectionClass} id="csvFormatUnusable">
        <h3 class="text-lg font-semibold">{m.csv_formats_unusable_heading()}</h3>
        <p class="text-sm">
          {m.csv_formats_unusable_notice({
            count: csvFormats.unusable.length,
            max: MAX_CSV_FORMATS,
          })}
        </p>
        <ul class="space-y-1" id="csvFormatUnusableList">
          {#each csvFormats.unusable as u (u.id)}
            <li class={rowClass}>
              <span class="flex-1 min-w-32 break-all">
                {u.name ?? m.csv_formats_unusable_unnamed()}
              </span>
              <button
                type="button"
                name="csvFormatUnusableDelete"
                value={String(u.id)}
                onclick={() => askDeleteUnusable(u)}
                class="{dangerClass} ml-auto"
              >
                {m.csv_formats_action_delete()}
              </button>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section class={sectionClass}>
      <h3 class="text-lg font-semibold">{m.csv_formats_file_heading()}</h3>
      <p class="text-xs text-muted-foreground">{m.csv_formats_file_hint()}</p>
      <div class="flex flex-wrap gap-3 items-center">
        <button
          type="button"
          name="csvFormatExportAll"
          onclick={() => exportFormats()}
          class="px-4 h-11 border rounded hover:bg-accent text-sm"
        >
          {m.csv_formats_export_all()}
        </button>
        <div id="csvFormatImport" class="flex items-center gap-2 text-sm">
          <span>{m.csv_formats_import_label()}</span>
          <FilePicker accept=".json,application/json" onchange={onImportFile} />
        </div>
      </div>
    </section>
    <!-- 結果の文に隠れた部品も上へ送れるよう、文の有無にかかわらず末尾に文の高さぶんを空ける。 -->
    <div aria-hidden="true" class="mb-0 h-[74px]"></div>
    <!-- 文の出し入れでページの高さが変わらないよう、高さ 0 の基点を画面の下端に貼り付けて上へ重ねる。 -->
    <div class="sticky h-0" style="bottom: {messageBottom}">
      {#if notice !== '' || error !== ''}
        <div
          id="csvFormatMessages"
          class="absolute inset-x-0 bottom-0 space-y-1 border rounded bg-card px-3 py-2 text-sm shadow-sm"
        >
          {#if notice !== ''}
            <p class={noticeColor} role="status">{notice}</p>
          {/if}
          {#if error !== ''}
            <p class={errorColor} role="alert">{error}</p>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>

<CsvFormatConfirmDialog
  open={pendingConfirm !== null}
  title={pendingConfirm?.title ?? ''}
  description={pendingConfirm?.description ?? ''}
  proceedLabel={pendingConfirm?.proceedLabel ?? ''}
  onconfirm={confirmPending}
  oncancel={() => {
    pendingConfirm = null;
  }}
/>
<CsvFormatImportDialog
  open={pendingImport !== null}
  entries={importEntries}
  onconfirm={confirmImport}
  oncancel={() => {
    pendingImport = null;
  }}
/>
