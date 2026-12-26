import { and, eq, sql } from "drizzle-orm";
import { branches, commands, importRows, persons } from "../db/schema.js";
import { choiceInName, loadBranches, text, type BranchRefs } from "./company.js";
import { registerImportKind, type ImportChoice, type ImportField, type ImportKind, type ImportQuestion, type RowIssue } from "./kind.js";
import { PHONE_MAX_LENGTH, tidyPhone } from "./suppliers.js";
import { plain } from "./values.js";

export interface PeopleRefs extends BranchRefs {
  /** Everyone of the company: a staff number is used once in all of its branches. */
  existing: readonly {
    id: string;
    name: string;
    code: string | null;
    phone: string | null;
    role: string | null;
    branch: string;
  }[];
}

const NAME_MAX_LENGTH = 120;
const NOT_SAID = "NOT_SAID";

const ROLES: readonly ImportChoice[] = [
  { code: "DRIVER", labelFr: "Chauffeur", labelEn: "Driver", names: ["Chauffeurs", "Chauffeur PL", "Chauffeur poids lourd", "Conducteur", "Conducteurs", "Drivers"] },
  { code: "CONDUCTOR", labelFr: "Receveur", labelEn: "Conductor", names: ["Receveurs", "Receveuse", "Contrôleur", "Conductors"] },
  { code: "ASSISTANT", labelFr: "Assistant", labelEn: "Assistant", names: ["Assistants", "Motor-boy", "Motorboy", "Aide-chauffeur", "Convoyeur", "Convoyeurs"] },
  { code: "RELIEF", labelFr: "Relais", labelEn: "Relief", names: ["Chauffeur relais", "Remplaçant", "Relief driver"] },
  { code: "MECHANIC", labelFr: "Mécanicien", labelEn: "Mechanic", names: ["Mécaniciens", "Mécano", "Mécanicienne", "Mechanics"] },
  { code: "CLERK", labelFr: "Agent", labelEn: "Clerk", names: ["Agents", "Caissier", "Caissière", "Guichetier", "Guichetière", "Cashier"] },
  { code: "OTHER", labelFr: "Autre", labelEn: "Other", names: ["Autres", "Divers"] },
];

/** On text without accents. A person has no end date in ROUTIQ, so these rows are asked about. */
const LEFT_WORDS = /\b(partie?s?|demissionn?(e|ee|es|ees|aire)?|licenciee?s?|retraitee?s?|decedee?s?|fin de contrat|ancien employe|left|resigned|dismissed|retired|deceased)\b/;

function fields(refs: PeopleRefs): readonly ImportField[] {
  return [
    {
      code: "displayName",
      type: "text",
      required: true,
      maxLength: NAME_MAX_LENGTH,
      names: [
        "Nom et prénom", "Nom et prénoms", "Noms et prénoms", "Prénom et nom", "Nom", "Noms", "Nom complet", "Nom de famille", "Employé",
        "Personnel", "Name", "Full name", "Surname", "Last name", "Employee", "Employee name",
      ],
    },
    { code: "firstName", type: "text", maxLength: NAME_MAX_LENGTH, names: ["Prénom", "Prénoms", "First name", "Given name"] },
    {
      code: "branch",
      type: "choice",
      required: true,
      choices: refs.branches,
      names: ["Agence", "Branche", "Site", "Agence de rattachement", "Branch", "Office"],
      guesses: ["Ville", "Lieu de travail", "Affectation", "Location"],
    },
    {
      code: "defaultRole",
      type: "choice",
      choices: ROLES,
      names: ["Fonction", "Poste", "Emploi", "Métier", "Rôle", "Qualification", "Job", "Job title", "Role", "Position"],
    },
    {
      code: "phone",
      type: "text",
      names: ["Téléphone", "Tél", "Tel", "N° de téléphone", "Numéro de téléphone", "Portable", "Mobile", "Phone", "Phone number", "Telephone"],
      guesses: ["Contact"],
    },
    {
      code: "personCode",
      type: "text",
      maxLength: 40,
      names: ["Matricule", "N° matricule", "Code", "Code employé", "Numéro d'employé", "Staff number", "Employee number", "Employee code", "Staff code"],
    },
  ];
}

/** Surname first or last, the same words name the same person. */
function nameKey(name: string | undefined): string {
  return plain(name ?? "").split(" ").sort().join(" ");
}

function sameWords(one: string, other: string): boolean {
  const [left, right] = [one, other].map((name) => new Set(plain(name).split(" ")));
  return left !== undefined && right !== undefined && ([...left].every((word) => right.has(word)) || [...right].every((word) => left.has(word)));
}

function withFirstName(name: string, firstName: string | undefined): string {
  const words = new Set(plain(name).split(" "));
  return firstName === undefined || plain(firstName).split(" ").every((word) => words.has(word)) ? name : `${name} ${firstName}`;
}

export const peopleKind: ImportKind<PeopleRefs> = {
  code: "PEOPLE",
  module: "ACTIVITIES",
  roles: ["DIRECTOR", "ADMIN"],
  groupBy: ["branch", "defaultRole"],

  async load(tx, auth) {
    const rows = await tx
      .select({ id: persons.id, name: persons.displayName, code: persons.personCode, phone: persons.phone, role: persons.defaultRole, branch: branches.code })
      .from(persons)
      .innerJoin(branches, and(eq(branches.workspaceId, persons.workspaceId), eq(branches.id, persons.branchId)))
      .where(eq(persons.workspaceId, auth.workspaceId));
    return { ...(await loadBranches(tx, auth)), existing: rows };
  },

  fields,

  questions({ matched, groups, sheets, refs }) {
    const questions: ImportQuestion[] = [];
    if (!matched.has("branch") && refs.onlyBranch === undefined) {
      for (const { code, heading, rows } of groups) {
        const suggestion = choiceInName(heading, refs.branches);
        questions.push({ code: `branch.${code}`, type: "choice", options: refs.branches, ...(suggestion === undefined ? {} : { suggestion }), rows, heading });
      }
    }
    if (!matched.has("defaultRole")) {
      for (const { position, name, rows } of sheets) {
        const suggestion = choiceInName(name, ROLES);
        questions.push({
          code: `defaultRole.${position}`,
          type: "choice",
          options: [...ROLES, { code: NOT_SAID }],
          ...(suggestion === undefined ? {} : { suggestion }),
          rows,
          heading: name,
        });
      }
    }
    return questions;
  },

  gone: (cells) => cells.some((cell) => LEFT_WORDS.test(plain(cell))),

  complete(input, { answers, matched, refs }, { sheet, group }) {
    const values: Record<string, string | number> = { ...input };
    const issues: RowIssue[] = [];
    const name = text(values, "displayName");
    if (name !== undefined) {
      values["displayName"] = withFirstName(name, text(values, "firstName"));
      if (values["displayName"].length > NAME_MAX_LENGTH) issues.push({ field: "displayName", code: "TOO_LONG" });
    }
    if (!matched.has("branch")) {
      const branch = refs.onlyBranch ?? answers[`branch.${group.code}`];
      if (branch !== undefined) values["branch"] ??= branch;
    }
    const role = matched.has("defaultRole") ? undefined : answers[`defaultRole.${sheet.position}`];
    if (role !== undefined && role !== NOT_SAID) values["defaultRole"] ??= role;
    const phone = text(values, "phone");
    if (phone !== undefined) {
      values["phone"] = tidyPhone(phone);
      if (values["phone"].length > PHONE_MAX_LENGTH) issues.push({ field: "phone", code: "TOO_LONG" });
    }
    return { values, issues };
  },

  keys(values) {
    const name = nameKey(text(values, "displayName"));
    const [code, branch, phone] = [text(values, "personCode"), text(values, "branch"), text(values, "phone")];
    return [
      ...(code === undefined ? [] : [`code:${plain(code)}`]),
      ...(name === "" || phone === undefined ? [] : [`phone:${name}|${phone}`]),
      ...(name === "" || branch === undefined ? [] : [`branch:${name}|${branch}`]),
    ];
  },

  distinct(one, other) {
    const [left, right] = [text(one, "personCode"), text(other, "personCode")];
    return left !== undefined && right !== undefined && plain(left) !== plain(right);
  },

  existing(values, refs, ownRecordId) {
    const name = text(values, "displayName");
    if (name === undefined) return undefined;
    const [code, branch, phone] = [text(values, "personCode"), text(values, "branch"), text(values, "phone")];
    const others = refs.existing.filter((person) => person.id !== ownRecordId);
    const phoneOf = (person: (typeof others)[number]) => (person.phone === null ? undefined : tidyPhone(person.phone));

    const sameCode = code === undefined ? undefined : others.find((person) => person.code !== null && plain(person.code) === plain(code));
    if (sameCode !== undefined) {
      return sameWords(sameCode.name, name) ? { recordId: sameCode.id, differs: apart(sameCode) } : { field: "personCode", code: "TAKEN" };
    }
    const alike = others.filter((person) => nameKey(person.name) === nameKey(name) && (code === undefined || person.code === null));
    const same =
      alike.find((person) => phone !== undefined && phoneOf(person) === phone) ??
      alike.find((person) => person.branch === branch && (phone === undefined || person.phone === null));
    if (same !== undefined) return { recordId: same.id, differs: apart(same) };
    const namesake = alike.find((person) => person.branch === branch);
    if (namesake === undefined) return undefined;
    // Two people may share a name. Only the person who wrote the file can tell, and a staff number tells.
    return code === undefined ? { field: "displayName", code: "SAME_NAME" } : { differs: [{ field: "displayName", value: namesake.name }] };

    function apart(person: (typeof others)[number]) {
      // What another branch wrote about someone stays with that branch.
      if (!refs.branches.some((own) => own.code === person.branch)) return [];
      const kept: Record<string, string | undefined> = { branch: person.branch, defaultRole: person.role ?? undefined, phone: phoneOf(person), personCode: person.code ?? undefined };
      return Object.entries(kept).flatMap(([field, value]) =>
        values[field] === undefined || values[field] === value ? [] : [{ field, ...(value === undefined ? {} : { value }) }],
      );
    }
  },

  plan(values, recordId) {
    const optional = (field: string) => (values[field] === undefined ? {} : { [field]: values[field] });
    return [
      {
        name: "register-person",
        version: 1,
        payload: {
          personId: recordId,
          displayName: values["displayName"],
          branchCode: values["branch"],
          ...optional("personCode"),
          ...optional("phone"),
          ...optional("defaultRole"),
        },
      },
    ];
  },

  async saved(tx, workspaceId, importId) {
    const [row] = await tx
      .select({ records: sql<number>`count(*)::int` })
      .from(persons)
      .innerJoin(commands, and(eq(commands.workspaceId, persons.workspaceId), eq(commands.id, persons.createdByCommandId)))
      .innerJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
      .where(and(eq(persons.workspaceId, workspaceId), eq(importRows.importId, importId)));
    return { records: row?.records ?? 0, totals: {} };
  },
};

registerImportKind(peopleKind);
