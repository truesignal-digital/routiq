import type { i18n as I18n } from "i18next";
import type { TemplateCode } from "@routiq/contracts";
import { loadCatalog, loadedCatalogs, type CatalogLanguage } from "./catalogs.js";
import { PRESET_VOCABULARIES } from "./presets/index.js";

const NAMESPACE = "translation";

/**
 * The company's preset, so a language downloaded later gets its words too. Kept
 * by the store the words live in: `useTranslation` hands out its own copy of
 * the instance, with the same store.
 */
const presets = new WeakMap<I18n["store"], TemplateCode>();

/**
 * Swaps the active terminology overlay on the shared resource store.
 *
 * Every language downloaded so far is overlaid. Restoring the base catalog
 * (rather than removing a bundle) is what clears a previous overlay: the
 * overlay shares the `translation` namespace with the base catalog, and its
 * keys are a strict subset of it, so re-adding the base resets every overlaid
 * string.
 */
export function applyPresetVocabulary(i18n: I18n, preset: TemplateCode | undefined): void {
  if (preset === undefined) presets.delete(i18n.store);
  else presets.set(i18n.store, preset);
  for (const [language, base] of loadedCatalogs()) {
    i18n.addResourceBundle(language, NAMESPACE, base, true, true);
    if (preset !== undefined) i18n.addResourceBundle(language, NAMESPACE, PRESET_VOCABULARIES[preset][language], true, true);
  }
}

/** Downloads a language if it is not here yet and hands i18n its words, in the company's vocabulary. */
export async function addLanguage(i18n: I18n, language: CatalogLanguage, beforeReload?: () => void): Promise<void> {
  await loadCatalog(language, beforeReload);
  if (!i18n.hasResourceBundle(language, NAMESPACE)) applyPresetVocabulary(i18n, presets.get(i18n.store));
}
