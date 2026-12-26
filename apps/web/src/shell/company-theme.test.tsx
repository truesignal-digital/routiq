// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompanyTheme, MeResponse } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import { BROWSER_CHROME_COLOR, setThemeMode } from "../lib/theme.js";
import { readThemeHint } from "./company-theme-hint.js";
import { tryCompanyTheme, useCompanyTheme } from "./company-theme.js";

const identity = { username: "awa", workspaceSlug: "ngwa" };
const me = (companyTheme?: CompanyTheme) => ({ ...(companyTheme && { companyTheme }) }) as MeResponse;
const shown = () => document.documentElement.dataset.theme;

beforeEach(() => {
  localStorage.clear();
  sessionStore.save({ ...identity, token: "t", expiresAt: new Date(Date.now() + 60_000).toISOString() });
});
afterEach(() => {
  cleanup();
  act(() => tryCompanyTheme(undefined));
  setThemeMode("light");
  sessionStore.logout(identity);
});

describe("the company's theme in the shell", () => {
  it("draws the company's theme, opens in it on the next reload, and leaves with the shell", () => {
    const { unmount } = renderHook(() => useCompanyTheme(me("FOREST")));
    expect(shown()).toBe("FOREST");
    unmount();
    expect(shown()).toBeUndefined();
    expect(readThemeHint("ngwa")).toBe("FOREST");
    expect(readThemeHint("other")).toBeUndefined();

    renderHook(() => useCompanyTheme(undefined));
    expect(shown()).toBe("FOREST");
  });

  it("is ROUTIQ's while nobody has chosen, and forgets a theme the company left", () => {
    const { rerender } = renderHook(({ theme }: { theme?: CompanyTheme }) => useCompanyTheme(me(theme)), {
      initialProps: { theme: "PLUM" } as { theme?: CompanyTheme },
    });
    rerender({});
    expect(shown()).toBeUndefined();
    expect(readThemeHint("ngwa")).toBeUndefined();
  });

  it("shows a tried theme at once without remembering it, then goes back", () => {
    renderHook(() => useCompanyTheme(me("OCEAN")));
    act(() => tryCompanyTheme("PLUM"));
    expect(shown()).toBe("PLUM");
    expect(readThemeHint("ngwa")).toBe("OCEAN");
    act(() => tryCompanyTheme(undefined));
    expect(shown()).toBe("OCEAN");
  });

  it("gives the browser's bar the theme's own page colour, light or dark", () => {
    const bar = document.head.appendChild(Object.assign(document.createElement("meta"), { name: "theme-color" }));
    renderHook(() => useCompanyTheme(me("OCEAN")));
    setThemeMode("dark");
    expect(bar.content).toBe(BROWSER_CHROME_COLOR.OCEAN.dark);
    bar.remove();
  });

  it("reads an unknown stored theme as none", () => {
    localStorage.setItem("routiq.company-theme.ngwa", "toString");
    expect(readThemeHint("ngwa")).toBeUndefined();
  });
});
