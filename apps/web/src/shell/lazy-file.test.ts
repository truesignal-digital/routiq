import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lazyFile } from "./lazy-file.js";

const ADDRESS = "/static/en-a1.js";
const failure = () => new TypeError("Importing a module script failed.");
const words = { default: { nav: { home: "Home" } } };

describe("lazyFile with a known address", () => {
  let onLine = true;
  beforeEach(() => {
    onLine = true;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => onLine);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    document.head.innerHTML = "";
  });

  it("fetches a failed file again under a new URL, even when the error does not name it", async () => {
    const importer = vi.fn(() => Promise.reject<typeof words>(failure()));
    const importAnew = vi.fn(async () => words);
    const file = lazyFile(importer, { address: () => ADDRESS, importAnew });
    await expect(file.load()).rejects.toThrow("Importing a module script failed.");
    expect(file.loaded).toBeUndefined();

    await expect(file.load()).resolves.toBe(words);
    expect(importer).toHaveBeenCalledTimes(1);
    expect(importAnew).toHaveBeenCalledWith(expect.stringMatching(/^\/static\/en-a1\.js\?retry=\d+$/));
    expect(file.loaded).toBe(words);
  });

  it("is tried offline too: the browser may already hold it", async () => {
    onLine = false;
    const file = lazyFile(async () => words, { address: () => ADDRESS });
    await expect(file.load()).resolves.toBe(words);
  });

  it("joins the fetch under way", async () => {
    const importer = vi.fn(async () => words);
    const file = lazyFile(importer, { address: () => ADDRESS });
    await Promise.all([file.load(), file.load()]);
    await file.load();
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it("runs beforeReload once when a deploy replaced the files, and not when it already reloaded for it", async () => {
    document.head.innerHTML = '<script type="module" src="/static/index-a.js"></script>';
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response('<script type="module" src="/static/index-b.js"></script>'));
    // jsdom cannot reload: it logs "Not implemented: navigation" and goes on.
    const beforeReload = vi.fn();
    const file = lazyFile(() => Promise.reject<typeof words>(failure()), { address: () => ADDRESS });
    await file.load().catch(() => undefined);
    void file.explain(beforeReload);
    await vi.waitFor(() => expect(beforeReload).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem("routiq-reloaded-for-entry")).toBe("/static/index-b.js");

    await expect(file.explain(beforeReload)).resolves.toEqual({ needsReload: false });
    expect(beforeReload).toHaveBeenCalledTimes(1);
  });
});
