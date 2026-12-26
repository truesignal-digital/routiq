import type { TFunction } from "i18next";
import type { HistoryEventType, RETIRED_EVENT_TYPES } from "@routiq/contracts";
import type en from "../i18n/locales/en.json";
import type fr from "../i18n/locales/fr.json";

/** i18next reads "." as a key separator, hence the dashes. */
type EventKey<T extends string> = T extends `${infer Head}.${infer Rest}` ? `${Head}-${EventKey<Rest>}` : T;

type Worded<Catalogue extends Record<EventKey<HistoryEventType | (typeof RETIRED_EVENT_TYPES)[number]>, string>> =
  keyof Catalogue;

/**
 * Every event the server can write has its sentence, in both languages: an
 * event type added to `HISTORY_EVENT_TYPES` without `history.event.<type>` in
 * fr.json or en.json fails the typecheck here. A sentence starts with `{who}`
 * and says what happened in the past tense. The reason is the line's note and
 * the pictures are its files, so neither belongs in the sentence.
 */
export type WordedEvent = Worded<typeof fr.history.event> & Worded<typeof en.history.event>;

/**
 * An event in words. A type this client does not know yet, from a newer
 * server, still says who did something and when.
 */
export function eventSentence(t: TFunction, eventType: string, values: Record<string, unknown>): string {
  return t([`history.event.${eventType.split(".").join("-")}`, "history.event.other"], values);
}
