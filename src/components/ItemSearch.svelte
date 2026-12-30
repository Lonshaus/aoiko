<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Account } from '../db/types';
  import { groupByCategory } from '../domain/account-groups';
  import { searchItems } from '../domain/item-search';
  import type { DescriptionLocale } from '../tax-schema/2026/account-descriptions';
  import { ITEM_WORDS, type ItemWord } from '../tax-schema/2026/item-words';
  import {
    listedAccounts,
    matchedWord,
    outcomeAccounts,
    type ExtraResult,
    type SearchPick,
  } from './item-search';
  import { accountDescription, descriptionLocale } from './simple-entry/labels';
  import { m } from '../paraglide/messages';

  interface Props {
    name: string;
    // 省くと、accounts の区分を問わず支出と収入の両方を探す
    kind?: ItemWord['kind'];
    query: string;
    // 一覧に出す科目
    accounts: readonly Account[];
    // 科目名を引くための全科目
    chart: readonly Account[];
    realEstate: boolean;
    extras?: readonly ExtraResult[];
    // 一覧の先頭に出す、利用者が登録した項目
    own?: readonly ExtraResult[];
    // 一覧を開くボタンの横に足すもの
    actions?: Snippet;
    // 支出の一覧の末尾に、私用の支払いを出す
    privateOption?: boolean;
    onpick: (pick: SearchPick) => void;
    onquery?: (query: string) => void;
    // 候補が無いときに下へ足すもの
    noResult?: Snippet<[string]>;
  }

  let {
    name,
    kind,
    query = $bindable(),
    accounts,
    chart,
    realEstate,
    extras = [],
    own = [],
    actions,
    privateOption = false,
    onpick,
    onquery,
    noResult,
  }: Props = $props();
  let listOpen = $state(false);
  // 登録した項目は何百件にもなるので、候補の中でもそこだけ高さを抑える
  const ownExtras = $derived(extras.filter((e) => e.source === 'frequent'));
  const otherExtras = $derived(extras.filter((e) => e.source !== 'frequent'));

  const locale: DescriptionLocale = descriptionLocale();
  const words = new Map(ITEM_WORDS.map((item) => [item.id, item]));
  const results = $derived(
    searchItems(query, { locale, realEstate, ...(kind === undefined ? { accounts } : { kind }) }),
  );
  const offered = $derived(new Set(accounts.map((a) => a.code)));
  const groups = $derived(
    kind === undefined
      ? groupByCategory(accounts).map((g) => ({ key: g.category, ...g }))
      : listedAccounts(accounts, kind, realEstate).map(({ type, items }) => ({
          key: type,
          label:
            type === 'business'
              ? m.journal_form_income_type_business()
              : m.journal_form_income_type_real_estate(),
          items,
        })),
  );
  const placeholder = $derived.by(() => {
    if (kind === undefined) {
      return m.account_finder_placeholder();
    }
    return kind === 'expense'
      ? m.simple_search_placeholder()
      : m.simple_search_placeholder_income();
  });

  function chipsOf(item: ItemWord): string[] {
    const codes = outcomeAccounts(item.result);
    return (kind === undefined ? codes.filter((c) => offered.has(c)) : codes).slice(0, 3);
  }

  function accountName(code: string): string {
    return chart.find((a) => a.code === code)?.name ?? code;
  }
  function examplesOf(item: ItemWord, title: string): string {
    const others = item.words[locale].filter((w) => w !== title);
    if (others.length > 0) {
      return others.join(locale === 'en' ? ', ' : '、');
    }
    const code = outcomeAccounts(item.result)[0];
    return code === undefined ? '' : (accountDescription(code)?.examples ?? '');
  }
</script>

{#snippet option(
  pick: SearchPick,
  title: string,
  detail: string,
  codes: readonly string[],
  source: string,
)}
  <li>
    <button
      type="button"
      onclick={() => onpick(pick)}
      class="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <span class="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
        <span class="block text-sm font-medium text-foreground">{title}</span>
        {#if detail}
          <span class="block text-xs text-muted-foreground">{detail}</span>
        {/if}
        {#if source}
          <span class="block text-xs text-muted-foreground">{source}</span>
        {/if}
      </span>
      <span class="flex min-w-0 flex-wrap justify-end gap-1">
        {#each codes as code (code)}
          <span class="rounded border px-2 py-0.5 text-xs text-muted-foreground">
            {accountName(code)}
          </span>
        {/each}
      </span>
    </button>
  </li>
{/snippet}

{#snippet extraOption(extra: ExtraResult)}
  {@render option(
    { type: 'extra', key: extra.key },
    extra.label,
    accountDescription(extra.code)?.description ?? '',
    [extra.code],
    extra.source === 'frequent' ? m.simple_source_frequent() : m.simple_source_history(),
  )}
{/snippet}

<div class="space-y-2">
  <label class="block">
    <span class="text-xs text-muted-foreground">{m.simple_search_label()}</span>
    <input
      type="search"
      {name}
      autocomplete="off"
      value={query}
      oninput={(e) => {
        query = e.currentTarget.value;
        onquery?.(query);
      }}
      onkeydown={(e) => {
        // 検索欄の Enter で、置かれた先のフォームを送らない
        if (e.key === 'Enter') {
          e.preventDefault();
        }
      }}
      {placeholder}
      class="mt-1 h-11 w-full px-3 bg-background border rounded text-foreground"
    />
  </label>

  {#if extras.length > 0 || results.length > 0}
    <ul aria-label={m.simple_search_results()} class="divide-y overflow-hidden rounded-lg border">
      {#if ownExtras.length > 0}
        <li>
          <ul class="max-h-64 divide-y overflow-y-auto">
            {#each ownExtras as extra (extra.key)}
              {@render extraOption(extra)}
            {/each}
          </ul>
        </li>
      {/if}
      {#each otherExtras as extra (extra.key)}
        {@render extraOption(extra)}
      {/each}
      {#each results as result (result.type === 'word' ? result.item.id : result.code)}
        {#if result.type === 'word'}
          {const item = $derived(words.get(result.item.id) ?? result.item)}
          {const title = $derived(matchedWord(item, query, locale))}
          {@render option(
            { type: 'word', id: item.id },
            title,
            examplesOf(item, title),
            chipsOf(item),
            m.simple_source_word(),
          )}
        {:else}
          {const description = $derived(accountDescription(result.code))}
          {@render option(
            { type: 'account', code: result.code },
            description?.description ?? accountName(result.code),
            description?.examples ?? '',
            [result.code],
            m.simple_source_account(),
          )}
        {/if}
      {/each}
    </ul>
  {:else if query.trim() !== ''}
    <p class="text-sm text-muted-foreground" role="status">{m.simple_search_none()}</p>
    {@render noResult?.(query)}
  {/if}

  <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
    <button
      type="button"
      aria-expanded={listOpen}
      onclick={() => (listOpen = !listOpen)}
      class="py-1 text-sm underline text-muted-foreground hover:text-foreground"
    >
      {listOpen ? m.simple_search_list_close() : m.simple_search_list_open()}
    </button>
    {@render actions?.()}
  </div>
  {#if listOpen}
    <div class="space-y-3">
      {#if own.length > 0}
        <section class="space-y-1">
          <h4 class="text-xs font-medium text-muted-foreground">{m.frequent_items_title()}</h4>
          <ul class="max-h-64 divide-y overflow-y-auto rounded-lg border">
            {#each own as item (item.key)}
              {@render option(
                { type: 'extra', key: item.key },
                item.label,
                accountDescription(item.code)?.description ?? '',
                [item.code],
                '',
              )}
            {/each}
          </ul>
        </section>
      {/if}
      {#each groups as group (group.key)}
        <section class="space-y-1">
          {#if realEstate || kind === undefined}
            <h4 class="text-xs font-medium text-muted-foreground">{group.label}</h4>
          {/if}
          <ul class="divide-y overflow-hidden rounded-lg border">
            {#each group.items as account (account.code)}
              {const description = $derived(accountDescription(account.code))}
              {@render option(
                { type: 'account', code: account.code },
                description?.description ?? account.name,
                description?.examples ?? '',
                [account.code],
                '',
              )}
            {/each}
          </ul>
        </section>
      {/each}
      {#if privateOption && kind === 'expense'}
        <ul class="overflow-hidden rounded-lg border">
          {@render option(
            { type: 'account', code: '1610' },
            m.simple_list_private(),
            m.simple_list_private_hint(),
            ['1610'],
            '',
          )}
        </ul>
      {/if}
    </div>
  {/if}
</div>
