// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { LANGUAGE_STORAGE_KEY } from "./src/i18n/language.js";
import { startLanguage, startLanguageScript } from "./start-language.js";

const FILES = { fr: "/static/fr-a1.js", en: "/static/en-b2.js" };

/** Runs the head script as the browser would, and names what it starts downloading. */
function downloads(): (string | null)[] {
  const holder = document.createElement("div");
  holder.innerHTML = startLanguageScript(FILES);
  const written = holder.querySelector("script");
  if (written === null) throw new Error("no script");
  vi.spyOn(document, "currentScript", "get").mockReturnValue(written);
  new Function(written.textContent)();
  return [...document.head.querySelectorAll('link[rel="modulepreload"]')].map((link) => link.getAttribute("href"));
}

afterEach(() => {
  document.head.innerHTML = "";
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the script in index.html", () => {
  it("starts French alone on a first visit, and for a value the app does not offer", () => {
    expect(downloads()).toEqual([FILES.fr]);
    document.head.innerHTML = "";
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");
    expect(downloads()).toEqual([FILES.fr]);
  });

  it("starts English alone on a device that chose it", () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
    expect(downloads()).toEqual([FILES.en]);
  });

  it("starts French when storage refuses to be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(downloads()).toEqual([FILES.fr]);
  });
});

describe("the build step", () => {
  const PAGE = "<head>\n    <!-- start-language -->\n</head>";
  const chunk = (fileName: string, moduleIds: string[], imports: string[] = [], isEntry = false) => [fileName, { type: "chunk", fileName, moduleIds, imports, isEntry }] as const;
  const locale = (language: string) => `/app/src/i18n/locales/${language}.json`;
  const run = (html: string, bundle?: Record<string, unknown>) => {
    const hook = startLanguage().transformIndexHtml as unknown as { handler: (html: string, context: { bundle?: unknown }) => string };
    return hook.handler(html, { bundle });
  };

  it("names each language's file", () => {
    const html = run(PAGE, Object.fromEntries([chunk("static/index.js", ["/app/src/main.tsx"], ["static/shared.js"], true), chunk("static/shared.js", []), chunk("static/fr.js", [locale("fr")], ["static/shared.js"]), chunk("static/en.js", [locale("en")])]));
    expect(html).toContain(`data-start-languages='{"fr":"/static/fr.js","en":"/static/en.js"}'`);
    expect(html).not.toContain("<!--");
  });

  it("stops the build when a static import puts a language back in the first load", () => {
    const bundle = Object.fromEntries([chunk("static/index.js", [locale("en")], [], true), chunk("static/fr.js", [locale("fr")])]);
    expect(() => run(PAGE, bundle)).toThrow(/en\.json is in the first load/);
  });

  it("stops the build when a language waits for another late file, or the marker is gone", () => {
    const bundle = Object.fromEntries([chunk("static/index.js", [], [], true), chunk("static/late.js", []), chunk("static/fr.js", [locale("fr")], ["static/late.js"]), chunk("static/en.js", [locale("en")])]);
    expect(() => run(PAGE, bundle)).toThrow(/static\/late\.js/);
    expect(() => run("<head></head>", bundle)).toThrow(/start-language/);
  });

  it("leaves nothing behind on the dev server", () => {
    expect(run(PAGE)).toBe("<head>\n</head>");
  });
});
