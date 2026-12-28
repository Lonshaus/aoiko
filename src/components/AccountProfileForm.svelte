<script lang="ts">
  import type { Account, AccountProfile } from '../db/types';
  import { ledger } from '../stores/ledger.svelte';
  import { loadReferencedCodes } from '../domain/account-references';
  import { diffVisibility } from '../domain/account-visibility';
  import {
    INDUSTRIES,
    PROFILE_QUESTIONS,
    type IndustryId,
    type ProfileQuestion,
  } from '../tax-schema/2026/account-profile';
  import { setSetting } from '../lib/settings';
  import { describeStorageError } from '../lib/storage-error';
  import { m } from '../paraglide/messages';

  type Answer = '' | 'yes' | 'no';
  interface Draft {
    industries: string[];
    answers: Record<ProfileQuestion, Answer>;
  }
  interface Preview {
    profile: AccountProfile;
    appear: Account[];
    disappear: Account[];
  }

  const INDUSTRY_LABEL: Record<IndustryId, () => string> = {
    it: () => m.account_industry_it(),
    design: () => m.account_industry_design(),
    writing: () => m.account_industry_writing(),
    retail: () => m.account_industry_retail(),
    food: () => m.account_industry_food(),
    beauty: () => m.account_industry_beauty(),
    construction: () => m.account_industry_construction(),
    transport: () => m.account_industry_transport(),
    consulting: () => m.account_industry_consulting(),
    teaching: () => m.account_industry_teaching(),
    manufacturing: () => m.account_industry_manufacturing(),
    other: () => m.account_industry_other(),
  };
  const QUESTION_LABEL: Record<ProfileQuestion, () => string> = {
    stock: () => m.account_profile_question_stock(),
    staff: () => m.account_profile_question_staff(),
    bills: () => m.account_profile_question_bills(),
    loans: () => m.account_profile_question_loans(),
  };
  const ANSWERS: ReadonlyArray<{ value: Answer; label: () => string }> = [
    { value: 'yes', label: () => m.account_profile_answer_yes() },
    { value: 'no', label: () => m.account_profile_answer_no() },
    { value: '', label: () => m.account_profile_answer_unset() },
  ];

  function toDraft(profile: AccountProfile | null): Draft {
    const answer = (q: ProfileQuestion): Answer => {
      const value = profile?.[q];
      return value === undefined ? '' : value ? 'yes' : 'no';
    };
    return {
      industries: profile?.industries ?? [],
      answers: {
        stock: answer('stock'),
        staff: answer('staff'),
        bills: answer('bills'),
        loans: answer('loans'),
      },
    };
  }

  function toProfile(from: Draft): AccountProfile {
    const profile: AccountProfile = {
      industries: INDUSTRIES.map((i) => i.id).filter((id) => from.industries.includes(id)),
    };
    for (const q of PROFILE_QUESTIONS) {
      if (from.answers[q] !== '') {
        profile[q] = from.answers[q] === 'yes';
      }
    }
    return profile;
  }
  // 保存内容が変わったときだけ入力を戻す。科目の読み直しのたびに戻すと、編集中の内容が消える。
  const storedKey = $derived(JSON.stringify(ledger.accountProfile ?? null));
  let draft = $derived(toDraft(JSON.parse(storedKey) as AccountProfile | null));
  let preview = $state.raw<Preview | null>(null);
  let saved = $state(false);
  let error = $state('');
  let previewSequence = 0;

  function edit(next: Draft) {
    draft = next;
    preview = null;
    saved = false;
    error = '';
    previewSequence++;
  }

  function toggleIndustry(id: IndustryId, on: boolean) {
    const industries = draft.industries.filter((i) => i !== id);
    const answers = { ...draft.answers };
    if (on) {
      industries.push(id);
      const presets: Partial<Record<ProfileQuestion, boolean>> =
        INDUSTRIES.find((i) => i.id === id)?.presets ?? {};
      for (const q of PROFILE_QUESTIONS) {
        if (answers[q] === '' && presets[q] !== undefined) {
          answers[q] = presets[q] ? 'yes' : 'no';
        }
      }
    }
    edit({ industries, answers });
  }

  async function showPreview() {
    const sequence = ++previewSequence;
    const profile = toProfile(draft);
    const current = ledger.accountProfile;
    const accounts = ledger.allAccounts;
    error = '';
    saved = false;
    try {
      const referencedCodes = await loadReferencedCodes(accounts, [current, profile]);
      if (sequence !== previewSequence) {
        return;
      }
      preview = {
        profile,
        ...diffVisibility(
          accounts,
          { profile: current, referencedCodes },
          { profile, referencedCodes },
        ),
      };
    } catch (err) {
      error = describeStorageError(err);
    }
  }

  async function apply() {
    if (preview === null) {
      return;
    }
    error = '';
    try {
      await setSetting('accountProfile', preview.profile);
      preview = null;
      saved = true;
    } catch (err) {
      error = describeStorageError(err);
    }
  }

  function clearAnswers() {
    edit(toDraft(null));
    void showPreview();
  }
</script>

<div class="space-y-3 border rounded p-4" data-testid="account-profile">
  <h4 class="text-sm font-semibold">{m.account_profile_title()}</h4>
  <p class="text-xs text-muted-foreground">{m.account_profile_intro()}</p>
  <fieldset class="min-w-0">
    <legend class="text-sm mb-1">{m.account_profile_industries()}</legend>
    <div class="flex flex-wrap gap-x-4">
      {#each INDUSTRIES as industry (industry.id)}
        <label class="flex items-center gap-2 text-sm cursor-pointer py-1">
          <input
            type="checkbox"
            name="profileIndustry-{industry.id}"
            checked={draft.industries.includes(industry.id)}
            onchange={(e) => toggleIndustry(industry.id, e.currentTarget.checked)}
          />
          {INDUSTRY_LABEL[industry.id]()}
        </label>
      {/each}
    </div>
  </fieldset>
  {#each PROFILE_QUESTIONS as q (q)}
    <fieldset class="min-w-0">
      <legend class="text-sm">{QUESTION_LABEL[q]()}</legend>
      <div class="flex flex-wrap gap-x-4">
        {#each ANSWERS as answer (answer.value)}
          <label class="flex items-center gap-2 text-sm cursor-pointer py-1">
            <input
              type="radio"
              name="profileQuestion-{q}"
              value={answer.value}
              checked={draft.answers[q] === answer.value}
              onchange={() => edit({ ...draft, answers: { ...draft.answers, [q]: answer.value } })}
            />
            {answer.label()}
          </label>
        {/each}
      </div>
    </fieldset>
  {/each}
  <div class="flex flex-wrap gap-2">
    <button
      type="button"
      onclick={showPreview}
      class="px-4 h-11 border rounded hover:bg-accent text-sm"
    >
      {m.account_profile_preview()}
    </button>
    <button
      type="button"
      onclick={clearAnswers}
      class="px-4 h-11 border rounded hover:bg-accent text-sm"
    >
      {m.account_profile_clear()}
    </button>
  </div>
  {#if preview !== null}
    <div class="space-y-2 border-t pt-3 text-sm" data-testid="account-profile-preview">
      {#if preview.appear.length === 0 && preview.disappear.length === 0}
        <p>{m.account_profile_no_change()}</p>
      {/if}
      {#each [{ id: 'appear', title: m.account_profile_appear(), items: preview.appear }, { id: 'disappear', title: m.account_profile_disappear(), items: preview.disappear }] as list (list.id)}
        {#if list.items.length > 0}
          <div data-testid="account-profile-{list.id}">
            <p class="font-medium">{list.title}</p>
            <ul class="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              {#each list.items as a (a.code)}
                <li>{a.code} {a.name}</li>
              {/each}
            </ul>
          </div>
        {/if}
      {/each}
      <button
        type="button"
        onclick={apply}
        class="px-4 h-11 bg-primary text-primary-foreground rounded hover:opacity-90"
      >
        {m.account_profile_apply()}
      </button>
    </div>
  {/if}
  {#if saved}
    <p class="text-sm" role="status">{m.account_profile_saved()}</p>
  {/if}
  {#if error}
    <p class="text-sm text-destructive">{error}</p>
  {/if}
</div>
