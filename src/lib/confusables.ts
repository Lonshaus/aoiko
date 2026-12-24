// UTS #39 の skeleton。見た目で取り違えやすい文字を同じ見本の文字へ寄せる。
// 対応表は大きいので、CSV 形式の画面を開いたときに別の chunk として読み込む。
// 双方向テキストの並べ替え（bidiSkeleton）は行わない。
export type Skeleton = (text: string) => string;

const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;

export function decodeConfusables(data: string): Map<number, string> {
  const map = new Map<number, string>();
  let source = 0;
  for (const entry of data.split(',')) {
    const [delta, target, ...rest] = entry.split(':');
    if (delta === undefined || target === undefined || rest.length > 0) {
      throw new Error('confusables の対応表の形が正しくない');
    }
    source += Number.parseInt(delta, 36);
    map.set(source, String.fromCodePoint(...target.split('.').map((t) => Number.parseInt(t, 36))));
  }
  return map;
}

export function createSkeleton(prototypes: ReadonlyMap<number, string>): Skeleton {
  return (text) => {
    let out = '';
    for (const ch of text.normalize('NFD').replace(IGNORABLE, '')) {
      out += prototypes.get(ch.codePointAt(0) ?? 0) ?? ch;
    }
    return out.normalize('NFD');
  };
}

let loading: Promise<Skeleton> | null = null;

export function loadSkeleton(): Promise<Skeleton> {
  loading ??= import('./confusables-data').then(
    ({ CONFUSABLES_DATA }) => createSkeleton(decodeConfusables(CONFUSABLES_DATA)),
    (e: unknown) => {
      loading = null;
      throw e;
    },
  );
  return loading;
}
