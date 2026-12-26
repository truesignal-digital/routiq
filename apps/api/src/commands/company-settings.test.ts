import { randomUUID } from "node:crypto";
import {
  COMPANY_LOGO_MAX_BYTES,
  companyCategoriesResponse,
  companySettingsResponse,
  meResponse,
  type CompanySettingsResponse,
  type Role,
} from "@routiq/contracts";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { Db } from "../db/client.js";
import * as schema from "../db/schema.js";
import { auditEvents, categories, sourceArtifacts, workspaces } from "../db/schema.js";
import { buildServer } from "../server.js";
import type { ObjectStorage } from "../storage/types.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { seedWorkspace } from "../test/seed.js";

const ALLOWED: readonly Role[] = ["DIRECTOR", "ADMIN"];
const REFUSED: readonly Role[] = ["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"];

/**
 * Company settings (#889, #350, #356): the company's name and its logo, set by
 * the Director and the Administrators, audited, and never another company's to
 * read, name or point at.
 */
describe("company settings", () => {
  let ownerPool: pg.Pool;
  let runtimePool: pg.Pool;
  let db: Db;
  let app: ReturnType<typeof buildServer>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let otherDirector: Actor;
  const actors = {} as Record<Role, Actor>;

  const files = new Map<string, Buffer>();
  const storage: ObjectStorage = {
    presignPut: async () => "https://storage.test/put",
    presignGet: async (key: string) => `https://storage.test/get/${key}`,
    getObject: async (key: string) => {
      const body = files.get(key);
      return body === undefined ? null : { body, contentType: "application/octet-stream" };
    },
    putObject: async (key: string, body: Uint8Array) => {
      files.set(key, Buffer.from(body));
    },
  };

  const picture = (colour: string, format: "png" | "jpeg" | "webp" = "png") =>
    sharp({ create: { width: 320, height: 100, channels: 4, background: colour } }).toFormat(format).toBuffer();

  async function finalize(by: Actor, bytes: Uint8Array, purpose: "COMPANY_LOGO" | "EVIDENCE" = "COMPANY_LOGO", ws = workspaceId) {
    const artifactId = randomUUID();
    files.set(`ws/${ws}/artifacts/${artifactId}`, Buffer.from(bytes));
    const response = await app.inject({
      method: "POST",
      url: "/v1/artifacts/finalize",
      headers: { authorization: `Bearer ${by.token}` },
      payload: { artifactId, fileName: "logo.png", ...(purpose === "EVIDENCE" ? {} : { purpose }) },
    });
    return { artifactId, status: response.statusCode, body: response.json() as { error?: { code: string } } };
  }

  async function uploadLogo(by: Actor, colour: string, ws = workspaceId): Promise<string> {
    const upload = await finalize(by, await picture(colour), "COMPANY_LOGO", ws);
    expect(upload.status, JSON.stringify(upload.body)).toBe(200);
    return upload.artifactId;
  }

  async function settings(by: Actor = actors.DIRECTOR): Promise<CompanySettingsResponse> {
    const { status, body } = await api.get(by.token, "/v1/company-settings");
    expect(status).toBe(200);
    return companySettingsResponse.parse(body);
  }

  const logoBytes = (by: Actor, artifactId: string) =>
    app.inject({
      method: "GET",
      url: `/v1/company-logo/${artifactId}`,
      headers: { authorization: `Bearer ${by.token}` },
    });

  async function change(by: Actor, name: string, payload: Record<string, unknown>) {
    const { version } = await settings(by);
    return api.ok(by.token, name, payload, { expectedVersion: version });
  }

  const auditOf = async (commandId: string) =>
    (
      await db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.workspaceId, workspaceId), eq(auditEvents.commandId, commandId)))
        .orderBy(desc(auditEvents.occurredAt))
    )[0];

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    ownerPool = new pg.Pool({ connectionString: ownerUrl });
    db = drizzle(ownerPool, { schema }) as unknown as Db;
    const runtimeUrl = new URL(ownerUrl);
    runtimeUrl.username = "routiq_app";
    runtimeUrl.password = "routiq_app";
    runtimePool = new pg.Pool({ connectionString: runtimeUrl.toString() });
    app = buildServer({
      db: drizzle(runtimePool, { schema }) as unknown as Db,
      authDb: db,
      storage,
      logger: false,
    });
    await app.ready();
    api = apiClient(app);
    workspaceId = (await seedWorkspace(db)).workspace.id;
    otherWorkspaceId = (await seedWorkspace(db)).workspace.id;
    for (const role of [...ALLOWED, ...REFUSED]) actors[role] = await seedActor(db, { workspaceId, role });
    otherDirector = await seedActor(db, { workspaceId: otherWorkspaceId, role: "DIRECTOR" });
  });

  afterAll(async () => {
    await app?.close();
    await runtimePool?.end();
    await ownerPool?.end();
  });

  describe("the company's name", () => {
    it("is changed by the Director and the Administrators, and audited with both names", async () => {
      const before = await settings();
      const renamed = await change(actors.ADMIN, "update-company-details", { name: "  Transports Mbarga  " });
      const after = await settings();
      expect(after).toMatchObject({ name: "Transports Mbarga", slug: before.slug, version: before.version + 1 });
      expect(await auditOf(renamed.commandId)).toMatchObject({
        eventType: "company-settings.details-changed",
        beforeState: { name: before.name },
        afterState: { name: "Transports Mbarga" },
      });
      const me = meResponse.parse((await api.get(actors.DRIVER.token, "/v1/me")).body);
      expect(me.workspaceName).toBe("Transports Mbarga");
    });

    it("writes no new version when the name is already in force", async () => {
      const before = await settings();
      const reply = await change(actors.DIRECTOR, "update-company-details", { name: before.name });
      expect(reply.rowVersion).toBe(before.version);
      expect((await auditOf(reply.commandId))?.eventType).toBe("command.no_change");
    });

    it("leaves the other company's name alone", async () => {
      const [other] = await db.select().from(workspaces).where(eq(workspaces.id, otherWorkspaceId));
      expect(other?.name).not.toBe("Transports Mbarga");
    });

    it("refuses a blank name and a stale version", async () => {
      const { version } = await settings();
      const blank = await api.send(actors.DIRECTOR.token, "update-company-details", { name: "   " }, { expectedVersion: version });
      expect(blank.status).toBe(400);
      const stale = await api.send(actors.DIRECTOR.token, "update-company-details", { name: "Autre" }, { expectedVersion: version - 1 });
      expect(stale).toMatchObject({ status: 409, body: { error: { code: "VERSION_CONFLICT" } } });
    });
  });

  describe("the theme", () => {
    it("is null until somebody chooses, then audited and seen by every role of this company only", async () => {
      expect((await settings()).theme).toBeNull();
      const before = meResponse.parse((await api.get(actors.DRIVER.token, "/v1/me")).body);
      expect(before.companyTheme).toBeUndefined();

      const set = await change(actors.ADMIN, "set-company-theme", { theme: "OCEAN" });
      expect((await settings()).theme).toBe("OCEAN");
      expect(await auditOf(set.commandId)).toMatchObject({
        eventType: "company-settings.theme-changed",
        beforeState: { theme: null },
        afterState: { theme: "OCEAN" },
      });
      for (const role of [...ALLOWED, ...REFUSED]) {
        const me = meResponse.parse((await api.get(actors[role].token, "/v1/me")).body);
        expect(me.companyTheme, role).toBe("OCEAN");
      }
      const otherMe = meResponse.parse((await api.get(otherDirector.token, "/v1/me")).body);
      expect(otherMe.companyTheme).toBeUndefined();
      expect((await settings(otherDirector)).theme).toBeNull();

      const again = await change(actors.DIRECTOR, "set-company-theme", { theme: "OCEAN" });
      expect((await auditOf(again.commandId))?.eventType).toBe("command.no_change");
    });

    it("keeps ROUTIQ as a choice, so a company that chose it is not asked again", async () => {
      await change(otherDirector, "set-company-theme", { theme: "ROUTIQ" });
      const me = meResponse.parse((await api.get(otherDirector.token, "/v1/me")).body);
      expect(me.companyTheme).toBe("ROUTIQ");
    });

    it("refuses an unknown theme and the roles that change no company setting", async () => {
      const { version } = await settings();
      const unknown = await api.send(actors.DIRECTOR.token, "set-company-theme", { theme: "NEON" }, { expectedVersion: version });
      expect(unknown.status).toBe(400);
      for (const role of REFUSED) {
        const refused = await api.send(actors[role].token, "set-company-theme", { theme: "PLUM" }, { expectedVersion: version });
        expect(refused.status, role).toBe(403);
      }
    });
  });

  describe("the logo", () => {
    it("is uploaded, replaced and removed, each audited", async () => {
      expect((await settings()).logo).toBeNull();
      const first = await uploadLogo(actors.DIRECTOR, "#c81e1e");
      const set = await change(actors.DIRECTOR, "set-company-logo", { artifactId: first });
      expect((await settings()).logo).toEqual({ artifactId: first, width: 320, height: 100, ground: "ANY" });
      expect(await auditOf(set.commandId)).toMatchObject({
        eventType: "company-settings.logo-changed",
        beforeState: { logoArtifactId: null },
        afterState: { logoArtifactId: first },
      });

      const second = await uploadLogo(actors.ADMIN, "#1e40c8");
      const replaced = await change(actors.ADMIN, "set-company-logo", { artifactId: second });
      expect(await auditOf(replaced.commandId)).toMatchObject({
        beforeState: { logoArtifactId: first },
        afterState: { logoArtifactId: second },
      });
      // The replaced picture is no longer the company's logo, so it is no longer served.
      expect((await logoBytes(actors.DIRECTOR, first)).statusCode).toBe(404);

      const removed = await change(actors.DIRECTOR, "remove-company-logo", {});
      expect(await auditOf(removed.commandId)).toMatchObject({
        eventType: "company-settings.logo-removed",
        beforeState: { logoArtifactId: second },
        afterState: { logoArtifactId: null },
      });
      expect((await settings()).logo).toBeNull();
      expect((await logoBytes(actors.DIRECTOR, second)).statusCode).toBe(404);
    });

    it("reaches every role of the company, and no one of another", async () => {
      const logo = await uploadLogo(actors.DIRECTOR, "#0f766e");
      await change(actors.DIRECTOR, "set-company-logo", { artifactId: logo });

      for (const role of [...ALLOWED, ...REFUSED]) {
        const me = meResponse.parse((await api.get(actors[role].token, "/v1/me")).body);
        expect(me.companyLogo?.artifactId, role).toBe(logo);
        const served = await logoBytes(actors[role], logo);
        expect(served.statusCode, role).toBe(200);
        expect(served.headers).toMatchObject({
          "content-type": "image/webp",
          "cache-control": "private, max-age=31536000, immutable",
          vary: expect.stringContaining("Authorization"),
        });
        expect((await sharp(served.rawPayload).metadata()).format).toBe("webp");
      }

      expect((await logoBytes(otherDirector, logo)).statusCode).toBe(404);
      const otherMe = meResponse.parse((await api.get(otherDirector.token, "/v1/me")).body);
      expect(otherMe.companyLogo).toBeUndefined();
      expect((await settings(otherDirector)).logo).toBeNull();
      const signedOut = await app.inject({ method: "GET", url: `/v1/company-logo/${logo}` });
      expect(signedOut.statusCode).toBe(401);
    });

    it("cannot be another company's upload, a receipt or an unknown file", async () => {
      const foreign = await uploadLogo(otherDirector, "#111827", otherWorkspaceId);
      const receipt = await finalize(actors.DIRECTOR, await picture("#ffffff"), "EVIDENCE");
      expect(receipt.status).toBe(200);
      const { version, logo } = await settings();
      for (const artifactId of [foreign, receipt.artifactId, randomUUID()]) {
        const refused = await api.send(actors.DIRECTOR.token, "set-company-logo", { artifactId }, { expectedVersion: version });
        expect(refused).toMatchObject({
          status: 422,
          body: { error: { code: "REFERENCE_NOT_FOUND", metadata: { referenceType: "companyLogo" } } },
        });
      }
      expect(await settings()).toMatchObject({ version, logo });
    });

    it("takes PNG, JPEG and WebP by their bytes, and keeps none of the original file", async () => {
      for (const format of ["png", "jpeg", "webp"] as const) {
        const original = await picture("#7c3aed", format);
        const upload = await finalize(actors.DIRECTOR, original);
        expect(upload.status, format).toBe(200);
        const [row] = await db.select().from(sourceArtifacts).where(eq(sourceArtifacts.id, upload.artifactId));
        expect(row).toMatchObject({ mimeType: "image/webp", purpose: "COMPANY_LOGO" });
        expect(files.get(row!.storageKey)?.equals(original)).toBe(false);
      }
    });

    it("refuses an SVG, a PDF and an oversized file whatever their name says", async () => {
      const svg = Buffer.from(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
      expect(await finalize(actors.DIRECTOR, svg)).toMatchObject({ status: 422, body: { error: { code: "UNSUPPORTED_MEDIA_TYPE" } } });
      const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
      expect(await finalize(actors.DIRECTOR, pdf)).toMatchObject({ status: 422, body: { error: { code: "UNSUPPORTED_MEDIA_TYPE" } } });
      const large = Buffer.concat([await picture("#000000"), Buffer.alloc(COMPANY_LOGO_MAX_BYTES)]);
      expect(await finalize(actors.DIRECTOR, large)).toMatchObject({ status: 422, body: { error: { code: "COMPANY_LOGO_TOO_LARGE" } } });
    });
  });

  it("refuses every other role: reading, uploading a logo and all three changes", async () => {
    const logo = await uploadLogo(actors.DIRECTOR, "#92400e");
    const png = await picture("#92400e");
    for (const role of REFUSED) {
      const by = actors[role];
      expect((await api.get(by.token, "/v1/company-settings")).status, role).toBe(403);
      expect((await api.get(by.token, "/v1/company-settings/categories")).status, role).toBe(403);
      expect(await finalize(by, png), role).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
      for (const [name, payload] of [
        ["update-company-details", { name: "X" }],
        ["set-company-logo", { artifactId: logo }],
        ["remove-company-logo", {}],
      ] as const) {
        const refused = await api.send(by.token, name, payload, { expectedVersion: 0 });
        expect(refused, `${role} ${name}`).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
      }
    }
  });

  it("lists every category of this company, the inactive ones included, and none of another's", async () => {
    await db.insert(categories).values([
      { workspaceId, kind: "SUPPLIER_TYPE", code: "TOWING", labelFr: "Dépanneuse", labelEn: "Tow truck", active: false },
      { workspaceId: otherWorkspaceId, kind: "SUPPLIER_TYPE", code: "SECRET", labelFr: "Secret", labelEn: "Secret" },
    ]);
    for (const role of ALLOWED) {
      const { status, body } = await api.get(actors[role].token, "/v1/company-settings/categories");
      expect(status).toBe(200);
      const { categories: listed } = companyCategoriesResponse.parse(body);
      expect(listed.find((category) => category.code === "TOWING")).toMatchObject({ active: false, labelFr: "Dépanneuse" });
      expect(listed.some((category) => category.code === "SECRET")).toBe(false);
    }
  });
});
