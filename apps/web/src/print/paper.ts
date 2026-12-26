import type { QueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import type { MeContext } from "../auth/me.js";

/**
 * What a document says, without how it looks: every module describes its
 * papers with these parts, and `PaperPages` draws them all on one A4 grid.
 */

/** Columns of the page's 12-unit grid (one unit is 15 mm). A table's columns add up to 12. */
export type PaperUnits = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

export interface PaperFact {
  label: string;
  /** Null or empty: nobody recorded it, so the paper leaves a line to write it on. */
  value?: string | null | undefined;
  /** Boxes to tick by hand, on a blank form. */
  choices?: readonly string[] | undefined;
  /** The paper was refused or cancelled: this amount is not to be paid or collected. */
  struck?: boolean | undefined;
  /** Takes the whole width instead of half of it. */
  wide?: boolean | undefined;
}

export interface PaperColumn {
  label: string;
  units: PaperUnits;
  /** Amounts and quantities, set against the right edge of their column. */
  numeric?: boolean | undefined;
}

export interface PaperCell {
  text: string | null;
  /** A second, smaller line under the first. */
  under?: string | null | undefined;
  /** Counted for nothing (a refused cost, a cancelled entry): struck through, and `under` says why. */
  struck?: boolean | undefined;
}

export interface PaperTotal {
  label: string;
  value: string;
  strong?: boolean | undefined;
  /** The paper was refused or cancelled: struck through, as its rows are. */
  struck?: boolean | undefined;
}

export type PaperBlock =
  | { kind: "facts"; title?: string | undefined; facts: readonly PaperFact[] }
  | {
      kind: "table";
      title?: string | undefined;
      columns: readonly PaperColumn[];
      rows: readonly (readonly (PaperCell | string | null)[])[];
      /** Empty rows after the filled ones, tall enough to write in by hand. */
      blankRows?: number | undefined;
      /** The filled rows are written on too: as tall as the empty ones, with lines between columns. */
      byHand?: boolean | undefined;
      totals?: readonly PaperTotal[] | undefined;
      /** Said under the table: what the figures leave out. */
      note?: string | undefined;
    }
  | { kind: "text"; title: string; text?: string | null | undefined; /** Ruled lines when there is no text. */ lines?: number | undefined };

export interface PaperSignature {
  /** What the person signs for: "Approved by". */
  label: string;
  name?: string | null | undefined;
  date?: string | null | undefined;
}

export interface PaperNotice {
  /** On every page: "Refused: this order buys nothing". */
  title: string;
  /** Who, when and why, on the first page. */
  detail?: string | undefined;
}

export interface Paper {
  title: string;
  /** Null on a blank form: ROUTIQ gives the number when the form is typed in. Undefined for a document that has none. */
  number: string | null | undefined;
  /**
   * The three things every document says in the same place, under the same
   * words, whatever it is: its day, its branch, and who answers for it. Null
   * when nobody recorded it: the paper leaves a line to write it on.
   */
  date: string | null;
  branch: string | null;
  responsible: string | null;
  /** Set when the paper is not what it looks like: not approved yet, refused, cancelled. */
  notice?: PaperNotice | undefined;
  blocks: readonly PaperBlock[];
  /** Left, middle and right box; null leaves that place empty. */
  signatures: readonly [PaperSignature | null, PaperSignature | null, PaperSignature | null];
}

export interface PaperContext {
  /** The app's words with the company's own ones (Camion, Trajet), then the print catalogue's. */
  t: TFunction;
  locale: string;
  me: MeContext;
  /** The branch the person is working in, for a blank form; null on "all my branches". */
  currentBranch: { id: string; code: string; name: string } | null;
  /** A branch's name, or its code when it is outside the person's list. */
  branchName: (branch: { id?: string | null | undefined; code?: string | null | undefined }) => string | null;
}

/** Where a blank form reads the lists it prints: the store's items, the kinds of problem. */
export interface PaperSource {
  queryClient: QueryClient;
  workspaceSlug: string | undefined;
}

/** A paper that counts for nothing is not signed any more: only the boxes that already name someone stay. */
export function signedAlready([left, middle, right]: Paper["signatures"]): Paper["signatures"] {
  const kept = (box: PaperSignature | null) => (box?.name == null ? null : box);
  return [kept(left), kept(middle), kept(right)];
}

/** Sentences joined with a space, leaving out the ones there is nothing to say for. */
export function sentences(...parts: readonly (string | null | undefined | false)[]): string | undefined {
  const said = parts.filter((part): part is string => typeof part === "string" && part !== "").join(" ");
  return said === "" ? undefined : said;
}
