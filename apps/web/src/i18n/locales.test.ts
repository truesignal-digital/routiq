import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { COMMAND_QUEUEABILITY } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import { commandLabelKeys, COMMAND_INTENTS, type CommandLabelRef } from "../commands/labels.js";
import { NOTIFY_KINDS } from "../lib/notify.js";
import { allEn as en, allFr as fr, allTruckingEn as truckingEn, allTruckingFr as truckingFr } from "../test/words.js";
import printEn from "./locales/print.en.json";
import printFr from "./locales/print.fr.json";
import passengerEn from "./presets/passenger-transport.en.json";
import passengerFr from "./presets/passenger-transport.fr.json";
import baseFr from "./locales/fr.json";

function flattenEntries(obj: Record<string, unknown>, prefix = ""): [string, string][] {
  return Object.entries(obj).flatMap(([key, value]): [string, string][] => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "object" && value !== null) {
      return flattenEntries(value as Record<string, unknown>, path);
    }
    return [[path, String(value)]];
  });
}

/** The words a reader sees: ICU select keys and argument names removed, case text kept. */
function visibleWords(message: string): string {
  return message
    .replace(/([,}])\s*[\w=]+\s*\{/g, "$1«")
    .replace(/\{\s*\w+\s*(?=[,}])/g, "{");
}

function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "object" && value !== null) {
      return flattenKeys(value as Record<string, unknown>, path);
    }
    return [path];
  });
}

function lookup(catalog: unknown, key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (acc, part) =>
        typeof acc === "object" && acc !== null ? (acc as Record<string, unknown>)[part] : undefined,
      catalog,
    );
}

/** What i18next does with a list of keys: the first one the catalog holds. */
function resolve(catalog: unknown, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = lookup(catalog, key);
    if (typeof value === "string") return value;
  }
  return undefined;
}

const CATALOGS = [
  ["fr", fr],
  ["en", en],
] as const;
/** The app's words, and those of the printed copies, which load apart from them. */
const EVERY_CATALOG = [...CATALOGS, ["print.fr", printFr], ["print.en", printEn]] as const;

describe("locale catalogs", () => {
  it("fr and en expose exactly the same keys", () => {
    expect(flattenKeys(en).sort()).toEqual(flattenKeys(fr).sort());
    expect(flattenKeys(printEn).sort()).toEqual(flattenKeys(printFr).sort());
  });

  it("every notify kind has a root generic line to fall back on", () => {
    for (const [, catalog] of CATALOGS) {
      for (const kind of NOTIFY_KINDS) {
        expect(lookup(catalog, `notify.${kind}.generic`), kind).toEqual(expect.any(String));
      }
    }
  });

  it("no message is an empty string", () => {
    for (const [, catalog] of EVERY_CATALOG) {
      for (const key of flattenKeys(catalog)) {
        expect(lookup(catalog, key), key).toBeTruthy();
      }
    }
  });

  it("does not contain i18next-style interpolation", () => {
    for (const [locale, catalog] of EVERY_CATALOG) {
      expect(JSON.stringify(catalog), locale).not.toContain("{{");
    }
  });

  // #590: with an ordinary space, « broke away from its words on a phone.
  // French puts a narrow no-break space (U+202F) inside the quotes.
  it("keeps French quotes on their words with a narrow no-break space", () => {
    for (const [name, catalog] of [
      ["fr", fr],
      ["trucking.fr", truckingFr],
      ["passenger-transport.fr", passengerFr],
      ["print.fr", printFr],
    ] as const) {
      for (const [key, value] of flattenEntries(catalog)) {
        expect(value, `${name} ${key}`).not.toMatch(/«(?! )|(?<! )»/);
      }
    }
  });

  // One word per concept (#288): a reported fault is a "problem" in English and
  // a « problème » in French, on every screen, toast, error and history line.
  it("calls a reported fault a problem, never an issue or a signalement", () => {
    for (const catalog of [en, truckingEn, passengerEn, printEn]) {
      for (const [key, value] of flattenEntries(catalog)) {
        expect(visibleWords(value), key).not.toMatch(/\bissues?\b/i);
      }
    }
    for (const catalog of [fr, truckingFr, passengerFr, printFr]) {
      for (const [key, value] of flattenEntries(catalog)) {
        expect(visibleWords(value), key).not.toMatch(/\bsignalements?\b/i);
      }
    }
  });

  // One word per concept (#458): a recorded expense or revenue is an "entry"
  // in English and an « écriture » in French, on the button, the form and the toast.
  it("calls a financial record an entry, never a transaction", () => {
    for (const catalog of [en, fr, truckingEn, truckingFr, passengerEn, passengerFr, printEn, printFr]) {
      for (const [key, value] of flattenEntries(catalog)) {
        expect(visibleWords(value), key).not.toMatch(/\btransactions?\b/i);
      }
    }
  });

  // The person who regularly drives a vehicle is its "assigned driver", « chauffeur
  // attitré » (ADR-0010, #91). Keys and commands keep the internal name custodian.
  it("calls the custodian the assigned driver, never custodian, gardien or responsable", () => {
    for (const catalog of [en, truckingEn, passengerEn, fr, truckingFr, passengerFr, printEn, printFr]) {
      for (const [key, value] of flattenEntries(catalog)) {
        expect(visibleWords(value), key).not.toMatch(/custodian|gardien/i);
      }
    }
    for (const catalog of [fr, truckingFr, passengerFr, printFr]) {
      for (const [key, value] of flattenEntries(catalog)) {
        if (!/custodian/i.test(key)) continue;
        expect(visibleWords(value), key).not.toMatch(/responsable|répond/i);
      }
    }
  });
});

const COMMANDS = Object.keys(COMMAND_QUEUEABILITY);

const REFS: CommandLabelRef[] = [
  ...(COMMANDS as CommandLabelRef[]),
  ...Object.entries(COMMAND_INTENTS).flatMap(([command, intents]) =>
    intents.map((intent) => ({ command, intent }) as CommandLabelRef),
  ),
];

const refName = (ref: CommandLabelRef) =>
  typeof ref === "string" ? ref : `${ref.command}.${ref.intent}`;

describe("command labels", () => {
  it("every registered command has one commands.<name> block, and nothing else does", () => {
    for (const [locale, catalog] of CATALOGS) {
      expect(Object.keys(catalog.commands).sort(), locale).toEqual([...COMMANDS].sort());
    }
  });

  it("every command and intent resolves a label, a submit and a submitting label", () => {
    for (const [locale, catalog] of CATALOGS) {
      for (const ref of REFS) {
        for (const part of ["label", "short", "submit", "submitting", "dismiss"] as const) {
          expect(resolve(catalog, commandLabelKeys(ref, part)), `${locale} ${refName(ref)}.${part}`)
            .toBeTruthy();
        }
      }
    }
  });

  it("no footer holds two buttons that start with the same word", () => {
    for (const [locale, catalog] of CATALOGS) {
      for (const ref of REFS) {
        const submit = resolve(catalog, commandLabelKeys(ref, "submit")) ?? "";
        const dismiss = resolve(catalog, commandLabelKeys(ref, "dismiss")) ?? "";
        const firstWord = (text: string) => text.split(/[\s']/)[0]?.toLowerCase();
        expect(firstWord(dismiss), `${locale} ${refName(ref)}: "${dismiss}" / "${submit}"`).not.toBe(
          firstWord(submit),
        );
      }
    }
  });
});

describe("pending words", () => {
  // A button's sending state is its command's word, so one command never
  // reads "Envoi…" on one screen and "Enregistrement…" on another.
  it("a submitting or working key lives only under commands.* or commandForm", () => {
    for (const [locale, catalog] of CATALOGS) {
      const stray = flattenKeys(catalog).filter(
        (key) =>
          /(submitting|working)$/i.test(key.split(".").at(-1) ?? "") &&
          !key.startsWith("commands.") &&
          !key.startsWith("commandForm."),
      );
      expect(stray, locale).toEqual([]);
    }
  });
});

/**
 * The dismiss and close buttons' words. "Annuler" is also the verb for
 * cancelling a work order and "Close" for closing a trip, so each word may only
 * mean the chrome: it sits at a key named for that job, and such a key holds
 * the chrome word in both languages.
 */
const CHROME_WORDS: Record<"fr" | "en", readonly string[]> = {
  fr: ["Annuler", "Fermer"],
  en: ["Cancel", "Close"],
};
const CHROME_KEYS = new Set(["cancel", "close", "done"]);

describe("dismiss words mean one thing", () => {
  it("a chrome word sits only at a cancel, close or done key, outside commands", () => {
    for (const [locale, catalog] of CATALOGS) {
      for (const key of flattenKeys(catalog)) {
        if (!CHROME_WORDS[locale].includes(lookup(catalog, key) as string)) continue;
        const last = key.split(".").at(-1) ?? "";
        expect(CHROME_KEYS.has(last) && !key.startsWith("commands."), `${locale} ${key}`).toBe(true);
      }
    }
  });

  it("a cancel or close key holds the chrome word in both languages", () => {
    for (const key of flattenKeys(fr)) {
      const last = key.split(".").at(-1) ?? "";
      if (last !== "cancel" && last !== "close") continue;
      for (const [locale, catalog] of CATALOGS) {
        expect(CHROME_WORDS[locale], `${locale} ${key} = "${String(lookup(catalog, key))}"`).toContain(
          lookup(catalog, key),
        );
      }
    }
  });
});

const SRC = join(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** What a printed copy is built from reads the print catalog too; a screen never does. */
const PRINTED = /[/\\]print[/\\]|-paper\.ts$/;

describe("catalog keys the code asks for", () => {
  // A key moved into `commands.*` must not be left behind in a screen, where
  // i18next would render the key itself.
  it("every literal t() key exists in the catalog", () => {
    const missing: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(/\bt\(\s*"([a-zA-Z][\w-]*(?:\.[\w-]+)+)"/g)) {
        const key = match[1] ?? "";
        // The words that load with the import pages or with a paper are there for those alone.
        const catalog = file.startsWith(join(SRC, "imports")) ? fr : baseFr;
        const known = lookup(catalog, key) ?? (PRINTED.test(file) ? lookup(printFr, key) : undefined);
        if (known === undefined) missing.push(`${file.slice(SRC.length + 1)}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
