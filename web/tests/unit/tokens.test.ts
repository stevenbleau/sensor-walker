// The styling pass of 2026-12-28: the stylesheet uses only the Figma file's values
// (docs/design-spec.md). Its tokens equal the spec's, and outside :root no rule sets a font size,
// line height, weight, letter spacing, radius, gap, padding or margin with a literal value.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "styles", "app.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rootEnd = css.indexOf("}", css.indexOf(":root"));
const root = css.slice(css.indexOf(":root"), rootEnd);
const rules = css.slice(rootEnd + 1);
const token = (name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(root)?.[1].trim();

describe("design tokens", () => {
  it("the colors, spaces, radii and shadow are the spec's", () => {
    const colors = {
      bg: "#F5F5F5", surface: "#FFFFFF", text: "#2B2B2B", "text-muted": "#5F5F5F", "neutral-100": "#E9E9E9", "neutral-200": "#E1E1E1", "neutral-400": "#969696",
      divider: "#2B2B2B1A", "ring-track": "#2B2B2B1F", accent: "#009AA6", "accent-strong": "#008C99", "accent-mist": "#C5DDE1", "accent-tint": "#D9F9FB",
      "on-dark": "#FFFFFF", "on-dark-muted": "#FFFFFFB8", "on-dark-faint": "#FFFFFF38",
    };
    for (const [name, value] of Object.entries(colors)) expect(token(`color-${name}`), name).toBe(value);
    const spaces = { "0-5": 2, 1: 4, "1-5": 6, 2: 8, "2-5": 10, 3: 12, "3-5": 14, 4: 16, 5: 20, 6: 24, 14: 56 };
    for (const [name, px] of Object.entries(spaces)) expect(token(`space-${name}`), `space-${name}`).toBe(`${px}px`);
    const radii = { 6: 6, 24: 24, 28: 28, 32: 32, full: 999 };
    for (const [name, px] of Object.entries(radii)) expect(token(`radius-${name}`), `radius-${name}`).toBe(`${px}px`);
    expect(token("shadow-nav")).toBe("0 0 0 1px #2B2B2B0D, 0 2px 6px 0 #2B2B2B0D, 0 10px 24px -6px #2B2B2B29");
  });

  it("the type styles are the spec's", () => {
    const styles: Record<string, [string, string?]> = {
      "title-page": ["500 34px/40px", "-0.68px"], "title-card": ["500 22px/28px", "-0.22px"], "metric-lg": ["700 48px/48px", "-1.44px"],
      "metric-md": ["500 32px/40px", "-0.64px"], "stat-value": ["500 20px/32px", "-0.4px"], "label-lg": ["500 17px/24px"], "body-lg": ["400 17px/24px"],
      "label-base": ["500 15px/24px"], "body-base": ["400 15px/24px"], "label-compact": ["500 15px/16px"], "body-compact": ["400 15px/16px"],
      "label-small": ["500 13px/16px"], "body-small": ["400 13px/16px"], overline: ["400 13px/16px", "0.78px"],
    };
    for (const [name, [font, track]] of Object.entries(styles)) {
      expect(token(`type-${name}`), name).toBe(`${font} var(--font)`);
      if (track) expect(token(`track-${name}`), `${name} tracking`).toBe(track);
    }
    // Bold appears only in Metric/LG.
    expect([...root.matchAll(/--type-([a-z-]+):\s*700/g)].map((m) => m[1])).toEqual(["metric-lg"]);
  });

  /** Declarations of type, radius, gap, padding or margin whose value is not a token (or 0, auto, inherit, normal). */
  function stray(sheet: string): string[] {
    const out: string[] = [];
    const allowed = /^(?:var\(--[a-z0-9-]+\)|calc\(var\(--[a-z0-9-]+\) \* -1\)|calc\(var\(--space-6\) \+ var\(--size-nav\) \+ var\(--space-4\)\)|0|auto|inherit|normal|-1px)$/;
    for (const m of sheet.matchAll(/(?:^|[;{\s])(font|font-size|font-weight|line-height|letter-spacing|border-radius|gap|row-gap|column-gap|padding(?:-[a-z]+)?|margin(?:-[a-z]+)?)\s*:\s*([^;}]+)/g)) {
      const [, property, value] = m;
      const parts = value.trim().match(/calc\((?:[^()]|\([^()]*\))*\)|var\([^)]*\)|\S+/g) ?? [];
      if (!parts.every((part) => allowed.test(part))) out.push(`${property}: ${value.trim()}`);
    }
    return out;
  }

  it("no rule sets type, a radius, a gap, padding or a margin with a literal value", () => {
    expect(stray(rules)).toEqual([]);
    // The check itself sees a literal value when there is one.
    expect(stray(".x { font-size: 14px; border-radius: 20px; padding: 0 18px; gap: var(--space-2) 5px; font: 500 14px/16px var(--font); }"))
      .toEqual(["font-size: 14px", "border-radius: 20px", "padding: 0 18px", "gap: var(--space-2) 5px", "font: 500 14px/16px var(--font)"]);
  });
});
