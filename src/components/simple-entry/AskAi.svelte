<script lang="ts">
  import { onDestroy } from 'svelte';
  import { LlmError, LlmTimeoutError, type LlmAdapter } from '../../domain/llm';
  import {
    buildSuggestRequest,
    SUGGEST_DESCRIPTION_MAX,
    suggestAccounts,
    suggestCandidates,
    type SuggestKind,
    type SuggestRequest,
  } from '../../domain/llm-suggest';
  import { shouldConfirmExternalSend } from '../../domain/send-confirm';
  import { createLlmAdapterWithConfig } from '../../lib/llm-adapter';
  import { getSetting, setSetting } from '../../lib/settings';
  import { describeDatabaseCause } from '../../lib/storage-error';
  import { analysis, type AnalysisJob, type AnalysisOutcome } from '../../stores/analysis.svelte';
  import { ledger } from '../../stores/ledger.svelte';
  import { m } from '../../paraglide/messages';
  import ConfirmDialog from '../ConfirmDialog.svelte';
  import { accountDescription } from './labels';

  interface Props {
    // 入力が変わったら、呼び出し側が作り直す。古い入力への答えはここで捨てられる
    query: string;
    kind: SuggestKind;
    onpick: (code: string) => void;
  }

  interface Prepared {
    readonly request: SuggestRequest;
    readonly adapter: LlmAdapter;
    // 端末内やブラウザの AI では、内容は外へ出ない
    readonly onDevice: boolean;
  }

  let { query, kind, onpick }: Props = $props();
  let working = $state(false);
  // 確認に出した内容と送信先を、そのまま送る
  let pending = $state.raw<Prepared | null>(null);
  let confirming = $state(false);
  let codes = $state.raw<string[] | null>(null);
  let error = $state('');
  let job: AnalysisJob | null = null;
  let closed = false;

  onDestroy(() => {
    closed = true;
    if (job !== null) {
      analysis.cancel();
    }
  });

  function accountName(code: string): string {
    return ledger.allAccounts.find((a) => a.code === code)?.name ?? code;
  }

  async function ask() {
    if (working || confirming) {
      return;
    }
    error = '';
    codes = null;
    working = true;
    try {
      // 開いた直後は科目がまだ届いていないことがある。空の一覧を候補にしない
      await ledger.whenAccountsReady();
      if (closed) {
        return;
      }
      const request = buildSuggestRequest(
        query,
        kind,
        suggestCandidates(ledger.selectableAccounts, kind, ledger.realEstateIncomeEnabled),
      );
      if (request === null) {
        error = m.suggest_too_long({ max: SUGGEST_DESCRIPTION_MAX });
        return;
      }
      const { adapter, config } = await createLlmAdapterWithConfig('classify');
      const skip = await getSetting('skipSuggestSendConfirm');
      if (closed) {
        return;
      }
      const onDevice = config.engine === 'apple-ai' || config.engine === 'chrome-ai';
      const prepared = Object.freeze({ request, adapter, onDevice });
      const target = { external: adapter.external, host: adapter.destinationHost };
      if (shouldConfirmExternalSend(target, skip)) {
        pending = prepared;
        confirming = true;
        return;
      }
      await send(prepared);
    } catch (e) {
      error = describeDatabaseCause(e) ?? m.suggest_error();
    } finally {
      working = false;
    }
  }

  async function confirm(dontAskAgain: boolean) {
    if (pending === null || !confirming || working) {
      return;
    }
    confirming = false;
    working = true;
    try {
      if (dontAskAgain) {
        await setSetting('skipSuggestSendConfirm', true);
      }
      await send(pending);
    } catch (e) {
      error = describeDatabaseCause(e) ?? m.suggest_error();
    } finally {
      working = false;
    }
  }

  async function send({ adapter, request, onDevice }: Prepared) {
    if (closed) {
      return;
    }
    const started = analysis.begin('suggest');
    if (started === null) {
      error = m.analysis_busy_other();
      return;
    }
    job = started;
    let outcome: AnalysisOutcome = 'cancelled';
    try {
      const answer = await suggestAccounts(adapter, request, started.controller.signal);
      if (!analysis.isCancelled(started)) {
        codes = answer;
        outcome = 'done';
      }
    } catch (e) {
      if (!analysis.isCancelled(started)) {
        outcome = 'failed';
        const timeout = onDevice ? m.suggest_timeout_on_device() : m.suggest_timeout();
        error = isTimeout(e) ? timeout : m.suggest_error();
      }
    } finally {
      job = null;
      analysis.finish(started, outcome);
    }
  }

  function isTimeout(e: unknown): boolean {
    return e instanceof LlmTimeoutError || (e instanceof LlmError && e.kind === 'occupied');
  }
</script>

<div class="space-y-2">
  <button
    type="button"
    disabled={working || analysis.busy}
    onclick={ask}
    class="rounded border bg-background px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
  >
    {working ? m.suggest_running() : m.suggest_button()}
  </button>
  <p class="text-xs text-muted-foreground">{m.suggest_hint()}</p>
  {#if analysis.busy && !working}
    <p class="text-xs text-muted-foreground">{m.analysis_busy_other()}</p>
  {/if}
  <div role="status" class="space-y-2">
    {#if codes?.length === 0}
      <p class="text-sm text-muted-foreground">{m.suggest_none()}</p>
    {:else if codes}
      <p class="text-sm font-medium">{m.suggest_results()}</p>
      <p class="text-xs text-muted-foreground">{m.suggest_results_hint()}</p>
    {/if}
  </div>
  {#if codes && codes.length > 0}
    <ul aria-label={m.suggest_results()} class="divide-y overflow-hidden rounded-lg border">
      {#each codes as code (code)}
        {const description = $derived(accountDescription(code))}
        <li>
          <button
            type="button"
            onclick={() => onpick(code)}
            class="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            <span class="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
              <span class="block text-sm font-medium text-foreground">
                {description?.description ?? accountName(code)}
              </span>
              {#if description}
                <span class="block text-xs text-muted-foreground">{description.examples}</span>
              {/if}
            </span>
            <span class="rounded border px-2 py-0.5 text-xs text-muted-foreground">
              {accountName(code)}
            </span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if error}
    <p class="text-sm text-destructive" role="alert">{error}</p>
  {/if}
</div>

<ConfirmDialog
  open={confirming}
  title={m.cloud_send_confirm_title()}
  description={m.suggest_confirm_desc({ host: pending?.adapter.destinationHost ?? '' })}
  proceedLabel={m.cloud_send_confirm_proceed()}
  dontAskLabel={m.cloud_send_confirm_dont_ask()}
  onconfirm={confirm}
  oncancel={() => (confirming = false)}
>
  {#snippet preview()}
    {#if pending}
      <div class="rounded border bg-muted/40 px-3 py-2 text-sm">
        <p class="text-xs text-muted-foreground">{m.suggest_confirm_text()}</p>
        <p class="whitespace-pre-wrap [overflow-wrap:anywhere]">{pending.request.description}</p>
        <p class="mt-1 text-xs text-muted-foreground">
          {pending.request.kind === 'expense' ? m.simple_kind_expense() : m.simple_kind_income()}
        </p>
      </div>
    {/if}
  {/snippet}
</ConfirmDialog>
