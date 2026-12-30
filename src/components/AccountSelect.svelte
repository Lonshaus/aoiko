<script lang="ts">
  import { flushSync } from 'svelte';
  import { ledger, type AccountGroup } from '../stores/ledger.svelte';
  import { withCurrentAccount } from '../domain/account-groups';

  interface Props {
    value: string;
    groups: AccountGroup[];
    placeholder?: string;
    name?: string;
    ariaLabel?: string;
    ariaInvalid?: 'true' | undefined;
    ariaDescribedby?: string | undefined;
    disabled?: boolean;
    class?: string;
    onchange?: () => void;
  }

  let {
    value = $bindable(),
    groups,
    placeholder,
    name,
    ariaLabel,
    ariaInvalid,
    ariaDescribedby,
    disabled = false,
    class: className = '',
    onchange,
  }: Props = $props();

  const shownGroups = $derived(withCurrentAccount(groups, value, ledger.allAccounts));
  const selectedName = $derived(
    shownGroups.flatMap((g) => g.items).find((a) => a.code === value)?.name ?? '',
  );
  // 勘定科目は 57 件あるため、行ごとにこの <select> を持つ画面（CSV 取込・注文取込）で
  // 全行分の <option> を先に作ると 1000 行規模で描画が破綻する。開くまでは選択済みの
  // 1 件だけを持ち、pointerdown / focus で本体を挿入する。flushSync がないと Svelte の
  // 更新はマイクロタスクに回され、ブラウザがポップアップを組み立てた後に反映されてしまう。
  let expanded = $state(false);

  function expand() {
    if (expanded) {
      return;
    }
    expanded = true;
    flushSync();
  }
</script>

<select
  bind:value
  {name}
  aria-label={ariaLabel}
  aria-invalid={ariaInvalid}
  aria-describedby={ariaDescribedby}
  {disabled}
  {onchange}
  onpointerdown={expand}
  onfocus={expand}
  class={className}
>
  {#if expanded}
    {#if placeholder !== undefined}
      <option value="">{placeholder}</option>
    {/if}
    {#each shownGroups as group (group.category)}
      <optgroup label={group.label}>
        {#each group.items as a (a.code)}
          <option value={a.code}>{a.code} {a.name}</option>
        {/each}
      </optgroup>
    {/each}
  {:else if value}
    <option {value}>{value} {selectedName}</option>
  {:else if placeholder !== undefined}
    <option value="">{placeholder}</option>
  {/if}
</select>
