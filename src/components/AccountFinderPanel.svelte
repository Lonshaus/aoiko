<script lang="ts">
  import { tick } from 'svelte';
  import type { Account } from '../db/types';
  import { lookUpWord } from '../domain/item-search';
  import { wordById } from '../domain/simple-entry';
  import {
    DETAILED_ACCOUNTS,
    type AnswerId,
    type ItemWord,
    type ReasonId,
  } from '../tax-schema/2026/item-words';
  import { ledger } from '../stores/ledger.svelte';
  import ItemSearch from './ItemSearch.svelte';
  import { matchedWord, type SearchPick } from './item-search';
  import { descriptionLocale, noteLabel, reasonLabel } from './simple-entry/labels';
  import OutcomeQuestions from './simple-entry/OutcomeQuestions.svelte';
  import { m } from '../paraglide/messages';

  interface Props {
    accounts: readonly Account[];
    onchoose: (code: string) => void;
  }

  let { accounts, onchoose }: Props = $props();
  // 科目を選ぶ場面では入力方法を案内せず、行に使う科目を示す。引数は DETAILED_ACCOUNTS の順
  const DETAILED_TEXTS: Partial<Record<ReasonId, (names: readonly string[]) => string>> = {
    breakdown: ([repair = '', tax = '', insurance = '']) =>
      m.account_finder_breakdown({ repair, tax, insurance }),
    prepaidYears: ([current = '', prepaid = '']) =>
      m.account_finder_prepaid_years({ current, prepaid }),
    longTermDeposit: ([account = '']) => m.account_finder_long_term_deposit({ account }),
    badDebt: ([account = '']) => m.account_finder_bad_debt({ account }),
    taxExclusive: () => m.account_finder_tax_exclusive(),
  };
  let query = $state('');
  let word = $state<{ item: ItemWord; answers: AnswerId[] } | null>(null);
  let root = $state<HTMLElement | null>(null);

  const locale = descriptionLocale();
  const offered = $derived(new Set(accounts.map((a) => a.code)));
  const realEstate = $derived(accounts.some((a) => a.incomeType === 'realEstate'));
  const lookup = $derived(word ? lookUpWord(word.item, word.answers) : null);

  function accountName(code: string): string {
    return ledger.allAccounts.find((a) => a.code === code)?.name ?? code;
  }

  async function focus(selector: string) {
    await tick();
    root?.querySelector<HTMLElement>(selector)?.focus();
  }

  function pick(chosen: SearchPick) {
    if (chosen.type === 'account') {
      onchoose(chosen.code);
      return;
    }
    const item = chosen.type === 'word' ? wordById(chosen.id) : undefined;
    if (!item) {
      return;
    }
    const { asked, outcome } = lookUpWord(item, []);
    // 尋ねることが無く科目が 1 つに決まる語は、そのまま選ぶ
    if (
      asked.length === 0 &&
      outcome &&
      'account' in outcome &&
      !outcome.asset &&
      offered.has(outcome.account)
    ) {
      onchoose(outcome.account);
      return;
    }
    word = { item, answers: [] };
    void focus('h3');
  }

  function back() {
    word = null;
    void focus('input[type="search"]');
  }
</script>

{#snippet choice(code: string)}
  {#if offered.has(code)}
    <button
      type="button"
      onclick={() => onchoose(code)}
      class="block w-full rounded border bg-background px-3 py-2 text-left text-sm hover:bg-accent"
    >
      {m.account_finder_choose({ account: accountName(code) })}
    </button>
  {:else}
    <p class="text-sm text-muted-foreground">
      {m.account_finder_not_offered({ account: accountName(code) })}
    </p>
  {/if}
{/snippet}

<div bind:this={root} class="space-y-3 [overflow-wrap:anywhere]">
  {#if word && lookup}
    <h3 tabindex="-1" class="text-sm font-semibold">{matchedWord(word.item, query, locale)}</h3>
    <OutcomeQuestions
      asked={lookup.asked}
      name="accountFinderQuestion"
      onanswer={(answers) => {
        if (word) {
          word.answers = answers as AnswerId[];
        }
      }}
    />
    {#if lookup.outcome}
      {const outcome = $derived(lookup.outcome)}
      <div class="space-y-2" role="status">
        {#if 'account' in outcome}
          {#if outcome.asset}
            <p class="text-sm">
              {m.account_finder_asset({
                asset: accountName(outcome.account),
                below: accountName(outcome.asset.below),
              })}
            </p>
          {/if}
          {#if outcome.note}
            <p class="text-sm text-muted-foreground">{noteLabel(outcome.note)}</p>
          {/if}
          {@render choice(outcome.account)}
          {#if outcome.asset}
            {@render choice(outcome.asset.below)}
          {/if}
        {:else if 'refundOf' in outcome}
          <p class="text-sm">
            {m.account_finder_refund({ account: accountName(outcome.refundOf) })}
          </p>
        {:else if 'ownUse' in outcome}
          <p class="text-sm">{m.account_finder_own_use()}</p>
        {:else if 'amounts' in outcome}
          <p class="text-sm">
            {m.account_finder_amounts({
              principal: accountName(outcome.principal),
              interest: accountName(outcome.interest),
            })}
          </p>
        {:else if 'goto' in outcome && DETAILED_TEXTS[outcome.reason]}
          {const codes = $derived(DETAILED_ACCOUNTS[outcome.reason] ?? [])}
          <p class="text-sm">{DETAILED_TEXTS[outcome.reason]?.(codes.map(accountName))}</p>
          {#each codes as code (code)}
            {@render choice(code)}
          {/each}
        {:else}
          <p class="text-sm">
            {reasonLabel('noEntry' in outcome ? outcome.noEntry : outcome.reason)}
          </p>
        {/if}
      </div>
    {/if}
    <button type="button" onclick={back} class="py-1 text-sm underline text-muted-foreground">
      {m.simple_search_again()}
    </button>
  {:else}
    <ItemSearch
      name="accountFinderSearch"
      bind:query
      {accounts}
      chart={ledger.allAccounts}
      {realEstate}
      onpick={pick}
    />
  {/if}
</div>
