import { i18n } from "@/i18n/index.js";
import en from "@/i18n/locales/import.en.json";
import fr from "@/i18n/locales/import.fr.json";
import { addWords } from "@/i18n/preset-overlay.js";

// Imported for its effect by whatever draws an import, so the words travel with those pages.
addWords(i18n, { fr, en });
