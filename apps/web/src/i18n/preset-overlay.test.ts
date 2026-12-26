import i18next from "i18next";
import ICU from "i18next-icu";
import { describe, expect, it } from "vitest";
import type { TemplateCode } from "@routiq/contracts";
import { presetVocabularyFor, presetWords, TEMPLATE_CODES } from "@routiq/contracts";
import { allEn as en, allFr as fr, allPresets as PRESET_VOCABULARIES } from "../test/words.js";
import { FRENCH_AGREEMENT_KEYS } from "./presets/index.js";
import baseEn from "./locales/en.json";
import baseFr from "./locales/fr.json";
import importEn from "./locales/import.en.json";
import importFr from "./locales/import.fr.json";
import importTruckingEn from "./presets/import.trucking.en.json";
import importTruckingFr from "./presets/import.trucking.fr.json";
import { addWords, applyPresetVocabulary } from "./preset-overlay.js";

function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "object" && value !== null) {
      return flattenKeys(value as Record<string, unknown>, path);
    }
    return [path];
  });
}

function at(catalog: Record<string, unknown>, key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (acc, part) => (acc === undefined ? undefined : (acc as Record<string, unknown>)[part]),
      catalog,
    );
}

const LOCALES = ["fr", "en"] as const;
const BASE = { fr, en } as const;

/** A throwaway instance: the app-wide singleton must not bleed across files. */
function freshInstance(words: { fr: object; en: object } = BASE) {
  const instance = i18next.createInstance();
  void instance.use(ICU).init({
    lng: "fr-CM",
    fallbackLng: ["fr", "en"],
    resources: {
      fr: { translation: structuredClone(words.fr) },
      en: { translation: structuredClone(words.en) },
    },
    interpolation: { escapeValue: false },
    i18nFormat: { bindI18nStore: "added" },
  });
  return instance;
}

describe("preset overlays", () => {
  for (const preset of TEMPLATE_CODES) {
    describe(preset, () => {
      const overlay = PRESET_VOCABULARIES[preset];

      for (const locale of LOCALES) {
        it(`${locale}: every key exists in both base catalogs`, () => {
          for (const key of flattenKeys(overlay[locale])) {
            expect(at(fr, key), `${key} missing from base fr.json`).toBeTypeOf("string");
            expect(at(en, key), `${key} missing from base en.json`).toBeTypeOf("string");
          }
        });

        it(`${locale}: no message is empty`, () => {
          for (const key of flattenKeys(overlay[locale])) {
            expect(at(overlay[locale], key), key).toBeTruthy();
          }
        });

        it(`${locale}: no entry repeats the base wording`, () => {
          for (const key of flattenKeys(overlay[locale])) {
            expect(at(overlay[locale], key), `${key} is a no-op overlay entry`).not.toEqual(
              at(BASE[locale], key),
            );
          }
        });
      }

      it("fr and en overlay the same keys, besides French agreement", () => {
        const agreement = new Set(FRENCH_AGREEMENT_KEYS);
        const fr = flattenKeys(overlay.fr);
        expect(flattenKeys(overlay.en).sort()).toEqual(fr.filter((key) => !agreement.has(key)).sort());
        // Every preset's trip noun is masculine, so each one carries them all.
        expect(fr.filter((key) => agreement.has(key)).sort()).toEqual([...agreement].sort());
      });

      // An activity renamed to whatever French calls a leg would leave one
      // noun for two nested concepts — the reason the base catalog moved legs
      // from "trajet" to "étape". English is safe (Leg vs Trip), so this only
      // guards fr, and it reads the base leg labels so it follows a rename.
      it("fr: does not rename an activity to the base word for a leg", () => {
        const legLabels = new Set(
          ["activities.detail.legs", "activities.columns.legs"].map((key) => at(fr, key)),
        );
        for (const key of ["nav.activities", "activities.title"]) {
          const renamed = at(overlay.fr, key);
          if (renamed === undefined) continue;
          expect(legLabels.has(renamed), `${key} collides with the base leg label`).toBe(false);
        }
      });
    });
  }
});

// Trucks are "véhicule"/"vehicle" in the base catalog and in a bus company.
// A trucking company reads "camion"/"truck" everywhere, or it meets two words
// for the thing it works with.
describe("vehicle noun in a trucking company", () => {
  const VEHICLE = /v[eé]hicule|vehicle/i;
  const withoutPlaceholders = (message: string) => message.replace(/\{\w+(?=[,}])/g, "{");
  for (const locale of LOCALES) {
    it(`${locale}: no message says vehicle`, () => {
      const overlay = PRESET_VOCABULARIES.TRUCKING[locale];
      const offenders = flattenKeys(BASE[locale]).flatMap((key) => {
        const words = withoutPlaceholders(String(at(overlay, key) ?? at(BASE[locale], key)));
        return VEHICLE.test(words) ? [`${key}: ${words}`] : [];
      });
      expect(offenders).toEqual([]);
    });
  }
});

// The base catalog says "activité"/"activity"; each preset brings its own trip
// noun. A base string that names the trip itself shows one fleet the other's word.
const TRIP_NOUN = /\b(trajets?|voyages?|trips?|journeys?)\b/i;

describe("trip noun in the base catalog", () => {
  for (const locale of LOCALES) {
    it(`${locale}: every base string naming the trip is overlaid by every preset`, () => {
      const offenders = flattenKeys(BASE[locale])
        .filter((key) => TRIP_NOUN.test(String(at(BASE[locale], key))))
        .flatMap((key) =>
          TEMPLATE_CODES.filter(
            (preset) => at(PRESET_VOCABULARIES[preset][locale], key) === undefined,
          ).map((preset) => `${key} (${preset})`),
        );
      expect(offenders).toEqual([]);
    });
  }

  // The test above can't see a base string that slides back to "trip" once
  // every preset overlays it, yet a mixed fleet reads the base. The base
  // catalog therefore stays neutral, overlaid or not.
  // ICU select and plural case keys (`trip {Back to the activity}`) are code,
  // not words on screen; a placeholder (`Trip {number}`) is not a case key.
  const withoutCaseKeys = (message: string) => message.replace(/\b\w+\s*\{(?!\s*\w+\s*[,}])/g, "{");

  it("ignores ICU case keys but not a noun before a placeholder", () => {
    expect(TRIP_NOUN.test(withoutCaseKeys("{kind, select, trip {Back to the activity} other {Back}}"))).toBe(false);
    expect(TRIP_NOUN.test(withoutCaseKeys("Trip {number} · {type}"))).toBe(true);
    expect(TRIP_NOUN.test(withoutCaseKeys("{count, plural, one {# trip} other {# trips}}"))).toBe(true);
  });

  const tripNounOffenders = (catalog: Record<string, unknown>) =>
    flattenKeys(catalog)
      .filter((key) => TRIP_NOUN.test(withoutCaseKeys(String(at(catalog, key)))))
      .map((key) => `${key}: ${String(at(catalog, key))}`);

  it("checks every section of the catalog, not only the trip's own (#442)", () => {
    const catalog = {
      finance: { entries: { detail: { tripLink: "Trip {number}" } } },
      history: { event: { started: "Trip started" } },
      vehicle: { money: { forTrip: "For trip {ref}" } },
    };
    expect(tripNounOffenders(catalog)).toEqual([
      "finance.entries.detail.tripLink: Trip {number}",
      "history.event.started: Trip started",
      "vehicle.money.forTrip: For trip {ref}",
    ]);
  });

  for (const locale of LOCALES) {
    it(`${locale}: no string in the base catalog names the trip`, () => {
      expect(tripNounOffenders(BASE[locale])).toEqual([]);
    });
  }

  // French has a word per fleet, so an overlay copied from the other preset
  // shows up as the other fleet's noun.
  const FOREIGN_TRIP_NOUN: Record<TemplateCode, RegExp> = {
    TRUCKING: /\bvoyages?\b/i,
    PASSENGER_TRANSPORT: /\btrajets?\b/i,
  };
  for (const preset of TEMPLATE_CODES) {
    it(`fr: the ${preset} overlay never names the other fleet's trip`, () => {
      const overlay = PRESET_VOCABULARIES[preset].fr;
      const offenders = flattenKeys(overlay).filter((key) =>
        FOREIGN_TRIP_NOUN[preset].test(String(at(overlay, key))),
      );
      expect(offenders).toEqual([]);
    });
  }
});

// #589: base strings without an overlay still said "activité"/"activity" in a
// trucking or passenger workspace. The base noun for a trip is the activity,
// so every base string that names it is overlaid by every preset, unless it
// names something else.
const ACTIVITY_NOUN = /activit/i;
const NOT_THE_TRIP: Record<string, string> = {
  "errors.PRESET_DISABLED": "the preset, the kind of fleet a workspace runs",
  "errors.PRESET_ALREADY_SET": "the preset, the kind of fleet a workspace runs",
  "errors.LAST_PRESET": "the preset, the kind of fleet a workspace runs",
};

describe("activity noun in the base catalog", () => {
  const visible = (message: string) =>
    message.replace(/\b\w+\s*\{(?!\s*\w+\s*[,}])/g, "{").replace(/\{\s*\w+\s*[,}]/g, "{");

  for (const locale of LOCALES) {
    it(`${locale}: every base string naming the activity is overlaid by every preset`, () => {
      const offenders = flattenKeys(BASE[locale])
        .filter((key) => ACTIVITY_NOUN.test(visible(String(at(BASE[locale], key)))))
        .filter((key) => !(key in NOT_THE_TRIP))
        .flatMap((key) =>
          TEMPLATE_CODES.filter(
            (preset) => at(PRESET_VOCABULARIES[preset][locale], key) === undefined,
          ).map((preset) => `${key} (${preset})`),
        );
      expect(offenders).toEqual([]);
    });

    it(`${locale}: no overlay names the activity`, () => {
      const offenders = TEMPLATE_CODES.flatMap((preset) => {
        const overlay = PRESET_VOCABULARIES[preset][locale];
        return flattenKeys(overlay)
          .filter((key) => ACTIVITY_NOUN.test(visible(String(at(overlay, key)))))
          .map((key) => `${key} (${preset})`);
      });
      expect(offenders).toEqual([]);
    });
  }

  it("keeps the allow-list to base strings that still name the activity", () => {
    for (const key of Object.keys(NOT_THE_TRIP)) {
      for (const locale of LOCALES) {
        expect(String(at(BASE[locale], key)), `${locale} ${key}`).toMatch(ACTIVITY_NOUN);
      }
    }
  });
});

describe("presetVocabularyFor", () => {
  it("returns nothing while /v1/me is loading", () => {
    expect(presetVocabularyFor(undefined)).toBeUndefined();
  });

  it("returns nothing for a workspace with no preset", () => {
    expect(presetVocabularyFor([])).toBeUndefined();
  });

  it("returns the only enabled preset", () => {
    expect(presetVocabularyFor(["TRUCKING"])).toBe("TRUCKING");
    expect(presetVocabularyFor(["PASSENGER_TRANSPORT"])).toBe("PASSENGER_TRANSPORT");
  });

  it("keeps the base vocabulary for a mixed fleet", () => {
    expect(presetVocabularyFor(["TRUCKING", "PASSENGER_TRANSPORT"])).toBeUndefined();
  });
});

describe("the words the server writes in the Money file", () => {
  it.each<[TemplateCode[]]>([[[]], ...TEMPLATE_CODES.map((code): [TemplateCode[]] => [[code]]), [[...TEMPLATE_CODES]]])(
    "are the ones on screen for a company of %j",
    (presets) => {
      const instance = freshInstance();
      applyPresetVocabulary(instance, presetVocabularyFor(presets));
      for (const lng of ["fr", "en"] as const) {
        const words = presetWords(presets, lng);
        expect(words.vehicle).toBe(instance.t("finance.entries.detail.truck", { lng }));
        expect(words.noVehicle).toBe(instance.t("finance.entries.detail.noTruck", { lng }));
        expect(words.noVehicle).toBe(instance.t("finance.entries.filters.noVehicle", { lng }));
        expect(`${words.trip} 12`).toBe(instance.t("finance.entries.detail.tripLink", { lng, number: "12" }));
      }
    },
  );
});

describe("applyPresetVocabulary", () => {
  it("renames the chrome of a single-preset workspace", () => {
    const instance = freshInstance();

    applyPresetVocabulary(instance, presetVocabularyFor(["TRUCKING"]));
    expect(instance.t("nav.assets")).toBe("Camions");
    expect(instance.t("activities.title")).toBe("Trajets");
    expect(instance.t("activities.record.sections.vehicle")).toBe("Camion, chauffeur et horaires");
    expect(instance.t("activities.record.segments.add")).toBe("Ajouter une remorque ou un deuxième camion");

    applyPresetVocabulary(instance, presetVocabularyFor(["PASSENGER_TRANSPORT"]));
    expect(instance.t("nav.assets")).toBe("Véhicules");
    expect(instance.t("activities.record.sections.vehicle")).toBe("Véhicule, chauffeur et horaires");
    expect(instance.t("activities.columns.primaryAsset")).toBe("Véhicule");
  });

  it("names the trip in each fleet's own word in the money card's scope sentences", () => {
    const instance = freshInstance();

    for (const [preset, word] of [
      ["TRUCKING", "ce trajet"],
      ["PASSENGER_TRANSPORT", "ce voyage"],
    ] as const) {
      applyPresetVocabulary(instance, presetVocabularyFor([preset]));
      expect(instance.t("activities.detail.moneySummary.ownOnly", { lng: "fr" }), preset).toContain(word);
      expect(instance.t("activities.detail.moneySummary.branchOnly", { lng: "fr" }), preset).toContain(word);
      expect(instance.t("activities.detail.moneySummary.ownOnly", { lng: "en" }), preset).toContain("this trip");
    }
  });

  it("names the trip in each fleet's own word on the trip sheet", () => {
    const instance = freshInstance();

    // A mixed fleet sees the sheet-type tabs and the base words, so neither
    // may borrow one preset's trip noun.
    for (const lng of LOCALES) {
      for (const key of [
        "assets.form.templates.PASSENGER_TRANSPORT",
        "assets.form.templates.TRUCKING",
        "activities.record.entries.attributeHint",
      ]) {
        expect(instance.t(key, { lng }), `${key} ${lng}`).not.toMatch(TRIP_NOUN);
      }
    }
    expect(instance.t("assets.form.templates.PASSENGER_TRANSPORT", { lng: "fr" })).toBe(
      "Transport de voyageurs",
    );

    for (const [preset, word] of [
      ["TRUCKING", "non au trajet"],
      ["PASSENGER_TRANSPORT", "non au voyage"],
    ] as const) {
      applyPresetVocabulary(instance, preset);
      expect(instance.t("activities.record.entries.attributeHint", { lng: "fr" }), preset).toContain(word);
      expect(instance.t("activities.record.entries.attributeHint", { lng: "en" }), preset).toContain(
        "rather than the trip",
      );
    }
  });

  it("names the trip in each fleet's own word in the vehicle workspace", () => {
    const instance = freshInstance();
    const trip = (lng: "fr" | "en") => ({
      tab: instance.t("vehicle.tabs.trips", { lng }),
      empty: instance.t("vehicle.trips.empty", { lng }),
      row: instance.t("vehicle.trips.tripNumber", { number: 12, lng }),
      open: instance.t("vehicle.trips.openFull", { lng }),
    });

    expect(trip("fr")).toEqual({
      tab: "Activités",
      empty: "Aucune activité pour l'instant. Démarrez-en une quand le véhicule quitte le dépôt.",
      row: "Activité 12",
      open: "Ouvrir l'activité complète",
    });
    expect(trip("en").row).toBe("Activity 12");

    applyPresetVocabulary(instance, "TRUCKING");
    expect(trip("fr")).toEqual({
      tab: "Trajets",
      empty: "Aucun trajet pour l'instant. Démarrez-en un quand le camion quitte le dépôt.",
      row: "Trajet 12",
      open: "Ouvrir le trajet complet",
    });
    expect(trip("en").row).toBe("Trip 12");

    applyPresetVocabulary(instance, "PASSENGER_TRANSPORT");
    expect(trip("fr")).toEqual({
      tab: "Voyages",
      empty: "Aucun voyage pour l'instant. Démarrez-en un quand le véhicule quitte le dépôt.",
      row: "Voyage 12",
      open: "Ouvrir le voyage complet",
    });
    expect(trip("en").row).toBe("Trip 12");
  });

  it("keeps the branch-empty hint in each fleet's own word for a vehicle", () => {
    const instance = freshInstance();

    // The base catalog had leaked "véhicule" here while every other base asset
    // string said "actif", which left passenger transport nothing to overlay.
    expect(instance.t("assets.branchEmptyHint")).toBe(
      "Aucun actif n'est rattaché à cette agence.",
    );

    applyPresetVocabulary(instance, "TRUCKING");
    expect(instance.t("assets.branchEmptyHint")).toBe(
      "Aucun camion n'est rattaché à cette agence.",
    );

    applyPresetVocabulary(instance, "PASSENGER_TRANSPORT");
    expect(instance.t("assets.branchEmptyHint")).toBe(
      "Aucun véhicule n'est rattaché à cette agence.",
    );
  });

  // #653: a start now returns these, so they speak the fleet's words.
  it("names the trip and the truck in each fleet's own word in a start's warnings", () => {
    const instance = freshInstance();
    const warnings = (lng: "fr" | "en") =>
      ["DRIVER_DOUBLE_BOOKED", "TRIP_STARTED_AFTER_CANCELLATION", "VEHICLE_GROUNDED"].map((code) =>
        instance.t(`warnings.${code}`, { lng }),
      );

    applyPresetVocabulary(instance, "TRUCKING");
    expect(warnings("fr")).toEqual([
      "Ce chauffeur est déjà prévu sur un autre trajet au même moment.",
      "Ce trajet avait été annulé, mais il a été démarré hors connexion. Il est de nouveau en cours.",
      "Ce camion est à l'arrêt en ce moment. Il doit être remis en route avant de partir.",
    ]);
    expect(warnings("en")).toEqual([
      "This driver is already booked on another trip at the same time.",
      "This trip had been cancelled, but it was started offline. It is running again.",
      "This truck is off the road right now. It must be put back on the road before it leaves.",
    ]);

    applyPresetVocabulary(instance, "PASSENGER_TRANSPORT");
    expect(warnings("fr")).toEqual([
      "Ce chauffeur est déjà prévu sur un autre voyage au même moment.",
      "Ce voyage avait été annulé, mais il a été démarré hors connexion. Il est de nouveau en cours.",
      "Ce véhicule est à l'arrêt en ce moment. Il doit être remis en route avant de partir.",
    ]);
    expect(warnings("en")).toEqual([
      "This driver is already booked on another trip at the same time.",
      "This trip had been cancelled, but it was started offline. It is running again.",
      "This vehicle is off the road right now. It must be put back on the road before it leaves.",
    ]);
  });

  it("renames the vehicle inside the workshop too", () => {
    const instance = freshInstance();

    expect(instance.t("maintenance.fields.asset")).toBe("Actif");

    applyPresetVocabulary(instance, "TRUCKING");
    expect(instance.t("maintenance.fields.asset")).toBe("Camion");
    expect(instance.t("maintenance.detail.unavailableTitle")).toBe("Camion à l'arrêt");

    applyPresetVocabulary(instance, "PASSENGER_TRANSPORT");
    expect(instance.t("maintenance.workOrders.columns.asset")).toBe("Véhicule");
    expect(instance.t("maintenance.notify.success.assetReleased")).toBe(
      "Véhicule remis en route",
    );
  });

  // The work-order sheet reads its timeline labels out of `history.event.*`,
  // so an unrenamed event would contradict the columns beside it.
  it("renames the vehicle in the chronologie's shared event labels", () => {
    const instance = freshInstance();

    applyPresetVocabulary(instance, "TRUCKING");
    expect(instance.t("history.event.work_order-asset_released", { who: "Awa" })).toBe(
      "Awa a remis le camion en route",
    );

    applyPresetVocabulary(instance, "PASSENGER_TRANSPORT");
    expect(instance.t("history.event.asset_availability-opened", { who: "Awa" })).toBe(
      "Awa a mis le véhicule à l'arrêt",
    );
  });

  // #564: the record history read "Activité clôturée" in a trucking workspace.
  // The trip's own history events name it in the fleet's word, agreeing in French.
  it("names the trip in each fleet's own word in the record history", () => {
    const instance = freshInstance();
    const events = (lng: "fr" | "en") =>
      ["created", "closed", "reopened"].map((event) => instance.t(`history.event.activity-${event}`, { lng, who: "Awa" }));

    expect(events("fr")).toEqual(["Awa a créé l'activité", "Awa a clôturé l'activité", "Awa a rouvert l'activité"]);
    expect(events("en")).toEqual(["Awa created the activity", "Awa closed the activity", "Awa reopened the activity"]);

    for (const [preset, noun] of [
      ["TRUCKING", "trajet"],
      ["PASSENGER_TRANSPORT", "voyage"],
    ] as const) {
      applyPresetVocabulary(instance, preset);
      expect(events("fr"), preset).toEqual([`Awa a créé le ${noun}`, `Awa a clôturé le ${noun}`, `Awa a rouvert le ${noun}`]);
      expect(events("en"), preset).toEqual(["Awa created the trip", "Awa closed the trip", "Awa reopened the trip"]);
    }
  });

  // The form's title is its breadcrumb and the Trips button: renaming only the
  // title, or only one preset, would leave the page disagreeing with its submit.
  it("keeps the trip form's title in step with its submit in every preset", () => {
    const instance = freshInstance();
    const words = {
      TRUCKING: [
        ["fr", "Saisir un trajet", "Enregistrer le trajet"],
        ["en", "Record a trip", "Record trip"],
      ],
      PASSENGER_TRANSPORT: [
        ["fr", "Saisir un voyage", "Enregistrer le voyage"],
        ["en", "Record a trip", "Record trip"],
      ],
    } as const;

    for (const preset of TEMPLATE_CODES) {
      applyPresetVocabulary(instance, preset);
      for (const [lng, title, submit] of words[preset]) {
        expect(instance.t("commands.record-journey-sheet.label", { lng }), `${preset} ${lng}`).toBe(title);
        expect(instance.t("commands.record-journey-sheet.submit", { lng }), `${preset} ${lng}`).toBe(submit);
      }
    }
  });

  // Activité is feminine, Trajet and Voyage masculine: the closed and complete
  // words agree with the noun on screen, in French only (#143).
  it("makes the trip's closed and complete words agree with the noun on screen", () => {
    const instance = freshInstance();
    const words = (lng: "fr" | "en") => ({
      status: instance.t("activities.status.CLOSED", { lng }),
      chip: instance.t("activities.state.closed", { lng }),
      chipWithGaps: instance.t("activities.state.closedWithGaps", { count: 2, lng }),
      complete: instance.t("activities.completeness.COMPLETE", { lng }),
      withExceptions: instance.t("activities.completeness.COMPLETE_WITH_EXCEPTIONS", { lng }),
      closedAt: instance.t("activities.detail.closedAt", { date: "04/10/2026", lng }),
      gapsNote: instance.t("vehicle.trips.gapsNote", { count: 2, lng }).split(".")[0],
    });
    const english = words("en");

    expect(words("fr")).toEqual({
      status: "Clôturée",
      chip: "Clôturée",
      chipWithGaps: "Clôturée, il manque 2 éléments",
      complete: "Complète",
      withExceptions: "Clôturée avec réserves",
      closedAt: "Clôturée le 04/10/2026",
      gapsNote: "Clôturée avec 2 manques",
    });
    for (const preset of TEMPLATE_CODES) {
      applyPresetVocabulary(instance, preset);
      expect(words("fr"), preset).toEqual({
        status: "Clôturé",
        chip: "Clôturé",
        chipWithGaps: "Clôturé, il manque 2 éléments",
        complete: "Complet",
        withExceptions: "Clôturé avec réserves",
        closedAt: "Clôturé le 04/10/2026",
        gapsNote: "Clôturé avec 2 manques",
      });
      expect(words("en"), preset).toEqual(english);
    }
  });

  it("leaves a mixed fleet on the base vocabulary", () => {
    const instance = freshInstance();

    applyPresetVocabulary(instance, presetVocabularyFor(["TRUCKING", "PASSENGER_TRANSPORT"]));
    expect(instance.t("nav.assets")).toBe("Actifs");
    expect(instance.t("activities.title")).toBe("Activités");
  });

  it("restores the base vocabulary when the overlay is cleared", () => {
    const instance = freshInstance();

    applyPresetVocabulary(instance, "TRUCKING");
    applyPresetVocabulary(instance, undefined);

    expect(instance.t("nav.assets")).toBe("Actifs");
    expect(instance.t("commands.register-asset.submit")).toBe("Enregistrer l'actif");
  });

  it("survives a language switch", async () => {
    const instance = freshInstance();
    applyPresetVocabulary(instance, "PASSENGER_TRANSPORT");

    await instance.changeLanguage("en");
    expect(instance.t("nav.assets")).toBe("Vehicles");
    expect(instance.t("activities.title")).toBe("Trips");
  });

  it("keeps ICU placeholders intact", () => {
    const instance = freshInstance();
    applyPresetVocabulary(instance, "TRUCKING");

    expect(instance.t("home.cards.assets.description", { count: 3 })).toBe(
      "sur 3 camions enregistrés",
    );
    expect(instance.t("activities.record.entries.rowAttribute", { position: 2 })).toBe(
      "Compter la ligne 2 dans ce trajet",
    );
    expect(instance.t("activities.actions.addLegHint", { legNo: 3 })).toBe(
      "Étape n° 3 de ce trajet.",
    );
  });

  it("keeps its words when a page brings its own words later, and gives those back once cleared", () => {
    const instance = freshInstance({ fr: baseFr, en: baseEn });
    applyPresetVocabulary(instance, "TRUCKING");
    addWords(
      instance,
      { fr: importFr, en: importEn },
      { TRUCKING: { fr: importTruckingFr, en: importTruckingEn } },
    );
    expect(instance.t("imports.kinds.VEHICLES.title")).toBe("Camions");
    expect(instance.t("imports.loading")).toBe(importFr.imports.loading);

    applyPresetVocabulary(instance, undefined);
    expect(instance.t("imports.kinds.VEHICLES.title")).toBe(importFr.imports.kinds.VEHICLES.title);
  });

  it("covers every preset code", () => {
    expect(Object.keys(PRESET_VOCABULARIES).sort()).toEqual(
      ([...TEMPLATE_CODES] as TemplateCode[]).sort(),
    );
  });
});

// French takes the singular for 0 ("0 camion sur 6"), and a document type's
// gender is unknown, so no participle agrees with it.
describe("French counts and document words", () => {
  const fleets = [
    [undefined, "véhicule"],
    ["TRUCKING", "camion"],
    ["PASSENGER_TRANSPORT", "véhicule"],
  ] as const;

  for (const [preset, vehicle] of fleets) {
    it(`keeps a count of 0 singular (${preset ?? "base"})`, () => {
      const instance = freshInstance();
      if (preset !== undefined) applyPresetVocabulary(instance, preset);
      const t = (key: string, values: Record<string, unknown>) => instance.t(key, { lng: "fr", ...values });

      expect(t("assets.overview.km.some", { known: 0, total: 6, missing: 2 })).toContain(`pour 0 ${vehicle} sur 6 :`);
      expect(t("assets.overview.km.some", { known: 4, total: 6, missing: 2 })).toContain(`pour 4 ${vehicle}s sur 6 :`);
    });
  }

  it("keeps the week columns and the to-do counts singular for 0 and 1", () => {
    const instance = freshInstance();
    const t = (key: string, values: Record<string, unknown>) => instance.t(key, { lng: "fr", ...values });

    expect(t("activities.overview.weeks.column", { week: "3 nov.", started: 0, closed: 2 })).toBe(
      "Semaine du 3 nov. : 0 démarrage, 2 clôtures",
    );
    expect(t("activities.overview.todo.noFuel", { count: 1 })).toBe("1 clôture sans carburant");
    expect(t("activities.overview.todo.noKm", { count: 1 })).toBe("1 clôture sans km");
  });

  it("names an expired document without agreeing with its type", () => {
    const instance = freshInstance();
    const t = (key: string, values: Record<string, unknown>) => instance.t(key, { lng: "fr", ...values });

    expect(t("dashboard.todo.rows.DOCUMENT_EXPIRED.title", { asset: "DLA-T-001", type: "Assurance" })).toBe(
      "DLA-T-001 : Assurance, date dépassée",
    );
    expect(t("vehicle.documents.expiredOn", { type: "Visite technique", date: "3 mai 2026" })).toBe(
      "Visite technique : fin de validité le 3 mai 2026.",
    );
  });
});
