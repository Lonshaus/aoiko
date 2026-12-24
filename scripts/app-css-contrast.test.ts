import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type Rgb = [number, number, number];
type Vars = Record<string, string>;

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const css = read('../src/app.css');
const amber500 = /--color-amber-500:\s*([^;]+);/.exec(
  read('../node_modules/tailwindcss/theme.css'),
)![1]!;

function block(source: string, header: string): string {
  const start = source.indexOf(`${header} {`);
  if (start < 0) {
    throw new Error(`${header} が見つからない`);
  }
  const open = start + header.length + 1;
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') {
      depth++;
    } else if (source[i] === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(open + 1, i);
      }
    }
  }
  throw new Error(`${header} が閉じていない`);
}

function properties(body: string): Vars {
  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!]),
  );
}

const light = properties(block(css, ':root'));
const dark = {
  ...light,
  ...properties(block(block(css, '@media screen and (prefers-color-scheme: dark)'), ':root')),
};
const print = { ...light, ...properties(block(block(css, '@media print'), ':root')) };

function toRgb(value: string): Rgb {
  const match = /^oklch\(([\d.]+)(%?) ([\d.]+) ([\d.]+)\)$/.exec(value);
  if (match === null) {
    throw new Error(`不透明な oklch ではない: ${value}`);
  }
  const lightness = Number(match[1]) / (match[2] === '%' ? 100 : 1);
  const [chroma, hue] = [Number(match[3]), Number(match[4])];
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const encode = (linear: number) => {
    const clamped = Math.min(1, Math.max(0, linear));
    return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  };
  return [
    encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function mix(top: Rgb, alpha: number, bottom: Rgb): Rgb {
  return [0, 1, 2].map((i) => alpha * top[i]! + (1 - alpha) * bottom[i]!) as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  ) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(first: Rgb, second: Rgb): number {
  const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (high + 0.05) / (low + 0.05);
}

const color = (vars: Vars, name: string) => toRgb(vars[`--${name}`] ?? '');

function textContrasts(vars: Vars): [string, number][] {
  const solid = ['background', 'card', 'muted'];
  const tinted = (tint: Rgb, label: string): [string, Rgb][] =>
    ['background', 'card'].map((base) => [
      `${label}/10 on ${base}`,
      mix(tint, 0.1, color(vars, base)),
    ]);
  const uses: [string, [string, Rgb][]][] = [
    ['destructive-text', tinted(color(vars, 'destructive-fill'), 'destructive-fill')],
    ['warning-text', tinted(toRgb(amber500), 'amber-500')],
    ['success-text', []],
  ];
  return uses.flatMap(([text, extra]) =>
    [...solid.map((name): [string, Rgb] => [name, color(vars, name)]), ...extra].map(
      ([surface, rgb]): [string, number] => [
        `${text} on ${surface}`,
        ratio(color(vars, text), rgb),
      ],
    ),
  );
}

function expectReadable(contrasts: [string, number][]) {
  expect(contrasts.filter(([, value]) => value < 4.5)).toEqual([]);
}

describe('src/app.css のコントラスト', () => {
  it('ライトの色の付いた文字は、載る地の色に対して 4.5:1 以上になる', () => {
    expectReadable(textContrasts(light));
  });

  it('ダークの色の付いた文字は、載る地の色に対して 4.5:1 以上になる', () => {
    expectReadable(textContrasts(dark));
  });

  it('塗りのボタンの白い文字は、重ねたときも 4.5:1 以上になる', () => {
    const contrasts = [light, dark].flatMap((vars) => {
      const fill = color(vars, 'destructive-fill');
      const surfaces = [
        fill,
        mix(fill, 0.9, color(vars, 'background')),
        mix(fill, 0.9, color(vars, 'card')),
      ];
      return surfaces.map((surface, i): [string, number] => [
        `${i}`,
        ratio(color(vars, 'destructive-foreground'), surface),
      ]);
    });
    expectReadable(contrasts);
  });

  it('ダークの配色のまま印刷しても、色の付いた文字は 4.5:1 以上になる', () => {
    expectReadable(textContrasts(print));
  });
});
