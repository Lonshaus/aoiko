<script lang="ts">
  import { buildManualEntry } from '../../domain/manual-entry';
  import type { SimplePlan, SimpleState, MissingField } from '../../domain/simple-entry';
  import { formatStoredAmount } from '../../lib/amount-input';
  import { formatJPY } from '../../lib/decimal';
  import { ledger } from '../../stores/ledger.svelte';
  import { m } from '../../paraglide/messages';
  import { getLocale } from '../../paraglide/runtime';
  import { missingLabel, rateLabel } from './labels';
  import { paymentLabel } from './payment';

  interface Props {
    form: SimpleState;
    plan: SimplePlan;
    missing: readonly (MissingField | 'date' | 'description')[];
  }

  let { form, plan, missing }: Props = $props();

  const separator = getLocale() === 'en' ? ', ' : '、';
  // 保存するのと同じ組み立てで、家事按分の後の行を出す
  const lines = $derived.by(() => {
    if (missing.length > 0 || plan.block !== null) {
      return [];
    }
    try {
      return buildManualEntry({
        date: form.date,
        description: form.description,
        department: '',
        debits: plan.debits,
        credits: plan.credits,
        now: 0,
        ...(plan.invoiceTotal ? { invoiceTotal: plan.invoiceTotal } : {}),
      }).lines;
    } catch {
      return [];
    }
  });
  const sentence = $derived.by(() => {
    const values = {
      date: form.date,
      description: form.description,
      amount: formatJPY(plan.total.toString()),
    };
    if (plan.show.ownUse) {
      return m.simple_sentence_ownUse(values);
    }
    if (form.kind === 'expense') {
      return m.simple_sentence_expense({
        ...values,
        payment: paymentLabel(form.payment, ledger.allAccounts),
      });
    }
    if (form.kind === 'income') {
      return form.payment === '1310'
        ? m.simple_sentence_income_notYet(values)
        : m.simple_sentence_income({
            ...values,
            amount: formatStoredAmount(plan.amount),
            payment: paymentLabel(form.payment, ledger.allAccounts),
          });
    }
    return form.movement === 'purchaseRefund'
      ? m.simple_sentence_refund({
          ...values,
          payment: paymentLabel(form.payment, ledger.allAccounts),
        })
      : m.simple_sentence_other(values);
  });

  function accountName(code: string, subAccountId: string | undefined): string {
    const name = ledger.allAccounts.find((a) => a.code === code)?.name ?? '';
    const sub = ledger.subAccounts.find((s) => s.id === subAccountId)?.name;
    return sub ? `${code} ${name}（${sub}）` : `${code} ${name}`;
  }
</script>

{#if lines.length > 0}
  <div class="space-y-3 rounded-lg bg-muted px-4 py-3">
    <p class="font-semibold [overflow-wrap:anywhere]">{sentence}</p>
    <div>
      <p class="text-xs text-muted-foreground">{m.simple_entry_title()}</p>
      <ul class="divide-y text-sm">
        {#each lines as line (line.id)}
          <li class="flex flex-wrap items-baseline gap-x-3 py-1">
            <span class="text-muted-foreground">
              {line.side === 'debit' ? m.journal_side_debit() : m.journal_side_credit()}
            </span>
            <span class="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {accountName(line.accountCode, line.subAccountId)}
              {#if line.taxRate > 0}
                <span class="text-xs text-muted-foreground">
                  {rateLabel(line.taxRate === 0.1 ? 0.1 : 0.08)}
                </span>
              {/if}
              {#if line.memo}
                <span class="block text-xs text-muted-foreground">{line.memo}</span>
              {/if}
            </span>
            <span class="ml-auto tabular-nums">{formatStoredAmount(line.amount)}</span>
          </li>
        {/each}
      </ul>
    </div>
  </div>
  <p class="text-xs text-muted-foreground">{m.simple_confirm_note()}</p>
{:else if missing.length > 0 && plan.block === null}
  <p class="text-sm text-muted-foreground">
    {m.simple_missing({ fields: missing.map(missingLabel).join(separator) })}
  </p>
{/if}
