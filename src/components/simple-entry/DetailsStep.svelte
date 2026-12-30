<script lang="ts">
  import {
    ASSET_CHOICES,
    SIMPLE_RATES,
    type SimplePlan,
    type SimpleState,
  } from '../../domain/simple-entry';
  import { amountInputError } from '../../lib/amount-input';
  import { formatJPY } from '../../lib/decimal';
  import { ledger } from '../../stores/ledger.svelte';
  import type { StagedPhoto } from '../../stores/entry-draft.svelte';
  import { m } from '../../paraglide/messages';
  import AttachmentStaging from '../AttachmentStaging.svelte';
  import ChoiceGroup from '../ChoiceGroup.svelte';
  import { accountDescription, invoiceChoiceLabel, rateLabel, refundInvoiceLabel } from './labels';

  interface Props {
    form: SimpleState;
    plan: SimplePlan;
    photos: StagedPhoto[];
    pendingId: string | undefined;
  }

  let { form = $bindable(), plan, photos = $bindable(), pendingId }: Props = $props();

  type AmountField =
    | 'amount'
    | 'ownUseAmount'
    | 'interest'
    | 'advance'
    | 'withheld'
    | 'fee'
    | 'untaxed'
    | 'purchaseAmount'
    | 'cost'
    | 'price';

  const amountLabel = $derived.by(() => {
    if (form.kind === 'movement') {
      if (form.movement === 'purchaseRefund') {
        return m.simple_amount_refund();
      }
      if (form.movement === 'loanRepaid') {
        return m.simple_principal();
      }
      return form.movement === 'salesRefund' ? m.simple_amount() : m.simple_amount_plain();
    }
    if (plan.leaf?.type === 'repayment') {
      return m.simple_principal();
    }
    if (form.kind === 'income') {
      const notYet = form.payment === '1310' && plan.payments.includes('1310');
      return notYet ? m.simple_amount() : m.simple_amount_received();
    }
    return m.simple_amount();
  });
  const sharePercentInvalid = $derived(
    plan.show.share && plan.missing.includes('share') && plan.sharePercent !== '',
  );
  const inputClass =
    'mt-1 h-10 w-full px-3 bg-background border rounded text-right text-foreground tabular-nums';
  const yesNo = [
    { value: 'yes' as const, label: m.simple_answer_yes() },
    { value: 'no' as const, label: m.simple_answer_no() },
  ];
</script>

{#snippet amountField(field: AmountField, label: string, value: string)}
  <label class="block">
    <span class="text-xs text-muted-foreground">{label}</span>
    <input
      type="text"
      inputmode="numeric"
      name="simple-{field === 'ownUseAmount' ? 'amount' : field}"
      autocomplete="off"
      {value}
      oninput={(e) => (form[field] = e.currentTarget.value)}
      class={inputClass}
    />
    {#if form.incomeSource !== 'invoice' && amountInputError(value)}
      <span class="block text-right text-xs text-destructive">{amountInputError(value)}</span>
    {/if}
  </label>
{/snippet}

<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
  <label class="block">
    <span class="text-xs text-muted-foreground">{m.journal_form_label_date()}</span>
    <input
      type="date"
      name="simpleDate"
      autocomplete="off"
      bind:value={form.date}
      class="mt-1 h-10 w-full px-3 bg-background border rounded text-foreground tabular-nums supports-[-webkit-touch-callout:none]:appearance-none [&::-webkit-date-and-time-value]:text-left"
    />
  </label>
  <label class="block">
    <span class="text-xs text-muted-foreground">{m.journal_form_label_description()}</span>
    <input
      type="text"
      name="simpleDescription"
      autocomplete="off"
      bind:value={form.description}
      class="mt-1 h-10 w-full px-3 bg-background border rounded text-foreground"
    />
    <span class="block text-xs text-muted-foreground">{m.simple_description_hint()}</span>
  </label>
  {#if plan.show.ownUse}
    {@render amountField('cost', m.simple_cost(), form.cost)}
    {@render amountField('price', m.simple_price(), form.price)}
  {/if}
  {#if plan.show.advance}
    {@render amountField('advance', m.simple_advance(), form.advance)}
  {/if}
  {#if plan.show.amount}
    {@render amountField(plan.show.ownUse ? 'ownUseAmount' : 'amount', amountLabel, plan.amount)}
  {/if}
  {#if plan.show.interest}
    {@render amountField('interest', m.simple_interest(), form.interest)}
  {/if}
  {#if plan.show.withheld}
    {@render amountField('withheld', m.simple_withheld(), form.withheld)}
  {/if}
  {#if plan.show.fee}
    {@render amountField('fee', m.simple_fee(), form.fee)}
  {/if}
  {#if plan.show.untaxed}
    <div>
      {@render amountField('untaxed', m.simple_untaxed(), form.untaxed)}
      {#if plan.missing.includes('untaxed') && !amountInputError(form.untaxed)}
        <p class="text-right text-xs text-destructive">{m.simple_untaxed_invalid()}</p>
      {/if}
    </div>
  {/if}
</div>

{#if plan.show.ownUse}
  <p class="text-xs text-muted-foreground">{m.simple_own_use_hint()}</p>
  {#if plan.minimum && plan.missing.includes('ownUseMinimum')}
    <p class="text-sm text-destructive" role="status">
      {m.simple_own_use_minimum({ amount: formatJPY(plan.minimum.toString()) })}
    </p>
  {/if}
{/if}

{#if plan.show.businessOnly}
  <ChoiceGroup
    legend={m.simple_business_only_q()}
    name="simpleBusinessOnly"
    value={form.businessOnly}
    options={[
      { value: 'yes', label: m.simple_business_only_yes() },
      { value: 'no', label: m.simple_business_only_no() },
    ]}
    onchange={(value) => (form.businessOnly = value)}
  />
{/if}
{#if plan.show.isAsset}
  <ChoiceGroup
    legend={m.simple_is_asset_q()}
    name="simpleIsAsset"
    value={form.isAsset}
    options={yesNo}
    onchange={(value) => (form.isAsset = value)}
  />
{/if}
{#if plan.show.assetAccount}
  <ChoiceGroup
    legend={m.simple_asset_account_q()}
    name="simpleAssetAccount"
    value={form.assetAccount}
    options={ASSET_CHOICES.map((code) => ({
      value: code,
      label: ledger.allAccounts.find((a) => a.code === code)?.name ?? code,
      hint: accountDescription(code)?.examples ?? '',
    }))}
    onchange={(value) => (form.assetAccount = value)}
  />
{/if}
{#if plan.assetRegistration}
  <p class="text-sm text-muted-foreground" role="status">{m.simple_asset_note()}</p>
{/if}

{#if plan.show.share}
  <label class="block">
    <span class="text-xs text-muted-foreground">{m.simple_share()}</span>
    <input
      type="text"
      inputmode="numeric"
      name="simpleShare"
      autocomplete="off"
      value={plan.sharePercent}
      oninput={(e) => (form.sharePercent = e.currentTarget.value)}
      class="{inputClass} sm:w-40"
    />
    <span class="block text-xs text-muted-foreground">{m.simple_share_hint()}</span>
    {#if sharePercentInvalid}
      <span class="block text-xs text-destructive">{m.simple_share_invalid()}</span>
    {/if}
  </label>
{/if}

{#if plan.show.rate && plan.rate !== null}
  <ChoiceGroup
    legend={m.simple_rate()}
    name="simpleRate"
    class="grid-cols-3"
    value={String(plan.rate)}
    options={SIMPLE_RATES.map((rate) => ({ value: String(rate), label: rateLabel(rate) }))}
    onchange={(value) => (form.rate = SIMPLE_RATES.find((r) => String(r) === value) ?? null)}
  />
{/if}

{#if plan.show.invoice}
  <ChoiceGroup
    legend={m.simple_invoice_question()}
    name="simpleInvoiceAnswer"
    value={plan.invoiceChoice}
    options={plan.invoiceChoices.map((choice) => ({
      value: choice,
      label: invoiceChoiceLabel(choice),
    }))}
    onchange={(value) => (form.invoice = value)}
  />
{/if}
{#if plan.show.feeInvoice}
  <ChoiceGroup
    legend={m.simple_fee_invoice()}
    name="simpleFeeInvoice"
    value={plan.invoiceChoice}
    options={plan.invoiceChoices.map((choice) => ({
      value: choice,
      label: invoiceChoiceLabel(choice),
    }))}
    onchange={(value) => (form.feeInvoice = value)}
  />
{/if}
{#if plan.show.refundInvoice}
  {@render amountField('purchaseAmount', m.simple_purchase_amount(), form.purchaseAmount)}
  <ChoiceGroup
    legend={m.simple_refund_invoice_q()}
    name="simpleRefundInvoice"
    value={plan.invoiceChoice}
    options={plan.invoiceChoices.map((choice) => ({
      value: choice,
      label: refundInvoiceLabel(choice),
    }))}
    onchange={(value) => (form.invoice = value)}
  />
{/if}

<AttachmentStaging bind:photos {pendingId} />
