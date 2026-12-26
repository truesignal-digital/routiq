import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lazyPaper, paperFiles } from "./lazy-paper.js";

const SRC = join(import.meta.dirname, "..");

afterEach(() => vi.restoreAllMocks());

describe("lazyPaper", () => {
  it("prints once the network is back, after a print that failed without it", async () => {
    const importer = vi
      .fn<() => Promise<{ paper: string }>>()
      .mockRejectedValue(new TypeError("Failed to fetch dynamically imported module: https://app.test/static/trip-paper-a1.js"));
    const importAnew = vi.fn(async () => ({ paper: "trip" }));
    const load = lazyPaper(importer, importAnew);
    await expect(load()).rejects.toThrow();
    await expect(load()).resolves.toEqual({ paper: "trip" });
    expect(importAnew).toHaveBeenCalledWith(expect.stringContaining("trip-paper-a1.js?retry="));
  });

  it("asks for nothing offline, so the file is still good when the network is back", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const importer = vi.fn(async () => ({ paper: "trip" }));
    const load = lazyPaper(importer);
    await expect(load()).rejects.toThrow("offline");
    expect(importer).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    await expect(load()).resolves.toEqual({ paper: "trip" });
  });

  it("is known to the background fetch", () => {
    const load = lazyPaper(async () => ({}));
    expect(paperFiles()).toContain(load);
  });
});

// A plain import of a paper would stay broken after one print without a network.
it("is how every paper is fetched", () => {
  const plain = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.endsWith("papers.ts"))
    .filter((file) => /import\(\s*"[^"]*-paper\.js"\s*\)/.test(readFileSync(join(SRC, file), "utf8").replaceAll("lazyPaper(() => import(", "")));
  expect(plain.map((file) => relative(SRC, join(SRC, file)))).toEqual([]);
});
