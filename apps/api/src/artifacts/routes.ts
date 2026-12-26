import { createHash } from "node:crypto";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { and, eq, ne, notExists, sql } from "drizzle-orm";
import { z } from "zod";
import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";
import {
  canManageCompanySettings,
  COMPANY_LOGO_MAX_BYTES,
  COMPANY_LOGO_MIME_TYPES,
  COMPANY_LOGO_PURPOSE,
  COMPANY_SETTINGS_ROLES,
  DOCUMENT_READER_ROLES,
  HISTORY_ENTITY_MODULE,
  historyEntityType,
  OWED_READER_ROLES,
} from "@routiq/contracts";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import { inWorkspace, type TenantTx } from "../db/tenant.js";
import type { ObjectStorage } from "../storage/types.js";
import {
  auditEvents,
  commandSourceArtifacts,
  companySettings,
  documents,
  financialEntries,
  imports,
  operationalIssues,
  payments,
  sourceArtifacts,
} from "../db/schema.js";
import { ImportFileError } from "../imports/file/cell.js";
import { readImportFile } from "../imports/file/read-file.js";
import { mayOpenImport } from "../imports/load.js";
import { requireScopedAsset } from "../reads/asset-scope.js";
import { entryEvidenceFiles } from "../reads/entry-evidence.js";
import { canReadHistory } from "../reads/history.js";
import { eventFiles } from "../reads/history-lines.js";
import { canReadEntry } from "../reads/money-scope.js";
import { readableSettlement } from "../reads/owed.js";
import { ANY_ROLE, defineRead, type ReadTx } from "../reads/define-read.js";
import { invalidRequest, notFound, ReadRefusal } from "../reads/read-gate.js";
import { linkedArtifact } from "../reads/record-artifacts.js";
import { STOCK_READER_ROLES } from "../reads/inventory-items.js";
import { warrantyFiles, warrantyVersions } from "../reads/warranties.js";
import { scopedMovementCommand } from "../reads/stock-movements.js";
import { processCompanyLogo, type ProcessedLogo } from "./company-logo.js";

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

const presignRequestSchema = z.strictObject({
  artifactId: z.uuid(),
  fileName: z.string().max(200).optional(),
  sizeBytes: z.number().int().positive().max(25_000_000),
});

const LOGO_MIME_TYPES = new Set<string>(COMPANY_LOGO_MIME_TYPES);

const finalizeRequestSchema = z.strictObject({
  artifactId: z.uuid(),
  fileName: z.string().max(200).optional(),
  /** Absent for evidence. A logo (#889) and a spreadsheet to import (ADR-0021) each have their own file rules. */
  purpose: z.enum([COMPANY_LOGO_PURPOSE, "IMPORT"]).optional(),
});

function getStorageKey(workspaceId: string, artifactId: string): string {
  return `ws/${workspaceId}/artifacts/${artifactId}`;
}

function getFinalStorageKey(workspaceId: string, artifactId: string, sha256: string): string {
  return `ws/${workspaceId}/finalized-artifacts/${artifactId}/${sha256}`;
}

type ArtifactRow = typeof sourceArtifacts.$inferSelect;

/**
 * A short-lived GET URL for a stored artifact, after checking the bytes still
 * hash to what was recorded. Callers decide WHO may have the file; this decides
 * only that what they get is the file that was recorded.
 */
async function presignVerifiedArtifact(
  storage: ObjectStorage,
  workspaceId: string,
  artifact: ArtifactRow,
  log: FastifyBaseLogger,
): Promise<{ url: string } | { integrityMismatch: true }> {
  const finalStorageKey = getFinalStorageKey(workspaceId, artifact.id, artifact.sha256);
  if (artifact.storageKey !== finalStorageKey) {
    // Older rows point at the mutable upload key. Preserve a verified
    // snapshot before issuing a GET URL; do not grant UPDATE on evidence
    // rows or trust a later replacement of the legacy upload object.
    const preserved = await storage.getObject(finalStorageKey);
    const candidate = preserved ?? await storage.getObject(artifact.storageKey);
    if (!candidate || createHash("sha256").update(candidate.body).digest("hex") !== artifact.sha256) {
      log.error({ event: "artifact.integrity_mismatch", artifactId: artifact.id });
      return { integrityMismatch: true };
    }
    if (!preserved) {
      await storage.putObject(finalStorageKey, candidate.body, artifact.mimeType);
    }
  }

  const url = await storage.presignGet(finalStorageKey, {
    expiresSeconds: 300,
  });
  return { url };
}

export function registerArtifactRoutes(
  app: FastifyInstance,
  db: Db,
  storage: ObjectStorage,
  requireAuth: RequireAuth,
): void {
  // POST /v1/artifacts/presign
  app.post(
    "/v1/artifacts/presign",
    { preHandler: requireAuth },
    async (req, reply) => {
      if (!req.auth) {
        return reply.status(401).send({ error: { code: "AUTH_REQUIRED" } });
      }
      const auth = req.auth;

      const parsed = presignRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_FAILED",
            metadata: {
              issues: parsed.error.issues.map((issue) => ({
                code: issue.code,
                path: issue.path,
              })),
            },
          },
        });
      }

      const { artifactId, fileName, sizeBytes } = parsed.data;
      const storageKey = getStorageKey(auth.workspaceId, artifactId);

      try {
        const uploadUrl = await storage.presignPut(storageKey, {
          contentType: "application/octet-stream",
          expiresSeconds: 900,
        });

        return {
          artifactId,
          storageKey,
          uploadUrl,
        };
      } catch (error) {
        req.log.error({ err: error, event: "presign.failed" });
        return reply.status(500).send({ error: { code: "STORAGE_FAILED" } });
      }
    },
  );

  // POST /v1/artifacts/finalize
  app.post(
    "/v1/artifacts/finalize",
    { preHandler: requireAuth },
    async (req, reply) => {
      if (!req.auth) {
        return reply.status(401).send({ error: { code: "AUTH_REQUIRED" } });
      }
      const auth = req.auth;

      const parsed = finalizeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_FAILED",
            metadata: {
              issues: parsed.error.issues.map((issue) => ({
                code: issue.code,
                path: issue.path,
              })),
            },
          },
        });
      }

      const { artifactId, fileName, purpose } = parsed.data;
      if (purpose !== undefined && !canManageCompanySettings(auth.role)) {
        return reply.status(403).send({ error: { code: "ROLE_FORBIDDEN" } });
      }
      const storageKey = getStorageKey(auth.workspaceId, artifactId);

      try {
        // Step 1: Check if object exists
        const obj = await storage.getObject(storageKey);
        if (!obj) {
          return reply.status(422).send({
            error: { code: "ARTIFACT_UPLOAD_INCOMPLETE" },
          });
        }

        // Step 2: Sniff MIME type
        let mimeType =
          purpose === "IMPORT"
            ? readImportFile(obj.body, fileName ?? "").mimeType
            : (await fileTypeFromBuffer(obj.body))?.mime;

        if (purpose === COMPANY_LOGO_PURPOSE && obj.body.length > COMPANY_LOGO_MAX_BYTES) {
          return reply.status(422).send({
            error: { code: "COMPANY_LOGO_TOO_LARGE", metadata: { maxBytes: COMPANY_LOGO_MAX_BYTES } },
          });
        }
        const allowed = purpose === COMPANY_LOGO_PURPOSE ? LOGO_MIME_TYPES : ALLOWED_MIME_TYPES;
        if (!mimeType || (purpose !== "IMPORT" && !allowed.has(mimeType))) {
          return reply.status(422).send({
            error: {
              code: "UNSUPPORTED_MEDIA_TYPE",
              metadata: { detected: mimeType ?? null },
            },
          });
        }

        // Step 3: Process images (strip EXIF)
        let finalBytes = obj.body;
        let logo: ProcessedLogo | undefined;
        if (mimeType.startsWith("image/")) {
          try {
            if (purpose === COMPANY_LOGO_PURPOSE) {
              logo = await processCompanyLogo(obj.body);
              finalBytes = logo.body;
              mimeType = logo.mimeType;
            } else {
              const image = sharp(obj.body);
              const metadata = await image.metadata();
              const format = metadata.format as
                | "jpeg"
                | "png"
                | "webp"
                | undefined;

              // Rotate first to bake orientation, then convert to buffer without EXIF
              finalBytes = await image
                .rotate()
                .toFormat(format ?? "jpeg")
                .toBuffer();
            }
          } catch (error) {
            req.log.error({
              err: error,
              event: "image.processing.failed",
              artifactId,
            });
            return reply.status(422).send({
              error: { code: "UNSUPPORTED_MEDIA_TYPE", metadata: { reason: "unprocessable_image" } },
            });
          }
        }

        // Step 4: Calculate SHA-256 of final bytes
        const sha256 = createHash("sha256").update(finalBytes).digest("hex");
        // Client PUT URLs address only the upload key. A different finalized
        // payload gets a different key, so a losing concurrent finalize cannot
        // overwrite the winner. Equal hashes only write the same bytes.
        const finalStorageKey = getFinalStorageKey(auth.workspaceId, artifactId, sha256);
        await storage.putObject(finalStorageKey, finalBytes, mimeType);

        // Step 5: Insert sourceArtifacts row
        try {
          const inserted = await inWorkspace(
            db,
            auth.workspaceId,
            async (tx) => {
              await tx.insert(sourceArtifacts).values({
                id: artifactId,
                workspaceId: auth.workspaceId,
                storageKey: finalStorageKey,
                sha256,
                mimeType,
                sizeBytes: BigInt(finalBytes.length),
                originalFileName: fileName ?? null,
                uploadedByPrincipalId: auth.principalId,
                ...(logo === undefined
                  ? {}
                  : {
                      purpose: COMPANY_LOGO_PURPOSE,
                      imageWidth: logo.width,
                      imageHeight: logo.height,
                      logoGround: logo.ground,
                    }),
              });

              const [row] = await tx
                .select()
                .from(sourceArtifacts)
                .where(
                  and(
                    eq(sourceArtifacts.workspaceId, auth.workspaceId),
                    eq(sourceArtifacts.id, artifactId),
                  ),
                );
              return row;
            },
          );

          if (!inserted) {
            return reply.status(500).send({
              error: { code: "STORAGE_FAILED" },
            });
          }

          return {
            id: inserted.id,
            workspaceId: inserted.workspaceId,
            storageKey: inserted.storageKey,
            sha256: inserted.sha256,
            mimeType: inserted.mimeType,
            sizeBytes: Number(inserted.sizeBytes),
            originalFileName: inserted.originalFileName,
            uploadedByPrincipalId: inserted.uploadedByPrincipalId,
            createdAt: inserted.createdAt,
          };
        } catch (error) {
          // Check for unique constraint violation (duplicate artifactId)
          if (
            error instanceof Error &&
            "cause" in error &&
            error.cause instanceof Error &&
            "code" in error.cause &&
            error.cause.code === "23505"
          ) {
            return reply.status(409).send({
              error: { code: "UNIQUE_CONSTRAINT_VIOLATION" },
            });
          }
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "23505"
          ) {
            return reply.status(409).send({
              error: { code: "UNIQUE_CONSTRAINT_VIOLATION" },
            });
          }
          req.log.error({ err: error, event: "finalize.failed", artifactId });
          return reply.status(500).send({
            error: { code: "STORAGE_FAILED" },
          });
        }
      } catch (error) {
        if (error instanceof ImportFileError) {
          return reply.status(422).send({ error: { code: error.code, metadata: error.metadata } });
        }
        req.log.error({ err: error, event: "finalize.failed", artifactId });
        return reply.status(500).send({ error: { code: "STORAGE_FAILED" } });
      }
    },
  );

  /**
   * Serves a stored file once `locate`, run inside the caller's workspace, has
   * authorized the record it hangs off and returned the file's row. Every
   * refusal is thrown from `locate`, so none of them ever reaches storage.
   */
  async function sendDownloadUrl(
    req: FastifyRequest,
    reply: FastifyReply,
    auth: AuthContext,
    read: <T>(execute: (tx: ReadTx) => Promise<T>) => Promise<T>,
    event: string,
    locate: (tx: TenantTx, auth: AuthContext) => Promise<ArtifactRow>,
  ) {
    try {
      const artifact = await read((tx) => locate(tx, auth));
      const presigned = await presignVerifiedArtifact(storage, auth.workspaceId, artifact, req.log);
      if ("integrityMismatch" in presigned) {
        return reply.status(409).send({ error: { code: "ARTIFACT_INTEGRITY_MISMATCH" } });
      }
      return presigned;
    } catch (error) {
      if (error instanceof ReadRefusal) {
        return reply.status(error.status).send(error.body());
      }
      req.log.error({ err: error, event });
      return reply.status(500).send({ error: { code: "DOWNLOAD_URL_FAILED" } });
    }
  }

  /**
   * The caller's own upload, before any command links it — the preview of a
   * file still being attached. Once a command links a file it belongs to that
   * record and downloads only through the record's route, which checks who may
   * read the record (review P1). Anything else is the same 404.
   */
  defineRead(
    app,
    { db, requireAuth },
    // "workspace": an unlinked upload belongs to its uploader, not to a branch.
    { path: "/v1/artifacts/:id/download-url", module: "CORE", roles: ANY_ROLE, branchScope: "workspace" },
    async ({ req, reply, auth, read }) =>
      sendDownloadUrl(req, reply, auth, read, "download_url.failed", async (tx, auth) => {
        const params = z.object({ id: z.uuid() }).safeParse(req.params);
        if (!params.success) throw invalidRequest();
        const { id } = params.data;
        const [row] = await tx
          .select()
          .from(sourceArtifacts)
          .where(
            and(
              eq(sourceArtifacts.workspaceId, auth.workspaceId),
              eq(sourceArtifacts.id, id),
              eq(sourceArtifacts.uploadedByPrincipalId, auth.principalId),
              notExists(
                tx
                  .select({ one: sql`1` })
                  .from(commandSourceArtifacts)
                  .where(
                    and(
                      eq(commandSourceArtifacts.workspaceId, auth.workspaceId),
                      eq(commandSourceArtifacts.artifactId, id),
                    ),
                  ),
              ),
            ),
          )
          .limit(1);
        if (!row) throw notFound();
        return row;
      }),
  );

  /**
   * The company's logo, for every signed-in member of that company (#889). The
   * bytes come through the API, not a storage URL, so nothing but a session of
   * this company ever opens them; an id that is not the current logo of the
   * caller's own company is the same 404 as one that does not exist. The id
   * changes with the logo, so a browser may keep the answer.
   */
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/company-logo/:artifactId", module: "CORE", roles: ANY_ROLE, branchScope: "workspace" },
    async ({ req, reply, auth, read }) => {
      const params = z.object({ artifactId: z.uuid() }).safeParse(req.params);
      if (!params.success) throw invalidRequest();
      const { artifactId } = params.data;
      const artifact = await read(async (tx) => {
        const [row] = await tx
          .select({
            storageKey: sourceArtifacts.storageKey,
            sha256: sourceArtifacts.sha256,
            mimeType: sourceArtifacts.mimeType,
          })
          .from(companySettings)
          .innerJoin(
            sourceArtifacts,
            and(
              eq(sourceArtifacts.workspaceId, companySettings.workspaceId),
              eq(sourceArtifacts.id, companySettings.logoArtifactId),
            ),
          )
          .where(
            and(eq(companySettings.workspaceId, auth.workspaceId), eq(companySettings.logoArtifactId, artifactId)),
          )
          .limit(1);
        return row;
      });
      if (artifact === undefined) throw notFound();
      const stored = await storage.getObject(artifact.storageKey);
      if (!stored || createHash("sha256").update(stored.body).digest("hex") !== artifact.sha256) {
        req.log.error({ event: "artifact.integrity_mismatch", artifactId });
        return reply.status(409).send({ error: { code: "ARTIFACT_INTEGRITY_MISMATCH" } });
      }
      return reply
        .header("cache-control", "private, max-age=31536000, immutable")
        .header("vary", "Authorization")
        .header("x-content-type-options", "nosniff")
        .type(artifact.mimeType)
        .send(Buffer.from(stored.body));
    },
  );

  /**
   * A scan of a vehicle document, for a caller who may read the vehicle's
   * documents: the DOCUMENTS module, the vehicle in the caller's branches, the
   * document on that vehicle, the file linked by the command that recorded it.
   */
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/assets/:assetId/documents/:documentId/artifacts/:artifactId/download-url",
      module: "DOCUMENTS",
      roles: DOCUMENT_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, reply, auth, read }) =>
      sendDownloadUrl(req, reply, auth, read, "document_download_url.failed", async (tx, auth) => {
        const params = z
          .object({ assetId: z.uuid(), documentId: z.uuid(), artifactId: z.uuid() })
          .safeParse(req.params);
        if (!params.success) throw invalidRequest();
        const { assetId, documentId, artifactId } = params.data;
        await requireScopedAsset(tx, auth, assetId);
        const [document] = await tx
          .select({ createdByCommandId: documents.createdByCommandId })
          .from(documents)
          .where(
            and(
              eq(documents.workspaceId, auth.workspaceId),
              eq(documents.id, documentId),
              eq(documents.assetId, assetId),
            ),
          )
          .limit(1);
        if (!document) throw notFound();
        return linkedArtifact(tx, auth.workspaceId, [document.createdByCommandId], artifactId);
      }),
  );

  /** The paper of a vehicle warranty, for a caller who may read that warranty (#767). */
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/assets/:assetId/warranties/:warrantyId/artifacts/:artifactId/download-url",
      module: "ASSETS",
      roles: DOCUMENT_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, reply, auth, read }) =>
      sendDownloadUrl(req, reply, auth, read, "warranty_download_url.failed", async (tx, auth) => {
        const params = z
          .object({ assetId: z.uuid(), warrantyId: z.uuid(), artifactId: z.uuid() })
          .safeParse(req.params);
        if (!params.success) throw invalidRequest();
        const { assetId, warrantyId, artifactId } = params.data;
        await requireScopedAsset(tx, auth, assetId);
        const versions = await warrantyVersions(tx, auth.workspaceId, assetId);
        const source = warrantyFiles(versions.rows, versions.files, warrantyId);
        if (!source) throw notFound();
        return linkedArtifact(tx, auth.workspaceId, [source.commandId], artifactId);
      }),
  );

  /**
   * A photo taken with a signalement, for a caller who may read the issue: the
   * MAINTENANCE module, the issue's vehicle in the caller's branches, the file
   * linked by the call that reported it or by one that sent its repair back.
   */
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/issues/:issueId/artifacts/:artifactId/download-url",
      module: "MAINTENANCE",
      roles: ANY_ROLE,
      branchScope: "per-record",
    },
    async ({ req, reply, auth, read }) =>
      sendDownloadUrl(req, reply, auth, read, "issue_download_url.failed", async (tx, auth) => {
        const params = z
          .object({ issueId: z.uuid(), artifactId: z.uuid() })
          .safeParse(req.params);
        if (!params.success) throw invalidRequest();
        const { issueId, artifactId } = params.data;
        const [issue] = await tx
          .select({
            assetId: operationalIssues.assetId,
            createdByCommandId: operationalIssues.createdByCommandId,
          })
          .from(operationalIssues)
          .where(
            and(
              eq(operationalIssues.workspaceId, auth.workspaceId),
              eq(operationalIssues.id, issueId),
            ),
          )
          .limit(1);
        if (!issue) throw notFound();
        await requireScopedAsset(tx, auth, issue.assetId);
        const sendBacks = await tx
          .select({ commandId: auditEvents.commandId })
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.workspaceId, auth.workspaceId),
              eq(auditEvents.entityType, "operational_issue"),
              eq(auditEvents.entityId, issueId),
              eq(auditEvents.eventType, "operational_issue.sent_back"),
            ),
          );
        return linkedArtifact(
          tx,
          auth.workspaceId,
          [issue.createdByCommandId, ...sendBacks.map((event) => event.commandId)],
          artifactId,
        );
      }),
  );

  /**
   * The invoice photo of a stock receipt (#757), for a caller who may read the
   * movement: the INVENTORY module, a Stock role, the movement's store in the
   * caller's branches, the file linked by the command that recorded it.
   */
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/stock/movements/:movementId/artifacts/:artifactId/download-url",
      module: "INVENTORY",
      roles: STOCK_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, reply, auth, read }) =>
      sendDownloadUrl(req, reply, auth, read, "stock_movement_download_url.failed", async (tx, auth) => {
        const params = z.object({ movementId: z.uuid(), artifactId: z.uuid() }).safeParse(req.params);
        if (!params.success) throw invalidRequest();
        const commandId = await scopedMovementCommand(tx, auth, params.data.movementId);
        return linkedArtifact(tx, auth.workspaceId, [commandId], params.data.artifactId);
      }),
  );

  /**
   * A picture or scan sent with one event of a record's history, for a caller
   * who may read that history (`canReadHistory`), among the files its line lists.
   */
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/history/:entityType/:entityId/:eventId/artifacts/:artifactId/download-url",
      module: "CORE",
      roles: ANY_ROLE,
      branchScope: "per-record",
    },
    async ({ req, reply, auth, modules, read }) =>
      sendDownloadUrl(req, reply, auth, read, "history_download_url.failed", async (tx, auth) => {
        const params = z
          .object({ entityType: historyEntityType, entityId: z.uuid(), eventId: z.uuid(), artifactId: z.uuid() })
          .safeParse(req.params);
        if (!params.success) throw invalidRequest();
        const { entityType, entityId, eventId, artifactId } = params.data;
        if (!modules.has(HISTORY_ENTITY_MODULE[entityType])) throw notFound();
        if (!(await canReadHistory(tx, auth, entityType, entityId))) throw notFound();
        const [event] = await tx
          .select({ commandId: auditEvents.commandId })
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.workspaceId, auth.workspaceId),
              eq(auditEvents.entityType, entityType),
              eq(auditEvents.entityId, entityId),
              eq(auditEvents.id, eventId),
            ),
          )
          .limit(1);
        if (!event) throw notFound();
        const files = await eventFiles(tx, auth.workspaceId, [
          { event_id: eventId, command_id: event.commandId, entity_type: entityType },
        ]);
        if (!files.get(eventId)?.some((file) => file.artifactId === artifactId)) throw notFound();
        return linkedArtifact(tx, auth.workspaceId, [event.commandId], artifactId);
      }),
  );

  /** The proof of a payment (#891), for a caller who may read what was owed. */
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/finance/payments/:paymentId/files/:artifactId/download-url",
      module: "FINANCE",
      roles: OWED_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, reply, auth, read }) =>
      sendDownloadUrl(req, reply, auth, read, "payment_download_url.failed", async (tx, auth) => {
        const params = z.object({ paymentId: z.uuid(), artifactId: z.uuid() }).safeParse(req.params);
        if (!params.success) throw invalidRequest();
        const [payment] = await tx
          .select({ settlementId: payments.settlementId, commandId: payments.createdByCommandId })
          .from(payments)
          .where(and(eq(payments.workspaceId, auth.workspaceId), eq(payments.id, params.data.paymentId)));
        if (!payment || !(await readableSettlement(tx, auth, payment.settlementId))) throw notFound();
        return linkedArtifact(tx, auth.workspaceId, [payment.commandId], params.data.artifactId);
      }),
  );

  /** The file an import was made from, exactly as it was sent, for whoever may open the import. */
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/imports/:id/file", module: "CORE", roles: COMPANY_SETTINGS_ROLES, branchScope: "per-record" },
    async ({ req, reply, auth, read }) =>
      sendDownloadUrl(req, reply, auth, read, "import_file_url.failed", async (tx, auth) => {
        const params = z.object({ id: z.uuid() }).safeParse(req.params);
        if (!params.success) throw invalidRequest();
        const [found] = await tx
          .select({ artifact: sourceArtifacts, preparedByPrincipalId: imports.preparedByPrincipalId })
          .from(imports)
          .innerJoin(
            sourceArtifacts,
            and(eq(sourceArtifacts.workspaceId, imports.workspaceId), eq(sourceArtifacts.id, imports.artifactId)),
          )
          .where(
            and(
              eq(imports.workspaceId, auth.workspaceId),
              eq(imports.id, params.data.id),
              ne(imports.status, "DISCARDED"),
            ),
          );
        if (found === undefined || !mayOpenImport(auth, found)) throw notFound();
        return found.artifact;
      }),
  );

  /**
   * A file behind a financial entry, for a caller who may read that entry. The
   * workspace-wide route above answers any member of the tenant; an entry is a
   * financial record read against the caller's branches, so its receipt must be
   * too — this route is the only one the finance screens use (PLAN §1.7).
   * Checked in order: the FINANCE module, the entry readable by the caller
   * (branches, then money scope: a driver's own entries, the workshop's
   * work-order costs; `readableEntrySql`), the file among the entry's
   * evidence; each miss is the same 404, and storage is never touched before
   * all pass. Every role may attach a receipt, so every role passes the gate.
   */
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/finance/entries/:entryId/evidence/:artifactId/download-url",
      module: "FINANCE",
      roles: ANY_ROLE,
      branchScope: "per-record",
    },
    async ({ req, reply, auth, read }) =>
      sendDownloadUrl(req, reply, auth, read, "entry_evidence_download_url.failed", async (tx, auth) => {
        const params = z
          .object({ entryId: z.uuid(), artifactId: z.uuid() })
          .safeParse(req.params);
        if (!params.success) throw invalidRequest();
        const { entryId, artifactId } = params.data;

        const [entry] = await tx
          .select({
            id: financialEntries.id,
            branchId: financialEntries.branchId,
            createdByCommandId: financialEntries.createdByCommandId,
          })
          .from(financialEntries)
          .where(
            and(
              eq(financialEntries.workspaceId, auth.workspaceId),
              eq(financialEntries.id, entryId),
            ),
          )
          .limit(1);
        if (!entry || !(await canReadEntry(tx, auth, entry.id))) throw notFound();

        const files = await entryEvidenceFiles(tx, auth.workspaceId, entry);
        if (!files.some((file) => file.artifactId === artifactId)) throw notFound();

        const [row] = await tx
          .select()
          .from(sourceArtifacts)
          .where(
            and(
              eq(sourceArtifacts.workspaceId, auth.workspaceId),
              eq(sourceArtifacts.id, artifactId),
            ),
          )
          .limit(1);
        if (!row) throw notFound();
        return row;
      }),
  );
}
