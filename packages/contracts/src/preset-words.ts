import type { TemplateCode } from "./templates.js";

/**
 * The preset whose vocabulary a workspace speaks, or `undefined` for the base
 * wording. A workspace enables a SET of presets (ADR-0004); only a
 * single-preset workspace gets renamed, because a mixed fleet must not be told
 * its buses are "Camions".
 */
export function presetVocabularyFor(enabledPresets: readonly TemplateCode[] | undefined): TemplateCode | undefined {
  if (enabledPresets === undefined || enabledPresets.length !== 1) return undefined;
  return enabledPresets[0];
}

/** The nouns a preset renames, for what the server writes itself (the Money workbook). */
export interface PresetWords {
  vehicle: string;
  noVehicle: string;
  trip: string;
}

/** The web's catalogues say the same words; `preset-overlay.test.ts` fails when one side changes alone. */
const PRESET_WORDS: Readonly<Record<TemplateCode | "BASE", Readonly<Record<"fr" | "en", PresetWords>>>> = {
  BASE: {
    fr: { vehicle: "Véhicule", noVehicle: "Aucun véhicule", trip: "Activité" },
    en: { vehicle: "Vehicle", noVehicle: "No vehicle", trip: "Activity" },
  },
  TRUCKING: {
    fr: { vehicle: "Camion", noVehicle: "Aucun camion", trip: "Trajet" },
    en: { vehicle: "Truck", noVehicle: "No truck", trip: "Trip" },
  },
  PASSENGER_TRANSPORT: {
    fr: { vehicle: "Véhicule", noVehicle: "Aucun véhicule", trip: "Voyage" },
    en: { vehicle: "Vehicle", noVehicle: "No vehicle", trip: "Trip" },
  },
};

export function presetWords(enabledPresets: readonly TemplateCode[] | undefined, language: "fr" | "en"): PresetWords {
  return PRESET_WORDS[presetVocabularyFor(enabledPresets) ?? "BASE"][language];
}
