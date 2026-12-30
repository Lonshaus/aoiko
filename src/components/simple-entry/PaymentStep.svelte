<script lang="ts">
  import type { SimplePlan, SimpleState } from '../../domain/simple-entry';
  import { ledger } from '../../stores/ledger.svelte';
  import { m } from '../../paraglide/messages';
  import ChoiceGroup from '../ChoiceGroup.svelte';
  import { paymentHint, paymentLabel } from './payment';

  interface Props {
    form: SimpleState;
    plan: SimplePlan;
    title: string;
  }

  let { form = $bindable(), plan, title }: Props = $props();

  const transfer = $derived(form.movement === 'accountTransfer' && form.kind === 'movement');
  const subFields = $derived(
    (
      [
        { field: 'creditSub', code: plan.creditSubFor },
        { field: 'debitSub', code: plan.debitSubFor },
      ] as const
    )
      .map((f) => ({ ...f, subs: f.code === '' ? [] : ledger.subAccountsFor(f.code) }))
      .filter((f) => f.subs.length > 0),
  );

  function accountName(code: string): string {
    return ledger.allAccounts.find((a) => a.code === code)?.name ?? code;
  }
  function subLabel(field: 'debitSub' | 'creditSub', code: string): string {
    if (transfer) {
      return field === 'creditSub' ? m.simple_sub_from() : m.simple_sub_to();
    }
    return m.simple_sub_label({ account: accountName(code) });
  }
</script>

{#if plan.show.payment}
  <ChoiceGroup
    legend={title}
    hideLegend
    name="simplePayment"
    value={form.payment}
    options={plan.payments.map((code) => {
      const hint = paymentHint(code);
      return {
        value: code,
        label: paymentLabel(code, ledger.allAccounts),
        ...(hint ? { hint } : {}),
      };
    })}
    onchange={(value) => {
      form.payment = value;
      form.debitSub = '';
      form.creditSub = '';
    }}
  />
{/if}
{#each subFields as sub (sub.field)}
  <label class="block">
    <span class="text-xs text-muted-foreground">{subLabel(sub.field, sub.code)}</span>
    <select
      name="simple-{sub.field}"
      value={form[sub.field]}
      onchange={(e) => (form[sub.field] = e.currentTarget.value)}
      class="mt-1 h-10 w-full px-3 bg-background border rounded text-foreground"
    >
      <option value="">{m.simple_sub_none()}</option>
      {#each sub.subs as s (s.id)}
        <option value={s.id}>{s.name}</option>
      {/each}
    </select>
  </label>
{/each}
{#if transfer && plan.missing.includes('subAccount')}
  <p class="text-sm text-muted-foreground">{m.simple_sub_needed()}</p>
{/if}
