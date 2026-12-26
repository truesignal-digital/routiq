import { lazyFile, type LazyFile } from "../shell/lazy-file.js";
import type { AppLanguage } from "./language.js";

export type CatalogLanguage = "fr" | "en";
export type Catalog = Record<string, unknown>;

export const catalogOf = (language: AppLanguage): CatalogLanguage => (language === "en" ? "en" : "fr");

/** Where the build put each language's file: index.html says so (`apps/web/start-language.ts`), the dev server does not. */
function address(language: CatalogLanguage): string | undefined {
  const written = document.querySelector<HTMLScriptElement>("script[data-start-languages]")?.dataset["startLanguages"];
  return written === undefined ? undefined : (JSON.parse(written) as Record<CatalogLanguage, string>)[language];
}

/** The only place that imports the catalogs: a static import anywhere puts both languages back in the first load. */
const FILES: Record<CatalogLanguage, LazyFile<{ default: Catalog }>> = {
  fr: lazyFile(() => import("./locales/fr.json"), { address: () => address("fr") }),
  en: lazyFile(() => import("./locales/en.json"), { address: () => address("en") }),
};

/** A language's words did not arrive. `needsReload`: only a new page can fetch them. */
export class CatalogLoadError extends Error {
  readonly needsReload: boolean;
  constructor(cause: unknown, needsReload: boolean) {
    super("A language's words could not be loaded", { cause });
    this.name = "CatalogLoadError";
    this.needsReload = needsReload;
  }
}

/** Downloads one language's words. Reloads the page instead when a deploy replaced the files; `beforeReload` runs first. */
export async function loadCatalog(language: CatalogLanguage, beforeReload?: () => void): Promise<void> {
  const file = FILES[language];
  try {
    await file.load();
  } catch (cause) {
    throw new CatalogLoadError(cause, (await file.explain(beforeReload)).needsReload);
  }
}

/** The base wording of every language downloaded so far. Read only: i18next is always given a copy. */
export function loadedCatalogs(): [CatalogLanguage, Catalog][] {
  return (["fr", "en"] as const).flatMap((language) => {
    const words = FILES[language].loaded?.default;
    return words === undefined ? [] : [[language, words]];
  });
}
