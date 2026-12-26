import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { categories, commands, documents, importRows } from "../db/schema.js";
import { choiceInName, loadFleet, settleVehicle, text, vehicleNamed, VEHICLE_NAMES, type FleetVehicle } from "./company.js";
import {
  registerImportKind,
  type FieldValues,
  type ImportChoice,
  type ImportField,
  type ImportKind,
  type KindContext,
  type PlannedCommand,
  type RowIssue,
} from "./kind.js";
import { plain } from "./values.js";

export interface DocumentRefs {
  fleet: readonly FleetVehicle[];
  types: readonly ImportChoice[];
  papers: readonly SavedPaper[];
}

interface SavedPaper {
  id: string;
  vehicleId: string;
  type: string;
  number: string | null;
  expiresAt: string | null;
  /** The paper it replaced. */
  replaces: string | null;
}

/** One paper of a row. A row that has a column for each type of paper holds several. */
interface Paper {
  type: string;
  number?: string;
  issuedAt?: string;
  expiresAt?: string;
  fields: { number: string; expiresAt: string };
}

export const TYPE_NAMES: Record<string, readonly string[]> = {
  INSURANCE: ["Assurances", "Police d'assurance", "Attestation d'assurance"],
  PERMIT: ["Autorisation", "Licence de transport", "Carte de transport", "Transport permit"],
  VISITE_TECHNIQUE: ["Visites techniques", "VT", "Contrôle technique", "Visite", "Technical inspection", "Roadworthiness"],
  CARTE_GRISE: ["Cartes grises", "Certificat d'immatriculation", "Registration card", "Logbook"],
};

const NUMBER_MAX_LENGTH = 100;
const UNTIL = [
  "Échéance", "Date d'échéance", "Expiration", "Date d'expiration", "Date expiration", "Fin", "Date de fin", "Date fin", "Validité", "Fin de validité", "Expiry",
];
const LINKS = ["", "de ", "de la ", "du ", "d'"];
const NUMBER = ["N°", "N° de", "N° de la", "N° d'", "Numéro", "Numéro de", "Numéro de la", "Numéro d'"];

function namesOf(type: ImportChoice): string[] {
  return [type.labelFr, type.labelEn, ...(type.names ?? [])];
}

/** "Fin d'assurance", "Assurance expire le" and "Assurance (échéance)" are one column. */
function columnsOf(type: ImportChoice): ImportField[] {
  const names = namesOf(type);
  return [
    {
      code: `expiresAt.${type.code}`,
      label: { labelFr: `${type.labelFr} (valable jusqu'au)`, labelEn: `${type.labelEn} (valid until)` },
      type: "date",
      names: names.flatMap((name) => [
        ...UNTIL.flatMap((until) => [...LINKS.map((link) => `${until} ${link}${name}`), `${name} ${until}`]),
        `${name} expire le`,
        `${name} jusqu'au`,
        `${name} valable jusqu'au`,
        `${name} expires on`,
        `${name} valid until`,
      ]),
      ...(type.code === "CARTE_GRISE" ? {} : { alone: names }),
    },
    {
      code: `number.${type.code}`,
      label: { labelFr: `${type.labelFr} (numéro)`, labelEn: `${type.labelEn} (number)` },
      type: "text",
      maxLength: NUMBER_MAX_LENGTH,
      names: names.flatMap((name) => [...NUMBER.map((number) => `${number} ${name}`), `${name} N°`, `${name} numéro`, `${name} number`, `${name} no`]),
      // A registration card does not expire, so the cell under its name can only be its number.
      ...(type.code === "CARTE_GRISE" ? { alone: names } : {}),
    },
  ];
}

function fields(refs: DocumentRefs): readonly ImportField[] {
  return [
    { code: "vehicle", type: "text", required: true, fillsDown: true, names: VEHICLE_NAMES },
    {
      code: "documentType",
      type: "choice",
      choices: refs.types,
      fillsDown: true,
      names: ["Document", "Type de document", "Type de papier", "Papier", "Nature du document", "Nature", "Document type", "Paper"],
    },
    {
      code: "documentNumber",
      type: "text",
      maxLength: NUMBER_MAX_LENGTH,
      names: ["N° document", "N° du document", "Numéro de document", "Numéro du document", "N° de police", "Numéro de police", "N° de pièce", "Référence", "Document number", "Policy number", "Reference"],
    },
    {
      code: "issuedAt",
      type: "date",
      past: true,
      names: ["Date d'émission", "Émis le", "Délivré le", "Date de délivrance", "Établi le", "Date d'établissement", "Date de début", "Début", "Valable du", "Issued on", "Issue date", "Start date"],
    },
    {
      code: "expiresAt",
      type: "date",
      names: [
        "Expire le", "Date d'expiration", "Expiration", "Échéance", "Date d'échéance", "Valable jusqu'au", "Fin de validité", "Date de fin", "Fin", "Validité",
        "Expires on", "Expiry date", "Expiry", "Valid until", "End date",
      ],
    },
    ...refs.types.flatMap(columnsOf),
  ];
}

const isPaperColumn = (code: string) => code.startsWith("expiresAt.") || code.startsWith("number.");

function ownFields(values: FieldValues, type: string): Paper["fields"] {
  const either = (field: string, column: string) => (text(values, field) === undefined && text(values, column) !== undefined ? column : field);
  return { number: either("documentNumber", `number.${type}`), expiresAt: either("expiresAt", `expiresAt.${type}`) };
}

function papersOf(values: FieldValues): Paper[] {
  const paper = (type: string, fields: Paper["fields"], issuedAt?: string): Paper => {
    const [number, expiresAt] = [text(values, fields.number), text(values, fields.expiresAt)];
    return {
      type,
      fields,
      ...(number === undefined ? {} : { number }),
      ...(issuedAt === undefined ? {} : { issuedAt }),
      ...(expiresAt === undefined ? {} : { expiresAt }),
    };
  };
  const own = text(values, "documentType");
  const types = new Set(Object.keys(values).filter(isPaperColumn).map((code) => code.slice(code.indexOf(".") + 1)));
  return [
    ...(own === undefined ? [] : [paper(own, ownFields(values, own), text(values, "issuedAt"))]),
    // A column of its own for the paper the row already names is that same paper.
    ...[...types].filter((type) => type !== own).map((type) => paper(type, { number: `number.${type}`, expiresAt: `expiresAt.${type}` })),
  ];
}

/** One id for each paper of a row, the same on every attempt. */
function paperId(recordId: string, type: string): string {
  const hash = createHash("sha256").update(`${recordId}|${type}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** The same number or the same last day, and nothing that says otherwise: a renewed policy often keeps its number. */
function isSame(paper: Paper, saved: SavedPaper): boolean {
  const number = paper.number === undefined || saved.number === null ? undefined : plain(paper.number) === plain(saved.number);
  const expiry = paper.expiresAt === undefined || saved.expiresAt === null ? undefined : paper.expiresAt === saved.expiresAt;
  if (number === false || expiry === false) return false;
  return number === true || expiry === true || (paper.number === undefined && paper.expiresAt === undefined && saved.number === null && saved.expiresAt === null);
}

type Verdict = { paper: Paper; saved?: SavedPaper; replaces?: SavedPaper; issue?: RowIssue };

function compare(values: FieldValues, refs: DocumentRefs, ownRecordId: string | undefined): Verdict[] {
  const vehicle = vehicleNamed(refs.fleet, text(values, "vehicle"));
  if (vehicle === undefined) return [];
  return papersOf(values).map((paper) => {
    const own = ownRecordId === undefined ? undefined : paperId(ownRecordId, paper.type);
    const known = refs.papers.filter((saved) => saved.vehicleId === vehicle.id && saved.type === paper.type && saved.id !== own);
    const saved = known.find((candidate) => isSame(paper, candidate));
    if (saved !== undefined) return { paper, saved };
    const replaced = new Set(known.map((candidate) => candidate.replaces));
    const [current] = known.filter((candidate) => !replaced.has(candidate.id)).sort((left, right) => (right.expiresAt ?? "").localeCompare(left.expiresAt ?? ""));
    if (current === undefined) return { paper };
    if (paper.expiresAt === undefined) {
      if (paper.number === undefined && paper.issuedAt === undefined) return { paper, saved: current };
      // Papers without a last day are only told apart by their number, and a registration card has none.
      const byNumber = paper.number !== undefined && (current.expiresAt === null || paper.type === "CARTE_GRISE");
      return byNumber ? { paper, replaces: current } : { paper, issue: { field: paper.fields.expiresAt, code: "DIFFERS_FROM_RECORD" } };
    }
    // Beside a newer paper it would show as expired, and nobody could clear it.
    if (current.expiresAt !== null && paper.expiresAt <= current.expiresAt) return { paper, issue: { field: paper.fields.expiresAt, code: "OLDER_THAN_RECORD" } };
    return { paper, replaces: current };
  });
}

function onePaperPerRow({ matched }: Pick<KindContext<DocumentRefs>, "matched">): boolean {
  return ![...matched].some(isPaperColumn);
}

export const documentKind: ImportKind<DocumentRefs> = {
  code: "DOCUMENTS",
  module: "DOCUMENTS",
  roles: ["DIRECTOR", "ADMIN"],
  groupBy: ["documentType"],
  // The rows are counted by vehicle, so this is where the person sees how many papers there are.
  groupsOf: (values, refs) =>
    compare(values, refs, undefined).flatMap(({ paper, saved }) => (saved === undefined ? [{ documentType: paper.type }] : [])),

  async load(tx, auth) {
    const types = await tx
      .select({ code: categories.code, labelFr: categories.labelFr, labelEn: categories.labelEn })
      .from(categories)
      .where(and(eq(categories.workspaceId, auth.workspaceId), eq(categories.kind, "DOCUMENT_TYPE"), eq(categories.active, true)))
      .orderBy(asc(categories.code));
    const papers = await tx
      .select({
        id: documents.id,
        vehicleId: documents.assetId,
        type: documents.documentTypeCode,
        number: documents.documentNumber,
        expiresAt: documents.expiresAt,
        replaces: documents.supersedesDocumentId,
      })
      .from(documents)
      .where(eq(documents.workspaceId, auth.workspaceId));
    return { fleet: await loadFleet(tx, auth), types: types.map((type) => ({ ...type, names: TYPE_NAMES[type.code] ?? [] })), papers };
  },

  fields,

  questions({ matched, sheets, refs }) {
    if (matched.has("documentType") || !onePaperPerRow({ matched })) return [];
    return sheets.map(({ position, name, rows }) => {
      const suggestion = choiceInName(name, refs.types);
      return { code: `documentType.${position}`, type: "choice" as const, options: refs.types, ...(suggestion === undefined ? {} : { suggestion }), rows, heading: name };
    });
  },

  complete(input, { answers, matched, refs }, { sheet, unread }) {
    const values: Record<string, string | number> = { ...input };
    const issues = settleVehicle(values, refs.fleet);
    const answer = answers[`documentType.${sheet.position}`];
    const asked = !matched.has("documentType") && onePaperPerRow({ matched });
    if (asked && answer !== undefined) values["documentType"] ??= answer;

    const says = ["documentNumber", "issuedAt", "expiresAt"].some((field) => values[field] !== undefined);
    if (values["documentType"] === undefined && (says || matched.has("documentType")) && !(asked && answer === undefined)) {
      if (says || onePaperPerRow({ matched })) issues.push({ field: "documentType", code: "REQUIRED" });
    }
    // The answer says which paper the rows are about, not that every vehicle has one.
    const nothing = papersOf(values).length === 0 || (asked && !says);
    if (nothing && unread.size === 0 && !issues.some((issue) => issue.field === "documentType")) issues.push({ code: "NO_PAPER" });
    const own = text(values, "documentType");
    for (const field of ["documentNumber", "expiresAt"]) {
      const column = `${field === "expiresAt" ? field : "number"}.${own}`;
      const [said, again] = [text(values, field), text(values, column)];
      if (said !== undefined && again !== undefined && plain(said) !== plain(again)) issues.push({ field: column, code: "NAMED_TWICE" });
    }
    const lastDay = own === undefined ? "expiresAt" : ownFields(values, own).expiresAt;
    if (values["issuedAt"] !== undefined && values[lastDay] !== undefined && values[lastDay] < values["issuedAt"]) {
      issues.push({ field: lastDay, code: "BEFORE_ISSUE" });
    }
    return { values, issues };
  },

  // A vehicle has one valid paper of each type, so two of them are asked about.
  keys(values) {
    const vehicle = text(values, "vehicle");
    return vehicle === undefined ? [] : papersOf(values).map((paper) => `${vehicle}|${paper.type}`);
  },

  existing(values, refs, ownRecordId) {
    const verdicts = compare(values, refs, ownRecordId);
    const issue = verdicts.find((verdict) => verdict.issue !== undefined)?.issue;
    if (issue !== undefined) return issue;
    const [first] = verdicts;
    if (first?.saved !== undefined && verdicts.every((verdict) => verdict.saved !== undefined)) return { recordId: first.saved.id };
    return {
      differs: verdicts.flatMap(({ paper, replaces }) =>
        replaces === undefined
          ? []
          : replaces.expiresAt === null
            ? [{ field: paper.expiresAt === undefined ? paper.fields.number : paper.fields.expiresAt }]
            : [{ field: paper.fields.expiresAt, value: replaces.expiresAt }],
      ),
    };
  },

  plan(values, recordId, { refs }) {
    const vehicle = vehicleNamed(refs.fleet, text(values, "vehicle"));
    return compare(values, refs, recordId)
      .filter((verdict) => verdict.saved === undefined)
      .map(
        ({ paper, replaces }): PlannedCommand => ({
          name: "add-or-renew-document",
          version: 1,
          payload: {
            documentId: paperId(recordId, paper.type),
            assetId: vehicle?.id,
            documentTypeCode: paper.type,
            ...(paper.number === undefined ? {} : { documentNumber: paper.number }),
            ...(paper.issuedAt === undefined ? {} : { issuedAt: paper.issuedAt }),
            ...(paper.expiresAt === undefined ? {} : { expiresAt: paper.expiresAt }),
            ...(replaces === undefined ? {} : { supersedesDocumentId: replaces.id }),
          },
        }),
      );
  },

  /** Rows, not papers: the person agreed to a number of rows, and one of them may bring several papers. */
  async saved(tx, workspaceId, importId) {
    const [row] = await tx
      .select({ records: sql<number>`count(distinct ${importRows.id})::int` })
      .from(documents)
      .innerJoin(commands, and(eq(commands.workspaceId, documents.workspaceId), eq(commands.id, documents.createdByCommandId)))
      .innerJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
      .where(and(eq(documents.workspaceId, workspaceId), eq(importRows.importId, importId)));
    return { records: row?.records ?? 0, totals: {} };
  },
};

registerImportKind(documentKind);
