import i18next, { type i18n as I18n } from "i18next";
import ICU from "i18next-icu";
import { initReactI18next } from "react-i18next";
import { z } from "zod";
import { readStoredLanguage } from "@/i18n/language";
import { makeZodErrorMap } from "@/i18n/zod-error-map";
import en from "./locales/en.json";
import fr from "./locales/fr.json";

export const i18n: I18n = i18next.createInstance();

// Registered before init, which switches to the start language synchronously.
i18n.on("languageChanged", (language) => {
  document.documentElement.lang = language;
  z.config(language.startsWith("en") ? z.locales.en() : z.locales.fr());
});

void i18n
  .use(ICU)
  .use(initReactI18next)
  .init({
    lng: readStoredLanguage(),
    fallbackLng: ["fr", "en"],
    resources: { fr: { translation: fr }, en: { translation: en } },
    interpolation: { escapeValue: false },
  });

z.config({ customError: makeZodErrorMap((key, options) => i18n.t(key, options ?? {})) });
