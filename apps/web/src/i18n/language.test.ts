// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  readStoredLanguage,
  storeLanguage,
} from "./language.js";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("readStoredLanguage", () => {
  it("is French on a first visit", () => {
    expect(DEFAULT_LANGUAGE).toBe("fr-CM");
    expect(readStoredLanguage()).toBe("fr-CM");
  });

  it("returns the stored choice", () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
    expect(readStoredLanguage()).toBe("en");
  });

  it("falls back to French for a value the app does not offer", () => {
    for (const stored of ["de", "", "EN", "fr"]) {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, stored);
      expect(readStoredLanguage(), stored).toBe("fr-CM");
    }
  });

  it("falls back to French when storage refuses to be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(readStoredLanguage()).toBe("fr-CM");
  });
});

describe("storeLanguage", () => {
  it("remembers the choice", () => {
    storeLanguage("en");
    expect(readStoredLanguage()).toBe("en");
  });

  it("does not throw when storage refuses the write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(() => storeLanguage("en")).not.toThrow();
  });
});
