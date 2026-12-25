// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPANY_THEMES, type CompanyTheme } from "@routiq/contracts";
import { BROWSER_CHROME_COLOR } from "./lib/theme.js";
import { contrast, difference, over, parseOklch, SIGHTS, toHex, type Rgb, type Sight } from "./test/colour.js";

const css = readFileSync(resolve(__dirname, "styles.css"), "utf-8");
type Mode = "light" | "dark";
const MODES: readonly Mode[] = ["light", "dark"];

const SELECTOR = {
  light: (theme: CompanyTheme) => (theme === "ROUTIQ" ? `[data-theme="ROUTIQ"],\n:root {` : `\n[data-theme="${theme}"] {`),
  dark: (theme: CompanyTheme) =>
    theme === "ROUTIQ"
      ? `.dark [data-theme="ROUTIQ"],\n.dark {`
      : `.dark[data-theme="${theme}"],\n.dark [data-theme="${theme}"] {`,
};

/** The values the stylesheet itself holds, so the proof cannot drift from it. */
function tokensOf(theme: CompanyTheme, mode: Mode): ReadonlyMap<string, string> {
  const start = css.indexOf(SELECTOR[mode](theme));
  if (start < 0) throw new Error(`styles.css has no ${mode} ${theme}`);
  const block = css.slice(start, css.indexOf("}", start));
  return new Map([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name = "", value = ""]) => [name, value]));
}

const NOT_THEMED = /^(success|warning|info|signal|destructive|brand|radius)/;
const VARIANTS = COMPANY_THEMES.flatMap((theme) => MODES.map((mode) => ({ theme, mode })));
const CHOSEN = VARIANTS.filter(({ theme }) => theme !== "ROUTIQ");

/** "muted-foreground", "primary/80", or "primary/10 on card": a colour as the class names write it. */
function painter(theme: CompanyTheme, mode: Mode) {
  const own = tokensOf(theme, mode);
  const shared = tokensOf("ROUTIQ", mode);
  const page = parseOklch(own.get("background") ?? "").rgb;
  return function paint(name: string, under?: Rgb): Rgb {
    const [top = "", ground] = name.split(" on ");
    const [token = "", percent] = top.split("/");
    const { rgb, alpha } = parseOklch(own.get(token) ?? shared.get(token) ?? "");
    const base = ground === undefined ? (under ?? page) : paint(ground, page);
    return over(rgb, percent === undefined ? alpha : Number(percent) / 100, base);
  };
}

/** Text, then what it is written on. */
const TEXT = [
  ["foreground", "background"],
  ["foreground", "muted"],
  ["foreground", "muted/50"],
  ["foreground", "primary/10 on card"],
  ["foreground/60", "background"],
  ["foreground/80", "card"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["popover-foreground", "muted on popover"],
  ["muted-foreground", "background"],
  ["muted-foreground", "card"],
  ["muted-foreground", "popover"],
  ["muted-foreground", "muted"],
  ["muted-foreground", "muted/50 on card"],
  ["muted-foreground", "sidebar"],
  ["muted-foreground", "selected/5 on card"],
  ["primary-foreground", "primary"],
  ["primary-foreground", "primary/80 on background"],
  ["primary-foreground", "primary/80 on card"],
  ["primary", "background"],
  ["primary", "card"],
  ["primary", "popover"],
  ["primary", "muted"],
  ["primary", "primary/10 on card"],
  ["selected", "background"],
  ["selected", "card"],
  ["selected", "muted"],
  ["selected", "warning/10 on card"],
  ["selected", "info/10 on card"],
  ["background", "selected"],
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-foreground/70", "sidebar"],
  ["sidebar-accent-foreground", "sidebar-accent"],
  ["sidebar-primary-foreground", "sidebar-primary"],
] as const;

const STATUS_TEXT = [
  ["destructive", "background"],
  ["destructive", "card"],
  ["destructive", "popover"],
  ["destructive", "muted"],
  ["destructive", "destructive/10 on card"],
  ["success-foreground", "success/15 on card"],
  ["warning-foreground", "warning/10 on card"],
  ["warning-foreground", "warning/15 on card"],
  ["info-foreground", "info/10 on card"],
] as const;

/** Lines that show where a control is, and the focus ring. */
const EDGES = [
  ["input", "background"],
  ["input", "card"],
  ["border", "background"],
  ["primary", "background"],
  ["primary", "card"],
  ["selected", "background"],
  ["ring", "background"],
  ["ring", "card"],
  ["ring", "popover"],
  ["ring/50", "background"],
  ["sidebar-ring", "sidebar"],
  ["chart-2", "card"],
  ["series-1", "card"],
  ["series-2", "card"],
] as const;

/** Drawn side by side, or in the same chart. */
const APART = [
  ["series-1", "series-2"],
  ["series-1", "chart-1"],
  ["series-1", "warning"],
  ["series-1", "destructive"],
  ["series-1", "destructive/70 on card"],
  ["chart-1", "chart-2"],
  ["chart-2", "chart-3"],
  ["chart-1", "warning"],
  ["chart-1", "success"],
] as const;

/** A status always comes with its word or icon, so its colour has to stand apart from the theme's for usual sight. */
const NOT_A_STATUS = ["primary", "selected"].flatMap((own) =>
  ["success", "warning", "info", "destructive"].map((status) => [own, status] as const),
);

const TEXT_RATIO = 4.5;
const EDGE_RATIO = 3;

/** What ROUTIQ's own theme, which nobody may restyle here, already writes too faintly. */
const ROUTIQ_BELOW: Readonly<Record<Mode, readonly string[]>> = {
  light: ["muted-foreground on muted", "muted-foreground on selected/5 on card"],
  dark: [],
};

/** Where a person types, and where the keyboard is: at 3:1 in every theme. */
const CONTROL_EDGES = [
  ["input", "background"],
  ["input", "card"],
  ["input", "popover"],
  ["ring", "background"],
  ["ring", "card"],
  ["ring", "popover"],
  ["ring", "muted"],
  ["sidebar-ring", "sidebar"],
] as const;

const measure = (theme: CompanyTheme, mode: Mode, [text, ground]: readonly [string, string]) => {
  const paint = painter(theme, mode);
  const under = paint(ground);
  return contrast(paint(text, under), under);
};

describe("the app's themes", () => {
  it.each(VARIANTS)("$theme $mode sets every colour of the app and no status colour", ({ theme, mode }) => {
    const wanted = [...tokensOf("ROUTIQ", mode).keys()].filter((name) => !NOT_THEMED.test(name));
    const given = [...tokensOf(theme, mode).keys()].filter((name) => theme !== "ROUTIQ" || !NOT_THEMED.test(name));
    expect(given).toEqual(wanted);
  });

  it.each(VARIANTS)("$theme $mode writes every text at 4.5:1", ({ theme, mode }) => {
    const known = ROUTIQ_BELOW[mode];
    const below = [...TEXT, ...STATUS_TEXT].filter((pair) => measure(theme, mode, pair) < TEXT_RATIO).map((pair) => pair.join(" on "));
    if (theme === "ROUTIQ") expect(below).toEqual(known);
    else expect(below).toEqual([]);
  });

  it.each(MODES.filter((mode) => mode === "dark").flatMap((mode) => COMPANY_THEMES.map((theme) => ({ theme, mode }))))(
    "$theme $mode writes a red button at 4.5:1 on its deeper tint",
    ({ theme, mode }) => {
      expect(measure(theme, mode, ["destructive", "destructive/20 on card"])).toBeGreaterThanOrEqual(TEXT_RATIO);
    },
  );

  it.each(VARIANTS)("$theme $mode draws an input's edge and the focus ring at 3:1", ({ theme, mode }) => {
    for (const pair of CONTROL_EDGES) {
      expect(measure(theme, mode, pair), pair.join(" on ")).toBeGreaterThanOrEqual(EDGE_RATIO);
    }
  });

  it.each(CHOSEN)("$theme $mode reads a status at least as well as ROUTIQ's does", ({ theme, mode }) => {
    for (const pair of STATUS_TEXT) {
      const least = Math.min(TEXT_RATIO, measure("ROUTIQ", mode, pair));
      expect(measure(theme, mode, pair), pair.join(" on ")).toBeGreaterThanOrEqual(least - 0.005);
    }
  });

  it.each(CHOSEN)("$theme $mode draws every other edge at 3:1 wherever ROUTIQ does", ({ theme, mode }) => {
    for (const pair of EDGES) {
      if (measure("ROUTIQ", mode, pair) < EDGE_RATIO) continue;
      expect(measure(theme, mode, pair), pair.join(" on ")).toBeGreaterThanOrEqual(EDGE_RATIO);
    }
  });

  it.each(VARIANTS)("$theme $mode keeps chart colours apart for every kind of sight, and its own colour apart from a status", ({ theme, mode }) => {
    const paint = painter(theme, mode);
    for (const [one, two] of APART) {
      for (const sight of Object.keys(SIGHTS) as Sight[]) {
        expect(difference(paint(one), paint(two), sight), `${one} and ${two}, ${sight}`).toBeGreaterThanOrEqual(9.95);
      }
    }
    for (const [own, status] of NOT_A_STATUS) {
      expect(difference(paint(own), paint(status), "usual"), `${own} and ${status}`).toBeGreaterThanOrEqual(9.95);
    }
  });

  it.each(VARIANTS)("$theme $mode gives the browser's bar the page's colour", ({ theme, mode }) => {
    expect(BROWSER_CHROME_COLOR[theme][mode]).toBe(toHex(painter(theme, mode)("background")));
  });

  it("colours a link that is always underlined, never a title underlined only under the pointer", () => {
    const themed = [...css.matchAll(/html\[data-theme\] ([^{]+) \{/g)].map(([, selector = ""]) => selector);
    expect(themed).toHaveLength(2);
    const takesThemeColour = (className: string) =>
      themed.some((selector) => {
        document.body.innerHTML = `<a class="${className}">VH001</a>`;
        return document.querySelector(selector) !== null;
      });
    expect(takesThemeColour("text-left font-medium underline-offset-4 hover:underline focus-visible:underline")).toBe(false);
    expect(takesThemeColour("inline-block font-medium underline underline-offset-[3px]")).toBe(true);
    expect(takesThemeColour("text-sm text-foreground underline-offset-4 hover:underline")).toBe(true);
  });
});
