import { db } from '../db/db';
import type { ParserRule, Vendor } from '../db/types';
// priority 降順で全ルールを読み込む。行ごとに呼ばず、ファイル処理の開始時に一度だけ読む。
export async function loadRules(): Promise<ParserRule[]> {
  return db.parserRules.orderBy('priority').reverse().toArray();
}
// 読み込み済みルールから、取引内容（CSV 行の description）に最初にヒットしたルールを返す。
export function findMatchingRule(rules: ParserRule[], description: string): ParserRule | null {
  for (const rule of rules) {
    if (matchRule(rule, description)) {
      return rule;
    }
  }
  return null;
}
// 取引内容に名前が含まれる取引先のうち、既定科目を持つものを返す。複数なら名前の長い方を優先する
export function findVendorByDefaultAccount(vendors: Vendor[], description: string): Vendor | null {
  let best: Vendor | null = null;
  for (const v of vendors) {
    if (
      !v.defaultAccountCode ||
      v.name === '' ||
      !description.toLowerCase().includes(v.name.toLowerCase())
    ) {
      continue;
    }
    if (best === null || v.name.length > best.name.length) {
      best = v;
    }
  }
  return best;
}

export function matchRule(rule: ParserRule, text: string): boolean {
  switch (rule.matchType) {
    case 'description-includes':
      return text.toLowerCase().includes(rule.pattern.toLowerCase());
    case 'vendor-name':
      return text.includes(rule.pattern);
    case 'regex':
      try {
        return new RegExp(rule.pattern).test(text);
      } catch {
        return false;
      }
  }
}

export type RegexRuleEvaluation =
  | { kind: 'aborted' }
  | {
      kind: 'done';
      matched: ReadonlySet<number>;
      undetermined: ReadonlySet<number>;
      invalid: boolean;
      timedOut: boolean;
      unavailable: boolean;
    };

export type EvaluateRegex = (
  pattern: string,
  descriptions: readonly string[],
) => Promise<RegexRuleEvaluation>;

export type RegexValidity = 'valid' | 'invalid' | 'unknown' | 'aborted';

export type CheckRegex = (pattern: string) => Promise<RegexValidity>;

export type DescriptionClassification =
  | { kind: 'rule'; rule: ParserRule }
  | { kind: 'undetermined'; rule: ParserRule }
  | { kind: 'vendor'; vendor: Vendor }
  | { kind: 'none' };

export interface ClassifyDescriptionsResult {
  rows: DescriptionClassification[];
  timedOutRules: { rule: ParserRule; undeterminedRows: number }[];
  invalidRules: ParserRule[];
  workerUnavailable: boolean;
}
// findMatchingRule と同じ順・同じ短絡で判定し、正規表現ルールだけ evaluateRegex（worker）に任せる。
// 判定できなかった行はそのルールで決まったものとし、下位のルールにも取引先の既定科目にも回さない。
// 走査が届かなかった正規表現ルールは checkRegex（worker）で正しいかだけ確かめ、分からなくなったらやめる。
export async function classifyDescriptions(
  rules: ParserRule[],
  descriptions: readonly string[],
  evaluateRegex: EvaluateRegex,
  vendors: Vendor[] = [],
  checkRegex?: CheckRegex,
): Promise<ClassifyDescriptionsResult | null> {
  const unique: string[] = [];
  const uniqueIndex = new Map<string, number>();
  const rowToUnique = descriptions.map((d) => {
    let index = uniqueIndex.get(d);
    if (index === undefined) {
      index = unique.length;
      unique.push(d);
      uniqueIndex.set(d, index);
    }
    return index;
  });
  const decided = new Map<number, DescriptionClassification>();
  let undecided = unique.map((_, i) => i);
  const timedOutRules: ParserRule[] = [];
  const invalidRules: ParserRule[] = [];
  let workerUnavailable = false;
  const knownInvalid = new Map<string, boolean>();
  let walked = 0;
  for (const rule of rules) {
    if (undecided.length === 0) {
      break;
    }
    walked += 1;
    if (rule.matchType !== 'regex') {
      undecided = undecided.filter((i) => {
        if (matchRule(rule, unique[i] ?? '')) {
          decided.set(i, { kind: 'rule', rule });
          return false;
        }
        return true;
      });
      continue;
    }
    // worker が使えなくなった後も、正規表現を主スレッドで実行しない。
    if (workerUnavailable) {
      for (const i of undecided) {
        decided.set(i, { kind: 'undetermined', rule });
      }
      undecided = [];
      continue;
    }
    const result = await evaluateRegex(
      rule.pattern,
      undecided.map((i) => unique[i] ?? ''),
    );
    if (result.kind === 'aborted') {
      return null;
    }
    knownInvalid.set(rule.pattern, result.invalid);
    if (result.invalid) {
      invalidRules.push(rule);
    }
    if (result.timedOut) {
      timedOutRules.push(rule);
    }
    if (result.unavailable) {
      workerUnavailable = true;
    }
    undecided = undecided.filter((i, k) => {
      if (result.matched.has(k)) {
        decided.set(i, { kind: 'rule', rule });
        return false;
      }
      if (result.undetermined.has(k)) {
        decided.set(i, { kind: 'undetermined', rule });
        return false;
      }
      return true;
    });
  }
  if (checkRegex !== undefined && !workerUnavailable) {
    for (const rule of rules.slice(walked)) {
      if (rule.matchType !== 'regex') {
        continue;
      }
      let invalid = knownInvalid.get(rule.pattern);
      if (invalid === undefined) {
        const answer = await checkRegex(rule.pattern);
        if (answer === 'aborted') {
          return null;
        }
        // 時間切れや worker の異常終了の後は、残りを主スレッドでも worker でも確かめない。
        if (answer === 'unknown') {
          break;
        }
        invalid = answer === 'invalid';
        knownInvalid.set(rule.pattern, invalid);
      }
      if (invalid) {
        invalidRules.push(rule);
      }
    }
  }
  const rows = rowToUnique.map((u, row): DescriptionClassification => {
    const found = decided.get(u);
    if (found !== undefined) {
      return found;
    }
    const vendor = findVendorByDefaultAccount(vendors, descriptions[row] ?? '');
    return vendor ? { kind: 'vendor', vendor } : { kind: 'none' };
  });
  return {
    rows,
    timedOutRules: timedOutRules.map((rule) => ({
      rule,
      undeterminedRows: rows.filter((r) => r.kind === 'undetermined' && r.rule === rule).length,
    })),
    invalidRules,
    workerUnavailable,
  };
}

export async function recordRuleHit(ruleId: string): Promise<void> {
  const rule = await db.parserRules.get(ruleId);
  if (!rule) {
    return;
  }
  await db.parserRules.update(ruleId, {
    hitCount: rule.hitCount + 1,
    lastHitAt: Date.now(),
  });
}
