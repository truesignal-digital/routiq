// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LANGUAGE_STORAGE_KEY } from "./language.js";

/** Languages whose file cannot be downloaded, and every try at one. */
const unreachable = new Set<string>();
const tries: string[] = [];
/** What a download waits for before it answers. */
let arrival: Promise<void> = Promise.resolve();

/** The app as a new page would run it: no language downloaded yet. */
async function newPage() {
  vi.resetModules();
  const catalogs = await import("./catalogs.js");
  const { i18n, loadStartLanguage, startI18n } = await import("./index.js");
  const { chooseLanguage } = await import("./choose-language.js");
  const { addWords, applyPresetVocabulary } = await import("./preset-overlay.js");
  return {
    i18n,
    addWords,
    chooseLanguage,
    applyPresetVocabulary,
    downloaded: () => catalogs.loadedCatalogs().map(([language]) => language),
    start: async () => startI18n(await loadStartLanguage()),
  };
}

beforeEach(() => {
  unreachable.clear();
  tries.length = 0;
  arrival = Promise.resolve();
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
  // The real files behind a connection the test can cut.
  vi.doMock("../shell/lazy-file.js", async (importOriginal) => {
    const original = await importOriginal<typeof import("../shell/lazy-file.js")>();
    return {
      ...original,
      lazyFile: (importer: () => Promise<{ default: { app: unknown; mySettings: { language: string } } }>) =>
        original.lazyFile(async () => {
          const file = await importer();
          const language = file.default.mySettings.language === "Langue" ? "fr" : "en";
          tries.push(language);
          await arrival;
          if (unreachable.has(language)) throw new TypeError("Failed to fetch dynamically imported module");
          return file;
        }),
    };
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.doUnmock("../shell/lazy-file.js");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("app start", () => {
  it("downloads French alone on a first visit, and opens in it", async () => {
    const page = await newPage();
    await page.start();
    expect(tries).toEqual(["fr"]);
    expect(page.downloaded()).toEqual(["fr"]);
    expect(page.i18n.language).toBe("fr-CM");
    expect(page.i18n.resolvedLanguage).toBe("fr");
    expect(page.i18n.t("nav.home")).toBe("Accueil");
    expect(document.documentElement.lang).toBe("fr-CM");
  });

  it("downloads English alone on a device that chose it, page lang included", async () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
    const page = await newPage();
    await page.start();
    expect(tries).toEqual(["en"]);
    expect(page.i18n.resolvedLanguage).toBe("en");
    expect(page.i18n.t("nav.home")).toBe("Home");
    expect(document.documentElement.lang).toBe("en");
  });
});

describe("switching language", () => {
  it("downloads the other language, then shows and remembers it", async () => {
    const page = await newPage();
    await page.start();
    await page.chooseLanguage(page.i18n, "en");
    expect(tries).toEqual(["fr", "en"]);
    expect(page.i18n.t("nav.home")).toBe("Home");
    expect(page.i18n.resolvedLanguage).toBe("en");
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");

    await page.chooseLanguage(page.i18n, "fr-CM");
    expect(tries).toEqual(["fr", "en"]);
    expect(page.i18n.t("nav.home")).toBe("Accueil");
  });

  it("never shows the new language before its words, the company's own included", async () => {
    const page = await newPage();
    await page.start();
    page.applyPresetVocabulary(page.i18n, "TRUCKING");
    const seen: string[] = [];
    page.i18n.on("languageChanged", () => seen.push(page.i18n.t("nav.assets")));
    page.i18n.store.on("added", () => seen.push(page.i18n.t("nav.assets")));
    await page.chooseLanguage(page.i18n, "en");
    expect(page.i18n.t("nav.assets")).toBe("Trucks");
    expect(new Set(seen.filter((word) => word !== "Camions" && word !== "Actifs"))).toEqual(new Set(["Trucks"]));

    page.applyPresetVocabulary(page.i18n, undefined);
    expect(page.i18n.t("nav.assets")).toBe("Assets");
  });

  it("still downloads the other language after a page brought words in both, and shows that page's words too", async () => {
    const page = await newPage();
    await page.start();
    page.addWords(page.i18n, { fr: { late: { word: "Mot" } }, en: { late: { word: "Word" } } });
    expect(page.i18n.t("late.word")).toBe("Mot");
    await page.chooseLanguage(page.i18n, "en");
    expect(page.downloaded()).toEqual(expect.arrayContaining(["fr", "en"]));
    expect(page.i18n.t("nav.home")).toBe("Home");
    expect(page.i18n.t("late.word")).toBe("Word");
  });

  it("keeps the language, and remembers nothing, when the other one cannot be downloaded; a second try works", async () => {
    const page = await newPage();
    await page.start();
    unreachable.add("en");
    await expect(page.chooseLanguage(page.i18n, "en")).rejects.toMatchObject({ name: "CatalogLoadError", needsReload: false });
    expect(page.i18n.t("nav.home")).toBe("Accueil");
    expect(page.i18n.language).toBe("fr-CM");
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();

    unreachable.clear();
    await page.chooseLanguage(page.i18n, "en");
    expect(page.i18n.t("nav.home")).toBe("Home");
  });

  it("keeps the company's own words when the language is picked on My settings", async () => {
    const page = await newPage();
    await page.start();
    page.applyPresetVocabulary(page.i18n, "TRUCKING");
    const { MySettingsScreen } = await import("../screens/MySettingsScreen.js");
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MySettingsScreen />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole("radio", { name: "English" }));
    expect(await screen.findByRole("heading", { name: "Language" })).toBeTruthy();
    expect(page.i18n.t("nav.assets")).toBe("Trucks");
    await userEvent.click(screen.getByRole("radio", { name: "Français" }));
    expect(await screen.findByRole("heading", { name: "Langue" })).toBeTruthy();
    expect(page.i18n.t("nav.assets")).toBe("Camions");
  });

  it("still switches when storage refuses the write", async () => {
    const page = await newPage();
    await page.start();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    await page.chooseLanguage(page.i18n, "en");
    expect(page.i18n.t("nav.home")).toBe("Home");
  });

  it("says on My settings that the other language did not come, stays usable, and can be tried again", async () => {
    const page = await newPage();
    await page.start();
    const { MySettingsScreen } = await import("../screens/MySettingsScreen.js");
    const { Toaster } = await import("../components/ui/toast.js");
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MySettingsScreen />
        <Toaster />
      </QueryClientProvider>,
    );
    unreachable.add("en");
    const english = await screen.findByRole<HTMLInputElement>("radio", { name: "English" });
    await userEvent.click(english);
    expect((await screen.findAllByText("L'anglais n'a pas pu être téléchargé. L'application reste en français. Vérifiez votre connexion, puis réessayez.")).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Langue" })).toBeTruthy();
    expect(english.checked).toBe(false);

    unreachable.clear();
    await userEvent.click(english);
    expect(await screen.findByRole("heading", { name: "Language" })).toBeTruthy();
    // The message was about the first try, and in the language just left.
    await waitFor(() => expect(screen.queryAllByText(/^L'anglais n'a pas pu/)).toEqual([]));
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
  });
});

describe("a start language that does not arrive", () => {
  let root: Root;
  let holder: HTMLElement;
  beforeEach(() => {
    holder = document.createElement("div");
    document.body.append(holder);
    root = createRoot(holder);
  });
  afterEach(() => {
    act(() => root.unmount());
    holder.remove();
  });

  async function openApp() {
    await newPage();
    const { startApp } = await import("../start.js");
    let opened: Promise<void> | undefined;
    await act(async () => {
      opened = startApp(root, <h1>The app</h1>);
    });
    return () => opened;
  }

  it("says so in both languages and opens after Try again", async () => {
    unreachable.add("fr");
    const opened = await openApp();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Impossible d'ouvrir ROUTIQ. Vérifiez votre connexion, puis réessayez.");
    expect(alert.textContent).toContain("ROUTIQ could not be opened. Check your connection, then try again.");
    expect(screen.queryByText("The app")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Réessayer / Try again" }));
    await waitFor(() => expect(tries).toEqual(["fr", "fr"]));
    expect(await screen.findByRole("button", { name: "Réessayer / Try again" })).toHaveProperty("disabled", false);

    unreachable.clear();
    await userEvent.click(screen.getByRole("button", { name: "Réessayer / Try again" }));
    expect(await screen.findByRole("heading", { name: "The app" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await opened();
  });

  it("opens by itself when the connection comes back", async () => {
    unreachable.add("fr");
    await openApp();
    await screen.findByRole("alert");
    unreachable.clear();
    act(() => void window.dispatchEvent(new Event("online")));
    expect(await screen.findByRole("heading", { name: "The app" })).toBeTruthy();
  });

  it("draws nothing before the words are here, then the app alone", async () => {
    const page = await openApp();
    await page();
    expect(await screen.findByRole("heading", { name: "The app" })).toBeTruthy();
    expect(tries).toEqual(["fr"]);
  });

  it("says the connection is slow when the words take long, then opens by itself", async () => {
    let arrive = () => {};
    arrival = new Promise((resolve) => (arrive = resolve));
    const waits = vi.spyOn(globalThis, "setTimeout");
    const opened = await openApp();
    expect(holder.textContent).toBe("");
    const slow = waits.mock.calls.find(([, after]) => after === 5_000);
    waits.mockRestore();
    act(() => (slow?.[0] as () => void)());
    const said = screen.getByRole("status");
    expect(said.textContent).toContain("La connexion est lente. ROUTIQ s'ouvre dès que possible.");
    expect(said.textContent).toContain("The connection is slow. ROUTIQ opens as soon as it can.");

    arrive();
    expect(await screen.findByRole("heading", { name: "The app" })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    await opened();
  });
});
