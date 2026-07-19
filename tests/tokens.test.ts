/**
 * Colour tokens, checked as data.
 *
 * There is no browser driver here, so nothing in this repo can look at the UI.
 * Contrast and theme parity are the two visual properties that can still be
 * verified, because both are decidable from the stylesheet text alone.
 *
 * This exists because `--warning` and `--good` were declared only in `:root`
 * and never themed. On the light surface the warning scored 1.79:1 -- the
 * "measured for only 11 of 312" line, the most important warning in the app,
 * was rendered less legible than the muted grey it was meant to stand out
 * from. Types, tests, and review all passed it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const CSS = readFileSync(join(__dirname, '..', 'src', 'styles.css'), 'utf8');

/** Custom properties declared in one `{ ... }` block, by selector. */
function block(startsWith: string): Record<string, string> {
  const at = CSS.indexOf(startsWith);
  if (at === -1) throw new Error(`no block starting "${startsWith}"`);
  const open = CSS.indexOf('{', at);
  // Balance braces so a nested block (the media query) is captured whole.
  let depth = 0;
  let end = open;
  for (let i = open; i < CSS.length; i++) {
    if (CSS[i] === '{') depth++;
    if (CSS[i] === '}' && --depth === 0) {
      end = i;
      break;
    }
  }
  const body = CSS.slice(open, end);
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

const light = block(':root {');
const darkMedia = block('@media (prefers-color-scheme: dark)');
const darkStamp = block(":root[data-theme='dark']");

const srgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
};
const channel = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => {
  const [r, g, b] = srgb(hex).map(channel) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/** Text-role tokens held to the standard. */
const TEXT_TOKENS = ['--text-primary', '--text-secondary', '--good', '--warning'];

/**
 * Text-role tokens that do not clear 4.5:1 today, with the ratio each currently
 * scores on the light surface. Pinned rather than dropped: fixing either changes
 * the appearance of the whole app -- `--text-muted` carries every secondary line
 * and `--meter` every link -- and there is no browser here to check the result.
 * The pin means they cannot quietly get worse while they wait.
 */
const KNOWN_BELOW = { '--text-muted': 3.49, '--meter': 4.3 };

describe('theme parity', () => {
  it('declares the same custom properties in both dark blocks', () => {
    expect(Object.keys(darkStamp).sort()).toEqual(Object.keys(darkMedia).sort());
  });

  it('themes every colour token that light mode defines', () => {
    // A token declared only in :root silently keeps its light value in dark
    // mode. That is how --warning and --good ended up unthemed.
    const colours = Object.entries(light)
      .filter(([k, v]) => k !== '--font' && /^(#|rgba?\()/.test(v))
      .map(([k]) => k);
    const missing = colours.filter((k) => !(k in darkMedia));
    expect(missing).toEqual([]);
  });
});

describe('contrast against the surface it sits on', () => {
  const cases = [
    ['light', light, light['--surface']!],
    ['dark', { ...light, ...darkMedia }, darkMedia['--surface']!],
  ] as const;

  for (const [theme, tokens, surface] of cases) {
    for (const token of TEXT_TOKENS) {
      it(`${token} clears 4.5:1 on the ${theme} surface`, () => {
        const value = tokens[token];
        expect(value, `${token} undefined in ${theme}`).toBeDefined();
        expect(contrast(value!, surface)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it('records the tokens still below the standard, so they cannot worsen', () => {
    for (const [token, known] of Object.entries(KNOWN_BELOW)) {
      const actual = contrast(light[token]!, light['--surface']!);
      expect(actual, `${token} on the light surface`).toBeGreaterThanOrEqual(known);
      // If one is fixed, this fails and the token moves up to TEXT_TOKENS.
      expect(actual, `${token} now passes -- promote it to TEXT_TOKENS`).toBeLessThan(4.5);
    }
  });
});
