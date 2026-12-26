import { i18n } from "@/i18n/index.js";
import en from "@/i18n/locales/import.en.json";
import fr from "@/i18n/locales/import.fr.json";
import { addWords } from "@/i18n/preset-overlay.js";
import truckingEn from "@/i18n/presets/import.trucking.en.json";
import truckingFr from "@/i18n/presets/import.trucking.fr.json";

// Imported for its effect by whatever draws an import, so the words travel with those pages.
addWords(i18n, { fr, en }, { TRUCKING: { fr: truckingFr, en: truckingEn } });
