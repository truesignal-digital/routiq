import type { i18n as I18n } from "i18next";
import { catalogOf } from "./catalogs.js";
import { storeLanguage, type AppLanguage } from "./language.js";
import { addLanguage } from "./preset-overlay.js";

/**
 * The pick on My settings: downloaded, then remembered for the next load and
 * shown. Rejects when the words do not arrive, and then changes nothing: a
 * remembered language that cannot be downloaded would keep the next load shut.
 */
export async function chooseLanguage(i18n: I18n, language: AppLanguage): Promise<void> {
  await addLanguage(i18n, catalogOf(language), () => storeLanguage(language));
  storeLanguage(language);
  await i18n.changeLanguage(language);
}
