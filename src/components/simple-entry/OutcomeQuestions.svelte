<script lang="ts">
  import type { AskedQuestion, SimpleAnswer } from '../../domain/simple-entry';
  import ChoiceGroup from '../ChoiceGroup.svelte';
  import { answerLabel, questionLabel } from './labels';

  interface Props {
    asked: readonly AskedQuestion[];
    name: string;
    onanswer: (answers: SimpleAnswer[]) => void;
  }

  let { asked, name, onanswer }: Props = $props();
  // 前の答えを変えたら、その後の答えは捨てる
  function answer(index: number, value: SimpleAnswer) {
    const earlier = asked.slice(0, index).map((q) => q.chosen as SimpleAnswer);
    onanswer([...earlier, value]);
  }
</script>

{#each asked as question, i (i)}
  <ChoiceGroup
    legend={questionLabel(question.question)}
    name="{name}-{i}"
    value={question.chosen}
    options={question.answers.map((a) => ({ value: a, label: answerLabel(question.question, a) }))}
    onchange={(value) => answer(i, value)}
  />
{/each}
