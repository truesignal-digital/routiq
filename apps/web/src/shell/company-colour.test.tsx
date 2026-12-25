// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMPANY_COLOUR_SHADES, isRedHue, type MeResponse } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import { readColourHint, useCompanyColour } from "./company-colour.js";

const css = readFileSync(resolve(__dirname, "../styles.css"), "utf-8");

type Rgb = readonly [number, number, number];
/** OKLCH to linear sRGB, clipped to what a screen shows. */
function screen(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (value: number) => Math.min(1, Math.max(0, value));
  return [
    clip(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    clip(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    clip(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  ];
}
const encode = (value: number) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const decode = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const over = (top: Rgb, alpha: number, under: Rgb): Rgb =>
  top.map((value, i) => decode(encode(value) * alpha + encode(under[i] ?? 0) * (1 - alpha))) as unknown as Rgb;
const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
function contrast(one: Rgb, two: Rgb): number {
  const [dark, light] = [luminance(one), luminance(two)].sort((a, b) => a - b) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const OKLCH = /oklch\(([\d.]+) ([\d.]+) ([\d.]+|var\(--company-hue\))\)/;
/** The value the stylesheet itself holds, so the proof cannot drift from it. */
function token(selector: string, name: string, hue: number): Rgb {
  const block = css.slice(css.indexOf(`${selector} {`));
  const value = new RegExp(`${name}: (${OKLCH.source})`).exec(block.slice(0, block.indexOf("}")))?.[1] ?? "";
  const [, l, c, h] = OKLCH.exec(value) ?? [];
  if (l === undefined || c === undefined || h === undefined) throw new Error(`${selector} ${name}`);
  return screen(Number(l), Number(c), h.startsWith("var") ? hue : Number(h));
}

const HUES = Array.from({ length: 360 }, (_, hue) => hue).filter((hue) => !isRedHue(hue));
const THEMES = [
  { theme: ":root", selector: (shade: string) => `[data-company-colour="${shade}"]` },
  { theme: ".dark", selector: (shade: string) => `.dark [data-company-colour="${shade}"]` },
];

describe("the company's colour", () => {
  it.each(THEMES.flatMap((theme) => COMPANY_COLOUR_SHADES.map((shade) => ({ ...theme, shade }))))(
    "$theme $shade reads at 4.5:1 at every hue: on the button, under the pointer, and as a link",
    ({ theme, selector, shade }) => {
      const text = token(theme, "--primary-foreground", 0);
      const page = token(theme, "--background", 0);
      const card = token(theme, "--card", 0);
      const worst = Math.min(
        ...HUES.flatMap((hue) => {
          const primary = token(selector(shade), "--primary", hue);
          return [
            contrast(text, primary),
            contrast(text, over(primary, 0.8, page)),
            contrast(primary, page),
            contrast(primary, card),
            contrast(primary, over(primary, 0.1, card)),
          ];
        }),
      );
      expect(worst).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("changes the primary token and no other", () => {
    const rules = css.match(/^.*\[data-company-colour=.*$/gm) ?? [];
    expect(rules).toHaveLength(8);
    for (const rule of rules) expect(rule.match(/--[\w-]+(?=:)/g)).toEqual(["--primary"]);
  });

  describe("in the shell", () => {
    const identity = { username: "awa", workspaceSlug: "ngwa" };
    const me = (companyColour?: MeResponse["companyColour"]) => ({ ...(companyColour && { companyColour }) }) as MeResponse;
    const root = document.documentElement;
    beforeEach(() => {
      localStorage.clear();
      sessionStore.save({ ...identity, token: "t", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    });
    afterEach(() => {
      cleanup();
      sessionStore.logout(identity);
    });

    it("draws the member's company, remembers it for the next reload, and leaves with the shell", () => {
      const { unmount } = renderHook(() => useCompanyColour(me({ hue: 160, shade: "DEEP" })));
      expect(root.dataset.companyColour).toBe("DEEP");
      expect(root.style.getPropertyValue("--company-hue")).toBe("160");
      unmount();
      expect(root.dataset.companyColour).toBeUndefined();
      expect(readColourHint("ngwa")).toEqual({ hue: 160, shade: "DEEP" });
      expect(readColourHint("other")).toBeUndefined();

      renderHook(() => useCompanyColour(undefined));
      expect(root.dataset.companyColour).toBe("DEEP");
    });

    it("goes back to ROUTIQ's when the company does", () => {
      const { rerender } = renderHook(({ colour }: { colour?: MeResponse["companyColour"] }) => useCompanyColour(me(colour)), {
        initialProps: { colour: { hue: 160, shade: "SOFT" } } as { colour?: MeResponse["companyColour"] },
      });
      rerender({});
      expect(root.dataset.companyColour).toBeUndefined();
      expect(readColourHint("ngwa")).toBeUndefined();
    });
  });
});
