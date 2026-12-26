import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NOISE_BYTES, handRaised, initialAssets, judge, measureWebBuild, raise, startLanguages, tighten, type Ceilings, type Values } from "./metrics.js";

const values = (over: Partial<Values> = {}): Values => ({
  "web.initial-js-gzip": 100,
  "web.initial-css-gzip": 20,
  "web.all-js-gzip": 300,
  ...over,
});

describe("initialAssets", () => {
  it("reads the entry script, modulepreloads and stylesheets Vite writes", () => {
    const html = `<script type="module" crossorigin src="/static/index-a1.js"></script>
<link rel="modulepreload" crossorigin href="/static/vendor-b2.js">
<link rel="stylesheet" crossorigin href="/static/index-c3.css">
<link rel="icon" href="/favicon.svg">
<link rel="stylesheet" href="https://fonts.example/x.css">`;
    expect(initialAssets(html)).toEqual({ js: ["/static/index-a1.js", "/static/vendor-b2.js"], css: ["/static/index-c3.css"] });
  });
});

describe("measureWebBuild", () => {
  const LANGUAGES = `<script data-start-languages='{"fr":"/static/fr.js","en":"/static/en.js"}'>start()</script>`;
  const build = (indexHtml: string, files: Record<string, string>) => {
    const dist = mkdtempSync(path.join(tmpdir(), "dist-"));
    mkdirSync(path.join(dist, "static"));
    writeFileSync(path.join(dist, "index.html"), indexHtml);
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dist, "static", name), text);
    return measureWebBuild(dist)["web.initial-js-gzip"];
  };
  const words = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `word${(i + from) * 7919}`).join(" ");
  const entry = `<script type="module" src="/static/entry.js"></script>`;

  it("counts the heavier start language, and only that one, in the first load", () => {
    const files = { "entry.js": "export const a = 1;", "en.js": words(0, 200), "fr.js": words(0, 400) };
    const alone = build(LANGUAGES + entry, { ...files, "fr.js": "", "en.js": "" });
    const both = build(LANGUAGES + entry, files);
    const frenchOnly = build(LANGUAGES + entry, { ...files, "en.js": "" });
    expect(both).toBe(frenchOnly);
    expect(both).toBeGreaterThan(alone + 500);
    expect(build(LANGUAGES + entry, { ...files, "en.js": words(0, 900) })).toBeGreaterThan(both);
  });

  it("does not count a language twice when index.html also preloads it", () => {
    const files = { "entry.js": "export const a = 1;", "en.js": "", "fr.js": words(0, 400) };
    const preload = `<link rel="modulepreload" crossorigin href="/static/fr.js">`;
    const emptyFile = build(entry + LANGUAGES, { "entry.js": "", "en.js": "", "fr.js": "" }) / 2;
    expect(build(LANGUAGES + entry + preload, files)).toBe(build(LANGUAGES + entry, files) + emptyFile);
  });

  it("refuses to measure a build that names no start language, rather than leave it out", () => {
    expect(() => build(entry, { "entry.js": "export const a = 1;" })).toThrow(/names no start language/);
    expect(startLanguages(LANGUAGES)).toEqual(["/static/fr.js", "/static/en.js"]);
  });

  it("counts lazy chunks in the total but not in the first load", () => {
    const dist = mkdtempSync(path.join(tmpdir(), "dist-"));
    mkdirSync(path.join(dist, "static"));
    writeFileSync(path.join(dist, "index.html"), LANGUAGES + entry);
    writeFileSync(path.join(dist, "static/fr.js"), "");
    writeFileSync(path.join(dist, "static/en.js"), "");
    writeFileSync(path.join(dist, "static/entry.js"), "export const a = 1;".repeat(50));
    writeFileSync(path.join(dist, "static/lazy.js"), "export const b = 2;".repeat(500));
    const measured = measureWebBuild(dist);
    expect(measured["web.initial-js-gzip"]).toBeGreaterThan(0);
    expect(measured["web.all-js-gzip"]).toBeGreaterThan(measured["web.initial-js-gzip"]);
    expect(measured["web.initial-css-gzip"]).toBe(0);
  });

  it("asks for a build when dist is missing", () => {
    expect(() => measureWebBuild("/nonexistent/dist")).toThrow(/build first/);
  });
});

describe("judge", () => {
  const ceilings: Ceilings = { "web.initial-js-gzip": { ceiling: 100_000 }, "web.all-js-gzip": { ceiling: 302_000 } };
  const at = (over: Partial<Values>) => values({ "web.initial-js-gzip": 100_000, "web.all-js-gzip": 300_000, ...over });

  it("passes at the ceiling, fails above it, asks to tighten well below it, and reports unset ones", () => {
    expect(judge(at({}), ceilings).map((v) => [v.id, v.status])).toEqual([
      ["web.initial-js-gzip", "ok"],
      ["web.initial-css-gzip", "unset"],
      ["web.all-js-gzip", "stale"],
    ]);
    expect(judge(at({ "web.initial-js-gzip": 100_000 + NOISE_BYTES + 1 }), ceilings)[0]?.status).toBe("over");
  });

  it("treats a few bytes of commit-hash jitter either way as at the ceiling", () => {
    expect(judge(at({ "web.initial-js-gzip": 100_003 }), ceilings)[0]?.status).toBe("ok");
    expect(judge(at({ "web.initial-js-gzip": 99_990 }), ceilings)[0]?.status).toBe("ok");
  });
});

describe("tighten", () => {
  it("lowers and sets ceilings but never raises one", () => {
    const next = tighten(values({ "web.initial-js-gzip": 120, "web.all-js-gzip": 290 }), { "web.initial-js-gzip": { ceiling: 100 }, "web.all-js-gzip": { ceiling: 300 } });
    expect(next).toEqual({
      "web.initial-js-gzip": { ceiling: 100 },
      "web.initial-css-gzip": { ceiling: 20 },
      "web.all-js-gzip": { ceiling: 290 },
    });
  });
});

describe("handRaised", () => {
  const base: Ceilings = { "web.initial-js-gzip": { ceiling: 100_000 } };

  it("flags a ceiling edited upward by hand", () => {
    expect(handRaised({ "web.initial-js-gzip": { ceiling: 120_000 } }, base)).toEqual(["web.initial-js-gzip"]);
  });

  it("accepts a raise that pnpm metrics raise recorded, a lowered ceiling, and a new one", () => {
    const raised = raise(values({ "web.initial-js-gzip": 120_000 }), base, "web.initial-js-gzip", "Charts on Home are the director's first screen", "2026-10-05");
    expect(handRaised(raised, base)).toEqual([]);
    expect(handRaised({ "web.initial-js-gzip": { ceiling: 90_000 } }, base)).toEqual([]);
    expect(handRaised({ "web.all-js-gzip": { ceiling: 999 } }, base)).toEqual([]);
  });
});

describe("raise", () => {
  const ceilings: Ceilings = { "web.initial-js-gzip": { ceiling: 100_000 } };

  it("records the reason next to the new ceiling", () => {
    const next = raise(values({ "web.initial-js-gzip": 130_000 }), ceilings, "web.initial-js-gzip", "Charts on Home are the director's first screen", "2026-10-05");
    expect(next["web.initial-js-gzip"]).toEqual({
      ceiling: 130_000,
      raises: [{ date: "2026-10-05", from: 100_000, to: 130_000, reason: "Charts on Home are the director's first screen" }],
    });
  });

  it("refuses without a real reason or without growth", () => {
    expect(() => raise(values({ "web.initial-js-gzip": 130_000 }), ceilings, "web.initial-js-gzip", "needed", "2026-10-05")).toThrow(/reason/);
    expect(() => raise(values(), ceilings, "web.initial-js-gzip", "a long enough reason here", "2026-10-05")).toThrow(/nothing to raise/);
  });
});
