import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import importEn from "../i18n/locales/import.en.json";
import importFr from "../i18n/locales/import.fr.json";
import importTruckingEn from "../i18n/presets/import.trucking.en.json";
import importTruckingFr from "../i18n/presets/import.trucking.fr.json";
import { PRESET_VOCABULARIES } from "../i18n/presets/index.js";
import truckingEn from "../i18n/presets/trucking.en.json";
import truckingFr from "../i18n/presets/trucking.fr.json";

/** Every word of the app: the catalog each page loads, and the words that travel with their own pages. */
export const allFr = { ...fr, imports: { ...fr.imports, ...importFr.imports } };
export const allEn = { ...en, imports: { ...en.imports, ...importEn.imports } };

export const allTruckingFr = { ...truckingFr, ...importTruckingFr };
export const allTruckingEn = { ...truckingEn, ...importTruckingEn };
export const allPresets = { ...PRESET_VOCABULARIES, TRUCKING: { fr: allTruckingFr, en: allTruckingEn } };
