import type { ModuleCode } from "@routiq/contracts";
import type { MeContext } from "../auth/me.js";
import { i18n } from "../i18n/index.js";
import type { Paper, PaperBlock, PaperContext } from "../print/paper.js";
import { paperContext } from "../print/print-paper.js";

export const DOUALA = { id: "77777777-7777-4777-8777-777777777777", code: "DLA", name: "Douala" };

export function paperReader(over: Partial<MeContext> = {}): MeContext {
  const enabledModules: ModuleCode[] = ["CORE", "ACTIVITIES", "FINANCE", "MAINTENANCE", "INVENTORY"];
  return {
    workspaceId: "00000000-0000-4000-8000-000000000001",
    principalId: "00000000-0000-4000-8000-000000000002",
    principalType: "HUMAN",
    membershipId: "00000000-0000-4000-8000-000000000003",
    displayName: "Awa Ndiaye",
    workspaceName: "Transports Ngwa",
    role: "ADMIN",
    branchScope: "ALL",
    enabledModules,
    enabledPresets: [],
    timezone: "Africa/Douala",
    ...over,
  };
}

/** What `printPaper` hands a paper's builder, in the given language. */
export async function paperIn(
  language: "fr" | "en",
  over: Partial<MeContext> = {},
  currentBranch: PaperContext["currentBranch"] = DOUALA,
): Promise<PaperContext> {
  await i18n.changeLanguage(language);
  return paperContext({ me: paperReader(over), currentBranch, branches: [DOUALA] });
}

const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");

/** The paper's facts by label; null is a line to write on. */
export function factsOf(paper: Paper): Record<string, string | null> {
  return Object.fromEntries(
    paper.blocks.flatMap((block) =>
      block.kind === "facts"
        ? block.facts.map((fact) => [fact.label, fact.value == null || fact.value === "" ? null : plain(fact.value)])
        : [],
    ),
  );
}

type Table = Extract<PaperBlock, { kind: "table" }>;

export const tablesOf = (paper: Paper): Table[] => paper.blocks.filter((block) => block.kind === "table");

/** A table's rows as their cells' words. */
export const rowsOf = (table: Table | undefined): (string | null)[][] =>
  (table?.rows ?? []).map((row) =>
    row.map((cell) => {
      const text = typeof cell === "object" && cell !== null ? cell.text : cell;
      return text === null ? null : plain(text);
    }),
  );

export const totalsOf = (table: Table | undefined): string[] =>
  (table?.totals ?? []).map(({ label, value }) => plain(`${label}: ${value}`));

/** Every word on the paper, to say what is not on it. */
export const wordsOf = (paper: Paper): string => plain(JSON.stringify(paper));
