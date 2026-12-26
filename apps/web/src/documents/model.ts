import type { AssetDocumentRead } from "@routiq/contracts";

export type AssetDocument = AssetDocumentRead;

export type ExpiryState = "expired" | "expiringSoon" | "ok" | "none";

/** Client-side badge only — the server (document expiry scan) stays the source of truth. */
export function expiryState(expiresAt: string | null, today: Date, soonDays = 30): ExpiryState {
  if (expiresAt === null) return "none";
  const expiry = new Date(`${expiresAt}T00:00:00`);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (expiry < startOfToday) return "expired";
  const soon = new Date(startOfToday);
  soon.setDate(soon.getDate() + soonDays);
  return expiry <= soon ? "expiringSoon" : "ok";
}

const DAY_MS = 86_400_000;

/** Whole days until expiry on the reader's calendar; negative once expired. */
export function daysLeft(expiresAt: string, now: Date): number {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((Date.parse(`${expiresAt}T00:00:00Z`) - today) / DAY_MS);
}

export interface DocumentGroup {
  type: AssetDocument["type"];
  current: AssetDocument[];
  superseded: AssetDocument[];
}

/** Form fields copied into a renewal before the clerk updates them; what is not on file is left out. */
export function renewalDefaults(document: AssetDocument | undefined) {
  if (document === undefined) return {};
  const { title, documentNumber, issuedAt, expiresAt } = document;
  return {
    documentTypeCode: document.type.code,
    ...(title === null ? {} : { title }),
    ...(documentNumber === null ? {} : { documentNumber }),
    ...(issuedAt === null ? {} : { issuedAt }),
    ...(expiresAt === null ? {} : { expiresAt }),
  };
}

/**
 * The document a new one of the same type takes over from: still current, and
 * the first to expire. "Other" papers have nothing in common but the type.
 */
export function documentToReplace(
  documents: readonly AssetDocument[],
  typeCode: string | undefined,
): (AssetDocument & { expiresAt: string }) | undefined {
  if (typeCode === undefined || typeCode === "OTHER") return undefined;
  return documents
    .filter(
      (document): document is AssetDocument & { expiresAt: string } =>
        document.type.code === typeCode && document.supersededByDocumentId === null && document.expiresAt !== null,
    )
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))[0];
}

/** Group by type; a document is current iff nothing supersedes it. */
export function groupDocuments(docs: AssetDocument[]): DocumentGroup[] {
  const groups = new Map<string, DocumentGroup>();
  for (const doc of docs) {
    let group = groups.get(doc.type.code);
    if (!group) {
      group = { type: doc.type, current: [], superseded: [] };
      groups.set(doc.type.code, group);
    }
    (doc.supersededByDocumentId === null ? group.current : group.superseded).push(doc);
  }
  return [...groups.values()];
}
