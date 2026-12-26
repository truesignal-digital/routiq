import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import importEn from "../i18n/locales/import.en.json";
import importFr from "../i18n/locales/import.fr.json";

/** Every word of the app: the catalog each page loads, and the words that travel with their own pages. */
export const allFr = { ...fr, imports: { ...fr.imports, ...importFr.imports } };
export const allEn = { ...en, imports: { ...en.imports, ...importEn.imports } };
