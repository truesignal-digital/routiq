import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ImportResponse, ImportRowsResponse, ImportsResponse, Role } from "@routiq/contracts";
import { and, eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../auth/local.js";
import {
  approvalRules,
  assets,
  backgroundJobs,
  branches,
  categories,
  commands,
  documents,
  financialEntries,
  inventoryItems,
  memberships,
  meterReadings,
  parties,
  persons,
  postingPeriods,
  stockMovements,
  workspaceModules,
} from "../db/schema.js";
import { runOneStep } from "../jobs/runner.js";
import { createTestApp } from "../test/fixture.js";
import { memoryStorage } from "../test/memory-storage.js";
import { seedMember, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { runImport } from "./run-import.js";

const CLEAN = "09-vehicules-modele-propre.csv";
const BY_HAND = "01-vehicules-flotte.xlsx";
const sample = (name: string) => readFileSync(new URL(`./samples/${name}`, import.meta.url));

/** The whole way, from the file to the vehicles (ADR-0021). Its own database: the runner serves every company. */
describe("importing vehicles", () => {
  const storage = memoryStorage();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let workspaceId: string;
  let director: string;

  beforeAll(async () => {
    ctx = await createTestApp({ isolated: true, storage });
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await ctx.db.delete(backgroundJobs);
    ({ workspaceId, token: director } = await company());
  });

  async function company() {
    const { workspace } = await seedWorkspace(ctx.db);
    await ctx.db.insert(branches).values([
      { workspaceId: workspace.id, code: "YDE", name: "Yaoundé" },
      { workspaceId: workspace.id, code: "BFS", name: "Bafoussam" },
    ]);
    return { workspaceId: workspace.id, token: (await member("DIRECTOR", { workspaceId: workspace.id, allBranches: true })).token };
  }

  async function member(role: Role, scope: { workspaceId?: string; allBranches?: boolean; branchIds?: string[] }) {
    const company = scope.workspaceId ?? workspaceId;
    const { principal, membership } = await seedMember(ctx.db, { ...scope, workspaceId: company, role });
    const { token } = await createSession(ctx.db, { workspaceId: company, principalId: principal.id });
    return { token, membershipId: membership.id };
  }

  const get = (url: string, token = director) => ctx.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });

  async function read(importId: string, token = director): Promise<ImportResponse> {
    const response = await get(`/v1/imports/${importId}`, token);
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  }

  async function rows(importId: string, query = "", token = director): Promise<ImportRowsResponse["rows"]> {
    const response = await get(`/v1/imports/${importId}/rows${query}`, token);
    expect(response.statusCode, response.body).toBe(200);
    return (response.json() as ImportRowsResponse).rows;
  }

  function send(name: string, payload: Record<string, unknown>, envelope: Record<string, unknown> = {}, token = director) {
    return ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        version: 1,
        envelope: { commandId: randomUUID(), idempotencyKey: `idem-${randomUUID()}`, origin: "HUMAN_UI", ...envelope },
        payload,
      },
    });
  }

  /** A command on the import as it is now. */
  async function change(name: string, importId: string, payload: Record<string, unknown> = {}, token = director) {
    const { rowVersion } = await read(importId, token);
    return send(name, { importId, ...payload }, { expectedVersion: rowVersion }, token);
  }

  async function ok(response: Promise<Awaited<ReturnType<typeof send>>>) {
    const { statusCode, body } = await response;
    expect(statusCode, body).toBe(200);
  }

  async function upload(name: string, body: Uint8Array = sample(name), token = director, company = workspaceId) {
    const artifactId = randomUUID();
    storage.files.set(`ws/${company}/artifacts/${artifactId}`, body);
    const response = await ctx.app.inject({
      method: "POST",
      url: "/v1/artifacts/finalize",
      headers: { authorization: `Bearer ${token}` },
      payload: { artifactId, fileName: name, purpose: "IMPORT" },
    });
    return { artifactId, response };
  }

  async function start(name: string, body?: Uint8Array, token = director, company = workspaceId, kind = "VEHICLES") {
    const { artifactId, response } = await upload(name, body, token, company);
    expect(response.statusCode, response.body).toBe(200);
    const importId = randomUUID();
    return { importId, response: await send("start-import", { importId, artifactId, kind }, { sourceArtifactIds: [artifactId] }, token) };
  }

  /** Answers every question with its first option, or the one given, until none is left. */
  async function answerAll(importId: string, given: Record<string, string> = {}, token = director) {
    for (;;) {
      const open = (await read(importId, token)).questions.filter((question) => question.answer === undefined);
      if (open.length === 0) return;
      const answers = open.map((question) => ({
        question: question.code,
        answer: given[question.code] ?? question.suggestion ?? question.options?.[0]?.code ?? "",
        ...(question.seen === undefined ? {} : { seen: question.seen }),
      }));
      await ok(change("answer-import-questions", importId, { answers }, token));
    }
  }

  async function confirm(importId: string, token = director) {
    const { counts, sheets } = await read(importId, token);
    if (sheets.some((sheet) => sheet.included && sheet.columns.some((column) => !column.sure))) await agreeToColumns(importId, token);
    const { ready, waiting, toFix, existing, leftOut } = counts;
    return change("confirm-import", importId, { seen: { ready, waiting, toFix, existing, leftOut } }, token);
  }

  /** What pressing Continue on the columns screen sends. */
  async function agreeToColumns(importId: string, token = director) {
    const { sheets } = await read(importId, token);
    await ok(
      change(
        "set-import-columns",
        importId,
        {
          sheets: sheets.map(({ position, included, headerLine, columns }) => ({
            position,
            included,
            headerLine,
            columns: columns.filter((column) => column.withheld !== true).map(({ index, field }) => ({ index, field })),
          })),
        },
        token,
      ),
    );
  }

  const step = () => runOneStep({ db: ctx.runtimeDb, authDb: ctx.db, log }, runImport);
  async function runAll() {
    for (let left = 100; left > 0; left -= 1) if (!(await step())) return;
    throw new Error("the import never finished");
  }
  const letTheRetryPass = () => ctx.db.update(backgroundJobs).set({ runAfter: new Date(Date.now() - 1000) });

  const vehicles = async (company = workspaceId) => ctx.db.select().from(assets).where(eq(assets.workspaceId, company)).orderBy(assets.assetCode);

  async function readyToConfirm(name = CLEAN, body?: Uint8Array) {
    const { importId, response } = await start(name, body);
    expect(response.statusCode, response.body).toBe(200);
    await answerAll(importId, { "in-service": "NOT_YET" });
    return importId;
  }

  it("saves nothing before the confirmation, then every vehicle, and says so from the records", async () => {
    const importId = await readyToConfirm();
    expect(await vehicles()).toEqual([]);
    const before = await read(importId);
    expect(before.counts).toEqual({ total: 12, ready: 12, waiting: 0, toFix: 0, existing: 0, leftOut: 0, saved: 0 });
    expect(before.run).toBeUndefined();

    await ok(confirm(importId));
    expect((await read(importId)).run).toEqual({ state: "RUNNING", total: 12, done: 0, refused: 0 });
    await runAll();

    const after = await read(importId);
    expect(after.run).toEqual({ state: "FINISHED", total: 12, done: 12, refused: 0 });
    expect(after.result).toEqual({
      records: 12,
      agreedRecords: 12,
      totals: { acquisitionAmount: 311_400_000 },
      agreedTotals: { acquisitionAmount: 311_400_000 },
    });
    expect((await vehicles()).map((vehicle) => [vehicle.assetCode, vehicle.lifecycleStatus])).toEqual(
      Array.from({ length: 12 }, (_, index) => [`VH${String(index + 1).padStart(3, "0")}`, "REGISTERED"]),
    );
    const receipts = await ctx.db.select().from(commands).where(and(eq(commands.workspaceId, workspaceId), isNotNull(commands.importRowId)));
    expect(new Set(receipts.map((receipt) => receipt.origin))).toEqual(new Set(["CSV_IMPORT"]));
  });

  it("still matches what was confirmed after somebody corrects an imported price", async () => {
    const importId = await readyToConfirm();
    await ok(confirm(importId));
    await runAll();
    const [vehicle] = await vehicles();
    await ok(send("update-asset-details", { assetId: vehicle!.id, acquisitionAmountMinor: 1 }, { expectedVersion: vehicle!.rowVersion }));
    expect((await read(importId)).result).toMatchObject({
      totals: { acquisitionAmount: 311_400_000 },
      agreedTotals: { acquisitionAmount: 311_400_000 },
    });
  });

  it("carries on after row 7 when the server stopped, without saving a vehicle twice", async () => {
    const importId = await readyToConfirm();
    await ok(confirm(importId));
    for (let row = 0; row < 7; row += 1) await step();
    expect(await vehicles()).toHaveLength(7);
    // The process died holding the job: its lease runs out and another process takes it.
    await ctx.db.update(backgroundJobs).set({ leaseToken: randomUUID(), leaseUntil: new Date(Date.now() - 1000) });
    await runAll();
    expect(await vehicles()).toHaveLength(12);
    expect((await read(importId)).run).toMatchObject({ state: "FINISHED", done: 12 });
  });

  it("saves each vehicle once when two servers run at the same time", async () => {
    const importId = await readyToConfirm();
    await ok(confirm(importId));
    await Promise.all([runAll(), runAll()]);
    await runAll();
    expect(await vehicles()).toHaveLength(12);
    expect((await read(importId)).run).toMatchObject({ state: "FINISHED", done: 12, refused: 0 });
  });

  it("takes one of two confirmations sent at the same time, and none after the end", async () => {
    const importId = await readyToConfirm();
    const both = await Promise.all([confirm(importId), confirm(importId)]);
    expect(both.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    await runAll();
    expect(await vehicles()).toHaveLength(12);
    expect((await confirm(importId)).statusCode).toBeGreaterThanOrEqual(400);
    await runAll();
    expect(await vehicles()).toHaveLength(12);
  });

  it("names the same problem once, and settles it in all its rows with one answer or by emptying them", async () => {
    const file = ["Immatriculation;Type;Agence;Km;Date du relevé", "LT 101 AA;camion benne;Yaoundé;HS;", "LT 102 AA;Camion Benne;Yaoundé;hs;", "LT 103 AA;Camion;Yaoundé;12 000;01/12/2026"];
    const { importId, response } = await start("parc.csv", Buffer.from(file.join("\n")));
    expect(response.statusCode, response.body).toBe(200);
    await answerAll(importId, { "in-service": "NOT_YET" });
    expect((await read(importId)).problems).toEqual([
      { field: "assetClass", code: "UNKNOWN_CHOICE", words: "camion benne", suggestion: "TRUCK", rows: 2, lines: [{ sheet: 0, line: 2 }, { sheet: 0, line: 3 }] },
      { field: "odometer", code: "UNREADABLE", words: "HS", rows: 2, lines: [{ sheet: 0, line: 2 }, { sheet: 0, line: 3 }] },
    ]);
    await ok(
      change("correct-import-rows", importId, {
        changes: [
          { type: "SAME_WORDS", field: "assetClass", from: "camion benne", to: "TRUCK" },
          { type: "SAME_WORDS", field: "odometer", from: "HS", to: null },
        ],
      }),
    );
    const settled = await read(importId);
    expect(settled.problems).toEqual([]);
    expect(settled.counts).toMatchObject({ total: 3, ready: 3, toFix: 0 });
  });

  it("keeps a cell empty once the person empties a date copied from the line above", async () => {
    const file = ["Immatriculation;Type;Agence;Date d'achat", "LT 101 AA;Camion;Yaoundé;15/06/2021", "LT 102 AA;Camion;Yaoundé;", "LT 103 AA;Camion;Yaoundé;"];
    const { importId, response } = await start("parc.csv", Buffer.from(file.join("\n")));
    expect(response.statusCode, response.body).toBe(200);
    await answerAll(importId, { "in-service": "NOT_YET" });
    const dates = async () => (await rows(importId)).map((row) => row.values["acquisitionDate"]);
    expect(await dates()).toEqual(["2021-06-15", "2021-06-15", "2021-06-15"]);
    const rowId = (await rows(importId))[1]?.id;
    const empty = () => ok(change("correct-import-rows", importId, { changes: [{ type: "CELL", rowId, field: "acquisitionDate", value: null }] }));
    await empty();
    expect(await dates()).toEqual(["2021-06-15", undefined, "2021-06-15"]);
    await empty();
    expect(await dates()).toEqual(["2021-06-15", undefined, "2021-06-15"]);
    expect((await read(importId)).questions.find((question) => question.code.startsWith("fill-down."))).toMatchObject({ answer: "COPY", rows: 1 });
  });

  it("reads a file that holds characters the database refuses", async () => {
    const text = "\ufeffImmatriculation;Type;Agence;Marque\nLT 1\u000001 AA;Camion;Yaoundé;Mer\ud800cedes";
    const { importId, response } = await start("parc.csv", Buffer.from(text, "utf16le"));
    expect(response.statusCode, response.body).toBe(200);
    expect((await rows(importId))[0]?.values).toMatchObject({ registrationNumber: "LT 101 AA" });
  });

  it("puts a vehicle in service and keeps its odometer when the person says so", async () => {
    const { importId } = await start(BY_HAND);
    await agreeToColumns(importId);
    await answerAll(importId, { "in-service": "SINCE_PURCHASE", "asset-code": "PLATE", "reading-date": "2026-11-30" });
    const wrong = await rows(importId, "?state=TO_FIX");
    const body = wrong.find((row) => row.issues.some((issue) => issue.field === "assetClass"));
    await ok(
      change("correct-import-rows", importId, {
        changes: [{ type: "SAME_WORDS", field: "assetClass", from: body?.original["assetClass"], to: "TRUCK" }],
      }),
    );
    const { counts } = await read(importId);
    expect(counts).toMatchObject({ total: 23, leftOut: 1 });
    await ok(confirm(importId));
    await runAll();

    const after = await read(importId);
    expect(after.run).toMatchObject({ state: "FINISHED", done: counts.ready, refused: 0 });
    const saved = await vehicles();
    expect(saved).toHaveLength(counts.ready);
    expect(new Set(saved.map((vehicle) => vehicle.lifecycleStatus))).toEqual(new Set(["IN_SERVICE"]));
    // The file gave a day and no hour, so both vehicle reads give the day alone.
    const [reading] = await ctx.db.select().from(meterReadings).where(eq(meterReadings.workspaceId, workspaceId));
    expect((await get(`/v1/assets/${reading?.assetId}`)).json().lastReading).toMatchObject({ observedOn: "2026-11-30" });
    expect((await get(`/v1/assets/${reading?.assetId}/readings`)).json().items).toMatchObject([{ observedOn: "2026-11-30" }]);
  });

  it("asks about vehicles the file calls sold, and leaves them out or in as told", async () => {
    const file = Buffer.from(
      ["Immatriculation;Type;Agence;Observations", "LT 100 AA;CAMION;YDE;", "LT 200 BB;CAMION;YDE;Vendu en 2023", "TOTAL;2;;"].join("\n"),
    );
    const { importId, response } = await start("parc.csv", file);
    expect(response.statusCode, response.body).toBe(200);
    const asked = (await read(importId)).questions.find((question) => question.code === "gone-rows");
    expect(asked).toMatchObject({ type: "choice", rows: 1 });
    expect(asked?.answer).toBeUndefined();

    await answerAll(importId, { "gone-rows": "LEAVE_OUT", "in-service": "NOT_YET" });
    expect((await read(importId)).counts).toMatchObject({ total: 2, ready: 1, leftOut: 1, toFix: 0 });
    // The file's own total line is no vehicle: the count and the list both pass it by.
    expect(await rows(importId, "?state=LEFT_OUT")).toMatchObject([{ line: 3, reason: "BY_CHOICE" }]);
    expect((await rows(importId)).at(-1)).toMatchObject({ line: 4, state: "LEFT_OUT", reason: "TOTAL" });

    await ok(change("answer-import-questions", importId, { answers: [{ question: "gone-rows", answer: "INCLUDE" }] }));
    expect((await read(importId)).counts).toMatchObject({ total: 2, ready: 2, leftOut: 0 });
  });

  it("refuses the same file twice and takes the longer one for its new row only", async () => {
    const first = await readyToConfirm();
    const again = await start(CLEAN);
    expect(again.response.statusCode).toBe(409);
    expect(again.response.json()).toMatchObject({ error: { code: "IMPORT_FILE_ALREADY_USED", metadata: { importId: first } } });
    await ok(confirm(first));
    await runAll();

    const text = sample(CLEAN).toString("utf8").trimEnd();
    const longer = await readyToConfirm(CLEAN, Buffer.from(`${text}\r\nVH013;Camion;Douala;LT 999 ZZ;MAN;TGS;2020;10/01/2021;30000000\r\n`));
    expect((await read(longer)).counts).toMatchObject({ total: 13, ready: 1, existing: 12 });
    await ok(confirm(longer));
    await runAll();
    expect(await vehicles()).toHaveLength(13);
  });

  it("lets the same file be used again once the draft is put away", async () => {
    const { importId } = await start(CLEAN);
    await ok(change("discard-import", importId));
    expect((await get(`/v1/imports/${importId}`)).statusCode).toBe(404);
    expect((await start(CLEAN)).response.statusCode).toBe(200);
  });

  it("refuses a confirmation of other numbers than the ones on the screen", async () => {
    const importId = await readyToConfirm();
    const { rowVersion } = await read(importId);
    const seen = { ready: 11, waiting: 0, toFix: 0, existing: 0, leftOut: 0 };
    const response = await send("confirm-import", { importId, seen }, { expectedVersion: rowVersion });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: "IMPORT_CHANGED", metadata: { ready: 12 } } });
  });

  it("does not start while a question is open", async () => {
    const { importId } = await start(CLEAN);
    const response = await confirm(importId);
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: { code: "IMPORT_NOT_READY", metadata: { open: expect.arrayContaining(["in-service"]) } } });
  });

  it("runs one import of a company at a time", async () => {
    const first = await readyToConfirm();
    const text = sample(CLEAN).toString("utf8").replaceAll("VH0", "VX0").replaceAll("LT ", "CE ");
    const second = await readyToConfirm(CLEAN, Buffer.from(text));
    await ok(confirm(first));
    const response = await confirm(second);
    expect([response.statusCode, response.json().error.code]).toEqual([409, "IMPORT_ALREADY_RUNNING"]);
    const held = await change("correct-import-rows", first, { changes: [{ type: "CELL", rowId: (await rows(first))[0]?.id, field: "model", value: "X" }] });
    expect([held.statusCode, held.json().error.code]).toEqual([409, "IMPORT_ALREADY_RUNNING"]);
  });

  it("stops when the person who confirmed lost their access, and saves nothing more", async () => {
    const importId = await readyToConfirm();
    await ok(confirm(importId));
    await step();
    await ctx.db.update(memberships).set({ role: "CASHIER" }).where(eq(memberships.workspaceId, workspaceId));
    await runAll();
    expect(await vehicles()).toHaveLength(1);
    await ctx.db.update(memberships).set({ role: "DIRECTOR" }).where(eq(memberships.workspaceId, workspaceId));
    expect((await read(importId)).run).toMatchObject({ state: "STOPPED", done: 1, code: "IMPORT_CONFIRMER_ACCESS_LOST" });

    // Confirming again carries on with what is left.
    await ok(confirm(importId));
    await runAll();
    expect(await vehicles()).toHaveLength(12);
  });

  it("keeps the other rows when one is refused, and says which", async () => {
    const importId = await readyToConfirm();
    await ok(confirm(importId));
    // Somebody registers one of the plates by hand between the check and the job.
    await ok(
      ctx.app.inject({
        method: "POST",
        url: "/v1/commands/register-asset",
        headers: { authorization: `Bearer ${director}` },
        payload: {
          version: 2,
          envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI" },
          payload: { assetId: randomUUID(), assetCode: "AUTRE", assetClassCode: "TRUCK", templateCode: "TRUCKING", branchCode: "DLA", registrationNumber: "LT 204 CD", customValues: {} },
        },
      }),
    );
    await runAll();
    const after = await read(importId);
    expect(after.run).toMatchObject({ state: "FINISHED", total: 12, done: 11, refused: 1 });
    expect(after.result).toMatchObject({ records: 11, agreedRecords: 12 });
    expect((await rows(importId)).find((row) => row.line === 3)).toMatchObject({ state: "EXISTING", failure: "DUPLICATE_REGISTRATION_NUMBER" });
  });

  it("shows a company's own approval rule before the confirmation, not after", async () => {
    await ctx.db.delete(approvalRules).where(and(eq(approvalRules.workspaceId, workspaceId), eq(approvalRules.commandType, "register-asset")));
    await ctx.db.insert(approvalRules).values({ workspaceId, commandType: "register-asset", requiredRole: "ADMIN" });
    const importId = await readyToConfirm();
    expect((await read(importId)).counts).toMatchObject({ ready: 0, toFix: 12 });
    expect((await rows(importId))[0]?.issues).toEqual([{ code: "APPROVAL_RULE" }]);
  });

  it("offers a member of one branch only that branch, and hides the imports of others", async () => {
    const others = await readyToConfirm();
    const [yaounde] = await ctx.db.select().from(branches).where(and(eq(branches.workspaceId, workspaceId), eq(branches.code, "YDE")));
    const { token } = await member("ADMIN", { branchIds: [yaounde?.id ?? ""] });
    expect((await get(`/v1/imports/${others}`, token)).statusCode).toBe(404);
    expect((await get(`/v1/imports/${others}/rows`, token)).statusCode).toBe(404);
    expect((await get(`/v1/imports/${others}/file`, token)).statusCode).toBe(404);
    expect(((await get("/v1/imports", token)).json() as ImportsResponse).imports).toEqual([]);

    const own = Buffer.from(sample(CLEAN).toString("utf8").replaceAll("2014", "2013"));
    const { importId } = await start(CLEAN, own, token);
    await answerAll(importId, { "in-service": "NOT_YET" }, token);
    const wrong = await rows(importId, "?state=TO_FIX", token);
    expect(wrong.length).toBeGreaterThan(0);
    expect(wrong.every((row) => row.issues.some((issue) => issue.field === "branch"))).toBe(true);
    const douala = await change("correct-import-rows", importId, { changes: [{ type: "CELL", rowId: wrong[0]?.id, field: "branch", value: "DLA" }] }, token);
    expect(douala.statusCode).toBe(200);
    expect((await rows(importId, "?state=TO_FIX", token)).map((row) => row.id)).toContain(wrong[0]?.id);
  });

  it("answers another company as if the import did not exist", async () => {
    const importId = await readyToConfirm();
    const other = await company();
    for (const url of [`/v1/imports/${importId}`, `/v1/imports/${importId}/rows`, `/v1/imports/${importId}/file`]) {
      expect((await get(url, other.token)).statusCode).toBe(404);
    }
    const response = await send("discard-import", { importId }, { expectedVersion: 1 }, other.token);
    expect([response.statusCode, response.json().error.code]).toEqual([422, "REFERENCE_NOT_FOUND"]);

    // Nor may it use the other company's uploaded file.
    const { artifactId } = await upload(BY_HAND);
    const stolen = await send("start-import", { importId: randomUUID(), artifactId, kind: "VEHICLES" }, { sourceArtifactIds: [artifactId] }, other.token);
    expect([stolen.statusCode, stolen.json().error.code]).toEqual([422, "REFERENCE_NOT_FOUND"]);
  });

  it("does not take a row id from a request", async () => {
    const importId = await readyToConfirm();
    const [row] = await rows(importId);
    const commandId = randomUUID();
    const response = await ctx.app.inject({
      method: "POST",
      url: "/v1/commands/register-asset",
      headers: { authorization: `Bearer ${director}` },
      payload: {
        version: 2,
        importRowId: row?.id,
        envelope: { commandId, idempotencyKey: randomUUID(), origin: "HUMAN_UI", importRowId: row?.id },
        payload: { assetId: randomUUID(), assetCode: "A1", assetClassCode: "TRUCK", templateCode: "TRUCKING", branchCode: "DLA", customValues: {} },
      },
    });
    expect([200, 400]).toContain(response.statusCode);
    expect(await ctx.db.select().from(commands).where(and(eq(commands.workspaceId, workspaceId), isNotNull(commands.importRowId)))).toEqual([]);
  });

  it("refuses a file it cannot read with the reason, and any role but Direction and Administrators", async () => {
    const old = await upload("10-ancien-excel-97.xls");
    expect([old.response.statusCode, old.response.json().error.code]).toEqual([422, "IMPORT_FILE_OLD_FORMAT"]);
    const { token } = await member("FINANCE", { allBranches: true });
    expect((await upload(CLEAN, undefined, token)).response.statusCode).toBe(403);
    expect((await get("/v1/imports", token)).statusCode).toBe(403);
    // Without the purpose, a spreadsheet is still not an attachment.
    const artifactId = randomUUID();
    storage.files.set(`ws/${workspaceId}/artifacts/${artifactId}`, sample(BY_HAND));
    const plainUpload = await ctx.app.inject({
      method: "POST",
      url: "/v1/artifacts/finalize",
      headers: { authorization: `Bearer ${director}` },
      payload: { artifactId, fileName: BY_HAND },
    });
    expect([plainUpload.statusCode, plainUpload.json().error.code]).toEqual([422, "UNSUPPORTED_MEDIA_TYPE"]);
  });

  it("stops when the module is switched off meanwhile", async () => {
    const importId = await readyToConfirm();
    await ok(confirm(importId));
    const [{ id: updatedByCommandId = "" } = {}] = await ctx.db.select({ id: commands.id }).from(commands).where(eq(commands.workspaceId, workspaceId)).limit(1);
    await ctx.db.insert(workspaceModules).values({ workspaceId, moduleCode: "ASSETS", enabled: false, updatedByCommandId });
    await runAll();
    expect((await read(importId)).run).toMatchObject({ state: "STOPPED", done: 0, code: "IMPORT_MODULE_OFF" });
  });

  it("takes back a correction, and leaves a row out when asked", async () => {
    const importId = await readyToConfirm();
    const [row] = await rows(importId);
    const cell = (value: string | null) => change("correct-import-rows", importId, { changes: [{ type: "CELL", rowId: row?.id, field: "modelYear", value }] });
    await ok(cell("abc"));
    expect((await rows(importId))[0]).toMatchObject({ state: "TO_FIX", corrected: { modelYear: "abc" }, original: { modelYear: "2014" } });
    await ok(cell("2014"));
    expect((await rows(importId))[0]).toMatchObject({ state: "READY", corrected: {} });
    await ok(change("correct-import-rows", importId, { changes: [{ type: "DECISION", rowIds: [row?.id], decision: "SKIP" }] }));
    expect((await read(importId)).counts).toMatchObject({ ready: 11, leftOut: 1 });
    expect((await rows(importId))[0]).toMatchObject({ state: "LEFT_OUT", reason: "BY_CHOICE" });
  });

  it("tries a row again after a fault, under the same key", async () => {
    const importId = await readyToConfirm();
    await ok(confirm(importId));
    const broken = { ...ctx.runtimeDb } as typeof ctx.runtimeDb;
    let calls = 0;
    broken.transaction = ((...args: Parameters<typeof ctx.runtimeDb.transaction>) => {
      calls += 1;
      if (calls === 3) throw new Error("connection lost");
      return ctx.runtimeDb.transaction(...args);
    }) as typeof ctx.runtimeDb.transaction;
    await runOneStep({ db: broken, authDb: ctx.db, log }, runImport);
    await letTheRetryPass();
    await runAll();
    expect(await vehicles()).toHaveLength(12);
  });

  async function startKind(kind: string, name: string) {
    const { importId, response } = await start(name, undefined, director, workspaceId, kind);
    return { importId, response, body: response.json() };
  }
  async function opened(kind: string, name: string, given: Record<string, string> = {}) {
    const { importId, response } = await startKind(kind, name);
    expect(response.statusCode, response.body).toBe(200);
    await answerAll(importId, given);
    return importId;
  }

  describe("people, odometer readings and vehicle papers", () => {
    const seedVehicle = async (registrationNumber: string) => {
      const assetId = randomUUID();
      await ok(send("register-asset", { assetId, assetCode: registrationNumber, branchCode: "DLA", assetClassCode: "TRUCK", templateCode: "TRUCKING", registrationNumber }));
      return assetId;
    };

    it("saves the people in the branch each heading names, and finds them all when the list comes back", async () => {
      const given = { "branch.0.4": "DLA", "branch.0.13": "YDE", "branch.0.20": "BFS", "gone-rows": "LEAVE_OUT" };
      const importId = await opened("PEOPLE", "05-personnel.xlsx", given);
      expect((await read(importId)).counts).toMatchObject({ total: 18, ready: 15, toFix: 2, leftOut: 1 });
      await ok(confirm(importId));
      await runAll();
      expect(await read(importId)).toMatchObject({ result: { records: 15, agreedRecords: 15 }, left: 2 });
      const stored = await ctx.db.select().from(persons).where(eq(persons.workspaceId, workspaceId));
      expect(stored).toHaveLength(15);
      expect(new Set(stored.map((person) => person.branchId)).size).toBe(3);
      expect(JSON.stringify(stored)).not.toMatch(/FICTIF|95000/);

      const list = ["Nom;Agence;Téléphone", "Baobab Zéphyrin;Douala;600000200", "Nouvelle Mangue;Douala;600000299"].join("\n");
      const second = await start("copie.csv", Buffer.from(list), director, workspaceId, "PEOPLE");
      expect(second.response.statusCode, second.response.body).toBe(200);
      expect((await rows(second.importId)).map((row) => row.state)).toEqual(["EXISTING", "READY"]);
    });

    it("saves each reading on its own day, and none twice", async () => {
      const assetId = await seedVehicle("LT 318 EF");
      const file = Buffer.from("Immatriculation;Date du relevé;Kilométrage\nLT-318-EF;17/01/2026;122 560\nlt318ef;28/03/2026;130 360 km\n");
      const { importId, response } = await start("releves.csv", file, director, workspaceId, "READINGS");
      expect(response.statusCode, response.body).toBe(200);
      await ok(confirm(importId));
      await runAll();
      expect(await read(importId)).toMatchObject({ run: { state: "FINISHED", done: 2, refused: 0 }, result: { records: 2, agreedRecords: 2 } });
      const stored = await ctx.db.select().from(meterReadings).where(eq(meterReadings.assetId, assetId)).orderBy(meterReadings.value);
      expect(stored.map(({ value, observedAt }) => [Number(value), observedAt.toISOString()])).toEqual([
        [122560, "2026-01-16T23:00:00.000Z"],
        [130360, "2026-03-27T23:00:00.000Z"],
      ]);

      const again = await start("encore.csv", Buffer.concat([file, Buffer.from("LT 318 EF;04/04/2026;129 000\n")]), director, workspaceId, "READINGS");
      expect((await read(again.importId)).counts).toMatchObject({ ready: 1, existing: 2 });
      expect((await rows(again.importId)).find((row) => row.line === 4)?.notes).toEqual([{ code: "RECORD_SAYS", field: "value", value: 130360, day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }]);
    });

    it("saves each paper of a vehicle, replaces the older one, and counts the vehicles it was told", async () => {
      await ctx.db.insert(categories).values(
        [["INSURANCE", "Assurance", "Insurance"], ["VISITE_TECHNIQUE", "Visite technique", "Roadworthiness test"], ["CARTE_GRISE", "Carte grise", "Vehicle registration"], ["PERMIT", "Permis", "Permit"]].map(
          ([code = "", labelFr = "", labelEn = ""]) => ({ workspaceId, kind: "DOCUMENT_TYPE" as const, code, labelFr, labelEn }),
        ),
      ).onConflictDoNothing();
      const [assetId] = [await seedVehicle("LT 318 EF"), await seedVehicle("CE 204 AB"), await seedVehicle("LT 441 GH"), await seedVehicle("OU 117 BC")];
      const older = randomUUID();
      await ok(send("add-or-renew-document", { documentId: older, assetId, documentTypeCode: "INSURANCE", expiresAt: "2026-01-31" }));

      const importId = await opened("DOCUMENTS", "13-papiers-par-vehicule.csv");
      const before = await read(importId);
      expect(before.counts).toMatchObject({ total: 4, ready: 2, toFix: 2 });
      expect(before).toMatchObject({ differing: 1 });
      expect(before.groups.reduce((papers, { rows: ofType }) => papers + ofType, 0)).toBe(4 + 3);
      expect(before.fields.find((field) => field.code === "expiresAt.INSURANCE")?.label).toEqual({ labelFr: "Assurance (valable jusqu'au)", labelEn: "Insurance (valid until)" });
      await ok(confirm(importId));
      await runAll();
      expect(await read(importId)).toMatchObject({ run: { state: "FINISHED", done: 2, refused: 0 }, result: { records: 2, agreedRecords: 2 } });
      const stored = await ctx.db.select().from(documents).where(eq(documents.workspaceId, workspaceId));
      expect(stored).toHaveLength(1 + 4 + 3);
      expect(stored.find((paper) => paper.supersedesDocumentId === older)).toMatchObject({ assetId, documentNumber: "AS-2026-0118", expiresAt: "2027-01-31" });
    });
  });

  describe("suppliers and opening stock", () => {
    const SUPPLIERS = "04-fournisseurs-texte-unicode.csv";
    const STOCK = "03-stock-magasins.xlsx";
    const COUNTED = { "branch.0": "BFS", "branch.1": "YDE", "stock-date": "2026-11-30", "hidden-rows": "INCLUDE" };

    const items = () => ctx.db.select().from(inventoryItems).where(eq(inventoryItems.workspaceId, workspaceId));
    const movements = () => ctx.db.select().from(stockMovements).where(eq(stockMovements.workspaceId, workspaceId));

    it("saves the suppliers once, and finds them all when the same list comes back", async () => {
      const importId = await opened("SUPPLIERS", SUPPLIERS);
      const kinds: Record<number, string> = { 4: "PARTS_SELLER", 8: "OTHER", 11: "GARAGE", 13: "OTHER" };
      const changes = (await rows(importId)).flatMap((row) =>
        kinds[row.line] === undefined ? [] : [{ type: "CELL", rowId: row.id, field: "supplierKind", value: kinds[row.line] }],
      );
      await ok(change("correct-import-rows", importId, { changes }));
      expect((await read(importId)).counts).toMatchObject({ total: 15, ready: 12, toFix: 1, leftOut: 2 });
      await ok(confirm(importId));
      await runAll();
      expect(await read(importId)).toMatchObject({ result: { records: 12, agreedRecords: 12 }, counts: { saved: 12, toFix: 1 }, left: 1 });
      expect(await ctx.db.select().from(parties).where(eq(parties.workspaceId, workspaceId))).toHaveLength(12);

      const again = Buffer.concat([sample(SUPPLIERS), Buffer.from("\r\n", "utf16le")]);
      const second = await start(SUPPLIERS, again, director, workspaceId, "SUPPLIERS");
      expect(second.response.statusCode, second.response.body).toBe(200);
      await answerAll(second.importId);
      expect((await read(second.importId)).counts).toMatchObject({ ready: 0 });

      // What is left of an import is counted again as its rows are settled.
      const open = (await rows(importId)).find((row) => row.state === "TO_FIX");
      await ok(change("correct-import-rows", importId, { changes: [{ type: "DECISION", rowIds: [open?.id], decision: "SKIP" }] }));
      expect(await read(importId)).toMatchObject({ left: 0 });
    });

    it("takes the suppliers of a workbook that holds everything, and counts the rows of every sheet it leaves", async () => {
      const importId = await opened("SUPPLIERS", "08-tout-ensemble.xlsx");
      const { sheets, counts } = await read(importId);
      expect(sheets.filter((sheet) => sheet.included).map((sheet) => sheet.name)).toEqual(["Fournisseurs"]);
      expect(counts.total).toBe(8);
      expect(sheets.filter((sheet) => sheet.rows === 0)).toEqual([]);
    });

    it("puts each quantity in its store, equal to what was confirmed, and writes nothing in Money", async () => {
      await setModule(ctx.db, workspaceId, "INVENTORY", true);
      const importId = await opened("STOCK", STOCK, COUNTED);
      const before = await read(importId);
      expect(before.counts).toMatchObject({ total: 19, ready: 15, toFix: 4 });
      expect(before.behind).toMatchObject([{ why: "TO_FIX", rows: 4 }]);
      expect(new Set(before.compared.map((row) => row.sheet)).size).toBe(2);
      await ok(confirm(importId));
      await runAll();
      const { run, result } = await read(importId);
      expect(run).toEqual({ state: "FINISHED", total: 15, done: 15, refused: 0 });
      expect(result).toEqual({ records: 15, agreedRecords: 15, totals: { value: 4_872_900 }, agreedTotals: { value: 4_872_900 } });
      const stored = await movements();
      expect(stored).toHaveLength(15);
      expect(stored.reduce((sum, movement) => sum + Number(movement.quantity), 0)).toBe(164);
      expect(new Set((await items()).map((item) => item.nameKey)).size).toBe((await items()).length);
      expect(await ctx.db.select().from(financialEntries).where(eq(financialEntries.workspaceId, workspaceId))).toEqual([]);
    });

    it("does not add the same count up twice when it is sent again", async () => {
      await setModule(ctx.db, workspaceId, "INVENTORY", true);
      const importId = await opened("STOCK", STOCK, COUNTED);
      await ok(confirm(importId));
      await runAll();
      const before = await movements();
      // The same list, saved again in Excel: another file with the same lines.
      const { importId: again, response } = await start("copie.csv", await asCsv(importId), director, workspaceId, "STOCK");
      expect(response.statusCode, response.body).toBe(200);
      await answerAll(again, COUNTED);
      expect((await read(again)).counts).toMatchObject({ ready: 0, existing: 15 });
      expect(await movements()).toHaveLength(before.length);
    });

    it("does not add to a store that received the part after the confirmation", async () => {
      await setModule(ctx.db, workspaceId, "INVENTORY", true);
      const itemId = randomUUID();
      await ok(send("create-inventory-item", { id: itemId, name: "Filtre à huile", unit: "PIECE" }));
      const lines = ["Désignation;Agence;Quantité;Unité;Prix unitaire", "Filtre à huile;Bafoussam;10;pièce;5000", "Filtre à huile;Yaoundé;4;pièce;5000"];
      const { importId, response } = await start("stock.csv", Buffer.from(lines.join("\n")), director, workspaceId, "STOCK");
      expect(response.statusCode, response.body).toBe(200);
      await answerAll(importId, COUNTED);
      expect((await read(importId)).counts).toMatchObject({ ready: 2 });
      await ok(confirm(importId));
      const byHand = { movementId: randomUUID(), itemId, branchCode: "BFS", quantity: 10, unitPriceMinor: 5000, economicDate: "2026-11-30" };
      await ok(send("record-opening-stock", byHand));
      await runAll();
      expect((await movements()).map((movement) => movement.quantity).sort()).toEqual([10, 4]);
      expect((await read(importId)).run).toMatchObject({ state: "FINISHED", done: 1, refused: 1 });
      expect((await rows(importId)).find((row) => row.line === 2)).toMatchObject({ state: "EXISTING", failure: "STOCK_ALREADY_IN_STORE" });
    });

    it("says that Stock is off before it reads the file", async () => {
      const { response, body } = await startKind("STOCK", STOCK);
      expect([response.statusCode, body.error.code]).toEqual([403, "MODULE_DISABLED"]);
    });

    /** The rows that were saved, as one flat list with its store in a column. */
    async function asCsv(importId: string) {
      const saved = (await rows(importId)).filter((row) => row.state === "SAVED");
      const cells = ["name", "branch", "quantity", "unit", "unitPrice"];
      return Buffer.from(
        [
          "Désignation;Agence;Quantité;Unité;Prix unitaire",
          ...saved.map(({ values }) => cells.map((cell) => (cell === "branch" && values[cell] === "BFS" ? "Bafoussam" : cell === "branch" ? "Yaoundé" : values[cell])).join(";")),
        ].join("\n"),
      );
    }
  });

  describe("old expenses", () => {
    const HEADING = "Date;Montant;Immatriculation;Catégorie;Payé par;Réf;Agence";
    const MARCH = ["12/03/2026;45 000;;Carburant;Espèces;;Douala", "14/03/2026;2 500;;Péages;Espèces;;Douala", "14/03/2026;2 500;;Péages;Espèces;;Douala"];

    async function openedLines(lines: readonly string[], token = director) {
      const { importId, response } = await start("depenses.csv", Buffer.from([HEADING, ...lines].join("\n")), token, workspaceId, "EXPENSES");
      expect(response.statusCode, response.body).toBe(200);
      return importId;
    }
    const entries = () =>
      ctx.db
        .select({ id: financialEntries.id, day: financialEntries.economicDate, amount: financialEntries.amountMinor, status: financialEntries.status, month: postingPeriods.periodCode })
        .from(financialEntries)
        .leftJoin(postingPeriods, eq(postingPeriods.id, financialEntries.postingPeriodId))
        .where(eq(financialEntries.workspaceId, workspaceId))
        .orderBy(financialEntries.economicDate);
    const period = async (periodCode: string) =>
      (await ctx.db.select().from(postingPeriods).where(and(eq(postingPeriods.workspaceId, workspaceId), eq(postingPeriods.periodCode, periodCode))))[0];
    /** A month somebody already used has a version to name. */
    const close = async (periodCode: string) => send("lock-period", { periodCode }, { expectedVersion: (await period(periodCode))?.rowVersion });
    const byHand = (amountMinor: number, economicDate: string, assetId?: string) =>
      send("record-expense", { entryId: randomUUID(), branchCode: "DLA", categoryCode: "FUEL", economicDate, amountMinor, paymentMethod: "CASH", postings: [{ amountMinor, ...(assetId === undefined ? {} : { assetId }) }] });
    const truck = async () => {
      const assetId = randomUUID();
      await ok(send("register-asset", { assetId, assetCode: "LT 482 KM", branchCode: "DLA", assetClassCode: "TRUCK", templateCode: "TRUCKING", registrationNumber: "LT 482 KM" }));
      return assetId;
    };

    it("saves two equal expenses the person keeps, each in its own month, and asks nobody for the old receipts", async () => {
      const importId = await openedLines(MARCH);
      await answerAll(importId, { repeats: "INCLUDE" });
      expect((await read(importId)).counts).toMatchObject({ total: 3, ready: 3, waiting: 0 });
      await ok(confirm(importId));
      await runAll();
      expect(await read(importId)).toMatchObject({ result: { records: 3, agreedRecords: 3, totals: { amountMinor: 50_000 }, agreedTotals: { amountMinor: 50_000 } } });
      expect((await entries()).map(({ day, amount, status, month }) => [day, Number(amount), status, month])).toEqual([
        ["2026-03-12", 45_000, "POSTED", "2026-03"],
        ["2026-03-14", 2_500, "POSTED", "2026-03"],
        ["2026-03-14", 2_500, "POSTED", "2026-03"],
      ]);
      expect((await get("/v1/finance/entries?evidence=MISSING")).json().entries).toEqual([]);

      // The same expenses in another file are matched one to one, so none is added.
      // Leaving out what ROUTIQ has also settles the equal rows, which are asked about on the same screen.
      const again = await openedLines(["01/04/2026;9 000;;Péages;Espèces;;Douala", ...MARCH]);
      expect((await read(again)).questions.map((question) => question.code)).toEqual(["already-recorded", "repeats"]);
      await answerAll(again);
      expect((await read(again)).questions.map((question) => question.code)).toEqual(["already-recorded"]);
      expect((await read(again)).counts).toMatchObject({ total: 4, ready: 1 });
    });

    it("finds a vehicle registered while the file waits, so nobody starts the import again", async () => {
      const importId = await openedLines(["12/03/2026;45 000;LT 482 KM;Carburant;Espèces;;Douala"]);
      const unknown = (questions: readonly { code: string }[]) => questions.filter(({ code }) => code.startsWith("unknown-vehicles"));
      expect(unknown((await read(importId)).questions)).toHaveLength(1);
      await truck();
      expect(unknown((await read(importId)).questions)).toEqual([]);
      await answerAll(importId);
      expect((await read(importId)).counts).toMatchObject({ total: 1, ready: 1 });
    });

    it("does not save an expense somebody recorded after the confirmation", async () => {
      const importId = await openedLines(MARCH.slice(0, 2));
      await answerAll(importId);
      await ok(confirm(importId));
      await ok(byHand(45_000, "2026-03-12"));
      await runAll();
      expect((await read(importId)).run).toEqual({ state: "FINISHED", total: 2, done: 1, refused: 1 });
      expect((await rows(importId)).find((row) => row.line === 2)?.failure).toBe("ENTRY_RECORDED_SINCE");
      expect(await entries()).toHaveLength(2);
    });

    it("does not save it either when only the one typed in by hand names the vehicle", async () => {
      const assetId = await truck();
      const importId = await openedLines(MARCH.slice(0, 2));
      await answerAll(importId);
      await ok(confirm(importId));
      await ok(byHand(45_000, "2026-03-12", assetId));
      await runAll();
      expect((await rows(importId)).find((row) => row.line === 2)?.failure).toBe("ENTRY_RECORDED_SINCE");
      expect(await entries()).toHaveLength(2);
    });

    it("saves it when both carry a number and the numbers differ", async () => {
      const importId = await openedLines(["12/03/2026;45 000;;Carburant;Espèces;F-1;Douala"]);
      await answerAll(importId);
      await ok(confirm(importId));
      await ok(send("record-expense", { entryId: randomUUID(), branchCode: "DLA", categoryCode: "FUEL", economicDate: "2026-03-12", amountMinor: 45_000, paymentMethod: "CASH", sourceReference: "F-2", postings: [{ amountMinor: 45_000 }] }));
      await runAll();
      expect((await read(importId)).run).toEqual({ state: "FINISHED", total: 1, done: 1, refused: 0 });
      expect(await entries()).toHaveLength(2);
    });

    it("asks again when an expense recorded since joins rows the person chose to import", async () => {
      await ok(byHand(45_000, "2026-03-12"));
      const importId = await openedLines(MARCH.slice(0, 2));
      await answerAll(importId, { "already-recorded": "INCLUDE" });
      const known = async () => (await read(importId)).questions.find(({ code }) => code === "already-recorded");
      const shown = await known();
      expect(shown).toMatchObject({ rows: 1, answer: "INCLUDE" });

      await ok(byHand(2_500, "2026-03-14"));
      const asked = await known();
      expect(asked).toMatchObject({ rows: 2, changed: 1 });
      expect(asked?.answer).toBeUndefined();
      expect(asked?.about?.map(({ line }) => line)).toEqual([3, 2]);
      const refused = await confirm(importId);
      expect(refused.statusCode).toBe(422);
      expect(refused.json()).toMatchObject({ error: { code: "IMPORT_NOT_READY" } });

      const again = (seen?: string) => change("answer-import-questions", importId, { answers: [{ question: "already-recorded", answer: "INCLUDE", ...(seen === undefined ? {} : { seen }) }] });
      for (const seen of [shown?.seen, undefined]) expect((await again(seen)).json()).toMatchObject({ error: { code: "IMPORT_CHANGED" } });
      await ok(again(asked?.seen));
      await ok(confirm(importId));
      await runAll();
      expect(await entries()).toHaveLength(4);
    });

    it("asks before it saves a refused row again, though the person had chosen to import others like it", async () => {
      await ok(byHand(45_000, "2026-03-12"));
      const importId = await openedLines(MARCH.slice(0, 2));
      await answerAll(importId, { "already-recorded": "INCLUDE" });
      await ok(confirm(importId));
      await ok(byHand(2_500, "2026-03-14"));
      await runAll();
      expect((await rows(importId)).find((row) => row.line === 3)?.failure).toBe("ENTRY_RECORDED_SINCE");
      expect((await confirm(importId)).json()).toMatchObject({ error: { code: "IMPORT_NOT_READY" } });
      expect(await entries()).toHaveLength(3);
    });

    const stateOf = async (importId: string, line: number) => (await rows(importId)).find((row) => row.line === line)?.state;
    const shownAt = async (importId: string, line: number) => {
      const row = (await rows(importId)).find((one) => one.line === line);
      return { type: "BRING_BACK", rowId: row?.id, seen: row?.seen };
    };
    const bringBack = async (importId: string, line: number) => ok(change("correct-import-rows", importId, { changes: [await shownAt(importId, line)] }));

    it("asks again when one more expense like a row is recorded, before the confirmation or after it", async () => {
      await ok(byHand(45_000, "2026-03-14"));
      const importId = await openedLines(["14/03/2026;45 000;;Carburant;Espèces;;Douala"]);
      await answerAll(importId, { "already-recorded": "INCLUDE" });
      await ok(byHand(45_000, "2026-03-14"));
      expect((await read(importId)).questions).toMatchObject([{ code: "already-recorded", rows: 1, changed: 1 }]);
      expect((await confirm(importId)).json()).toMatchObject({ error: { code: "IMPORT_NOT_READY" } });

      await answerAll(importId, { "already-recorded": "INCLUDE" });
      await ok(confirm(importId));
      await ok(byHand(45_000, "2026-03-14"));
      await runAll();
      expect((await rows(importId))[0]?.failure).toBe("ENTRY_RECORDED_SINCE");
      expect((await confirm(importId)).json()).toMatchObject({ error: { code: "IMPORT_NOT_READY" } });
      expect(await entries()).toHaveLength(3);
    });

    it("asks again when a corrected amount makes a row equal to another expense", async () => {
      await ok(byHand(45_000, "2026-03-14"));
      await ok(byHand(54_000, "2026-03-14"));
      const importId = await openedLines(["14/03/2026;45 000;;Carburant;Espèces;;Douala"]);
      await answerAll(importId, { "already-recorded": "INCLUDE" });
      await ok(change("correct-import-rows", importId, { changes: [{ type: "CELL", rowId: (await rows(importId))[0]?.id, field: "amountMinor", value: "54 000" }] }));
      expect((await read(importId)).questions).toMatchObject([{ code: "already-recorded", rows: 1, changed: 1 }]);
    });

    it("brings one row back by itself, until one more expense like it is recorded", async () => {
      await ok(byHand(2_500, "2026-03-14"));
      await ok(byHand(2_500, "2026-03-14"));
      const importId = await openedLines(MARCH);
      await answerAll(importId, { "already-recorded": "LEAVE_OUT" });
      expect((await rows(importId)).filter((row) => row.seen !== undefined).map(({ line, state }) => [line, state])).toEqual([[3, "EXISTING"], [4, "EXISTING"]]);
      await bringBack(importId, 4);
      expect([await stateOf(importId, 3), await stateOf(importId, 4)]).toEqual(["EXISTING", "READY"]);

      await ok(byHand(2_500, "2026-03-14"));
      expect(await stateOf(importId, 4)).toBe("EXISTING");
      await bringBack(importId, 4);
      await ok(confirm(importId));
      await runAll();
      expect(await entries()).toHaveLength(5);
    });

    it("does not bring a row back against an expense the person was not shown", async () => {
      await ok(byHand(45_000, "2026-03-14"));
      const importId = await openedLines(["14/03/2026;45 000;;Carburant;Espèces;;Douala"]);
      await answerAll(importId, { "already-recorded": "LEAVE_OUT" });
      const shown = await shownAt(importId, 2);
      await ok(byHand(45_000, "2026-03-14"));
      const response = await change("correct-import-rows", importId, { changes: [shown] });
      expect([response.statusCode, response.json()]).toMatchObject([409, { error: { code: "IMPORT_CHANGED" } }]);
      // Without saying what was shown, the row stays out.
      await ok(change("correct-import-rows", importId, { changes: [{ type: "DECISION", rowIds: [shown.rowId], decision: "IMPORT" }] }));
      expect(await stateOf(importId, 2)).toBe("EXISTING");
    });

    it("leaves out every row when the answer changes from importing them", async () => {
      await ok(byHand(45_000, "2026-03-14"));
      const importId = await openedLines(["14/03/2026;45 000;;Carburant;Espèces;;Douala"]);
      const rowIds = [(await rows(importId))[0]?.id];
      for (const decision of ["SKIP", "IMPORT"]) await ok(change("correct-import-rows", importId, { changes: [{ type: "DECISION", rowIds, decision }] }));
      await answerAll(importId, { "already-recorded": "INCLUDE" });
      expect(await stateOf(importId, 2)).toBe("READY");
      await ok(change("answer-import-questions", importId, { answers: [{ question: "already-recorded", answer: "LEAVE_OUT" }] }));
      expect(await stateOf(importId, 2)).toBe("EXISTING");
    });

    it("leaves a repeat out after the row it repeats is saved", async () => {
      const importId = await openedLines(MARCH);
      await answerAll(importId, { repeats: "LEAVE_OUT" });
      await ok(confirm(importId));
      await runAll();
      expect((await read(importId)).counts).toMatchObject({ saved: 2, ready: 0, leftOut: 1 });
    });

    it("leaves the monthly fuel lines out after the fills they add up are saved", async () => {
      const importId = await openedLines(["14/03/2026;45 000;LT 482 KM;Carburant;Espèces;;Douala", "31/03/2026;45 000;;Carburant;Espèces;;Douala"]);
      await truck();
      await answerAll(importId, { "fuel-twice": "LEAVE_OUT" });
      await ok(confirm(importId));
      await runAll();
      expect((await read(importId)).counts).toMatchObject({ saved: 1, ready: 0, leftOut: 1 });
    });

    it("asks about a row still waiting when an equal one is saved and another was typed in", async () => {
      const importId = await openedLines(MARCH.slice(1));
      await answerAll(importId, { repeats: "INCLUDE" });
      await ok(confirm(importId));
      while ((await entries()).length === 0) await step();
      await ok(byHand(2_500, "2026-03-14"));
      await runAll();
      expect((await read(importId)).run).toMatchObject({ done: 1, refused: 1 });
      expect((await read(importId)).questions.find(({ code }) => code === "already-recorded")).toMatchObject({ rows: 1 });
      expect((await confirm(importId)).json()).toMatchObject({ error: { code: "IMPORT_NOT_READY" } });
    });

    it("lets an Administrateur prepare the file, and only Direction confirm it", async () => {
      const { token } = await member("ADMIN", { allBranches: true });
      const importId = await openedLines(MARCH.slice(0, 2), token);
      await answerAll(importId, {}, token);
      expect((await read(importId, token)).mayConfirm).toBe(false);
      const refused = await confirm(importId, token);
      expect([refused.statusCode, refused.json().error.code]).toEqual([403, "ROLE_FORBIDDEN"]);
      expect((await read(importId)).mayConfirm).toBe(true);
      await ok(confirm(importId));
      await runAll();
      expect(await entries()).toHaveLength(2);
    });

    it("never moves an expense of a closed month into this one, also when the month closes during the import", async () => {
      await ok(close("2026-02"));
      const importId = await openedLines(["10/02/2026;8 000;;Péages;Espèces;;Douala", ...MARCH.slice(0, 2)]);
      await answerAll(importId);
      expect((await rows(importId)).filter((row) => row.state === "TO_FIX").map((row) => [row.line, row.issues])).toEqual([[2, [{ code: "MONTH_CLOSED" }]]]);
      await ok(confirm(importId));
      await step();
      await ok(close("2026-03"));
      await runAll();
      expect((await read(importId)).run).toEqual({ state: "FINISHED", total: 2, done: 1, refused: 1 });
      expect((await rows(importId)).find((row) => row.line === 4)?.failure).toBe("PERIOD_LOCKED");
      expect((await entries()).map(({ amount, month }) => [Number(amount), month])).toEqual([[45_000, "2026-03"]]);
    });

    it("keeps an expense waiting when its month closes before the approval, where one typed in by hand moves on", async () => {
      await ctx.db.delete(approvalRules).where(and(eq(approvalRules.workspaceId, workspaceId), eq(approvalRules.commandType, "record-expense")));
      await ctx.db.insert(approvalRules).values({ workspaceId, commandType: "record-expense", requiredRole: "ADMIN" });
      const importId = await openedLines(MARCH.slice(0, 1));
      await answerAll(importId);
      expect((await read(importId)).counts).toMatchObject({ ready: 1, waiting: 1 });
      await ok(confirm(importId));
      await runAll();
      await ok(byHand(7_000, "2026-03-20"));
      const [imported, typed] = await entries();
      expect([imported?.status, typed?.status]).toEqual(["SUBMITTED", "SUBMITTED"]);
      await ok(close("2026-03"));

      const { token } = await member("DIRECTOR", { allBranches: true });
      const refused = await send("approve-entry", { entryId: imported?.id }, { expectedVersion: 1 }, token);
      expect([refused.statusCode, refused.json().error.code]).toEqual([409, "PERIOD_LOCKED"]);
      await ok(send("approve-entry", { entryId: typed?.id }, { expectedVersion: 1 }, token));
      const [stillWaiting, moved] = await entries();
      expect(stillWaiting).toMatchObject({ status: "SUBMITTED", month: null });
      expect(moved?.status).toBe("POSTED");
      expect(moved?.month).not.toBe("2026-03");
    });

    it("still matches what was confirmed after a waiting expense is corrected", async () => {
      await ctx.db.delete(approvalRules).where(and(eq(approvalRules.workspaceId, workspaceId), eq(approvalRules.commandType, "record-expense")));
      await ctx.db.insert(approvalRules).values({ workspaceId, commandType: "record-expense", requiredRole: "ADMIN" });
      const importId = await openedLines(MARCH.slice(0, 1));
      await answerAll(importId);
      await ok(confirm(importId));
      await runAll();
      const [entry] = await entries();
      const corrected = { entryId: entry?.id, categoryCode: "FUEL", economicDate: "2026-03-12", amountMinor: 1, paymentMethod: "CASH", postings: [{ amountMinor: 1 }] };
      await ok(send("update-pending-entry", corrected, { expectedVersion: 1 }));
      expect((await entries()).map(({ amount }) => Number(amount))).toEqual([1]);
      expect((await read(importId)).result).toMatchObject({ totals: { amountMinor: 45_000 }, agreedTotals: { amountMinor: 45_000 } });
    });

    it("cancels an imported expense in its own month only", async () => {
      const importId = await openedLines(MARCH.slice(0, 1));
      await answerAll(importId);
      await ok(confirm(importId));
      await runAll();
      const [entry] = await entries();
      await ok(close("2026-03"));
      const reverse = () => send("reverse-entry", { reversalEntryId: randomUUID(), originalEntryId: entry?.id, reason: "Doublon" }, { expectedVersion: 1 });
      expect((await reverse()).json().error).toMatchObject({ code: "PERIOD_LOCKED" });
      await ok(send("reopen-period", { periodCode: "2026-03", reason: "Correction" }, { expectedVersion: (await period("2026-03"))?.rowVersion }));
      await ok(reverse());
      expect((await entries()).map(({ month }) => month)).toEqual(["2026-03", "2026-03"]);
    });
  });

  describe("fuel with its litres", () => {
    const HEADING = "Date;Immatriculation;Litres;Montant;Km;Station;Moyen de paiement;Agence";
    const FILLS = ["12/03/2026;LT 482 KM;150;127 500;84 210;Station Comète;Espèces;Douala", "19/03/2026;LT 482 KM;45,5;38 675;84 960;Station Comète;Espèces;Douala"];
    async function opened(lines: readonly string[]) {
      const { importId, response } = await start("carburant.csv", Buffer.from([HEADING, ...lines].join("\n")), director, workspaceId, "FUEL");
      expect(response.statusCode, response.body).toBe(200);
      return importId;
    }
    /** A vehicle and its tank, from the company's own list. */
    async function truckWithTank(tank: string) {
      const file = ["Immatriculation;Type;Agence;Carburant;Réservoir (L)", `LT 482 KM;Camion;Douala;Gasoil;${tank}`];
      const { importId, response } = await start("parc.csv", Buffer.from(file.join("\n")));
      expect(response.statusCode, response.body).toBe(200);
      await answerAll(importId, { "in-service": "NOT_YET" });
      await ok(confirm(importId));
      await runAll();
      expect((await read(importId)).run).toMatchObject({ done: 1, refused: 0 });
    }

    it("saves the vehicle's tank and fuel type, then each fill with its litres and its odometer", async () => {
      await truckWithTank("300 L");
      expect(await vehicles()).toMatchObject([{ fuelTypeCode: "DIESEL", tankLitres: 300 }]);

      const importId = await opened(FILLS);
      await answerAll(importId);
      expect((await read(importId)).counts).toMatchObject({ total: 2, ready: 2, waiting: 0 });
      await ok(confirm(importId));
      await runAll();
      const totals = { amountMinor: 166_175, litres: 195.5 };
      expect((await read(importId)).result).toEqual({ records: 2, agreedRecords: 2, waiting: 0, totals, agreedTotals: totals });
      const saved = await ctx.db.select().from(financialEntries).where(eq(financialEntries.workspaceId, workspaceId)).orderBy(financialEntries.economicDate);
      expect(saved.map(({ litres, status }) => [Number(litres), status])).toEqual([[150, "POSTED"], [45.5, "POSTED"]]);
      const readings = await ctx.db.select().from(meterReadings).where(eq(meterReadings.workspaceId, workspaceId)).orderBy(meterReadings.value);
      expect(readings.map(({ value }) => Number(value))).toEqual([84_210, 84_960]);

      // The same fills in another file add nothing.
      const again = await opened([...FILLS, "26/03/2026;LT 482 KM;60;51 000;85 700;Station Comète;Espèces;Douala"]);
      await answerAll(again);
      expect((await read(again)).counts).toMatchObject({ total: 3, ready: 1 });
    });

    it("saves one reading for two fills of one day at the same kilometres", async () => {
      await truckWithTank("300");
      const importId = await opened([...FILLS, "12/03/2026;LT 482 KM;20;17 000;84 210;Station Comète;Espèces;Douala"]);
      await answerAll(importId);
      await ok(confirm(importId));
      await runAll();
      const totals = { amountMinor: 183_175, litres: 215.5 };
      expect(await read(importId)).toMatchObject({ run: { done: 3, refused: 0 }, result: { records: 3, totals, agreedTotals: totals } });
      const readings = await ctx.db.select().from(meterReadings).where(eq(meterReadings.workspaceId, workspaceId)).orderBy(meterReadings.value);
      expect(readings.map(({ value }) => Number(value))).toEqual([84_210, 84_960]);
    });

    it("counts a fill larger than the tank as waiting before the person confirms, and saves it that way", async () => {
      await truckWithTank("100");
      const importId = await opened(FILLS);
      await answerAll(importId);
      expect((await read(importId)).counts).toMatchObject({ total: 2, ready: 2, waiting: 1, toFix: 0 });
      expect((await rows(importId)).filter((row) => row.waits === true)).toMatchObject([{ notes: [{ code: "ABOVE_TANK", value: 100 }] }]);
      await ok(confirm(importId));
      await runAll();
      expect(await read(importId)).toMatchObject({ run: { state: "FINISHED", done: 2, refused: 0 }, result: { records: 2, waiting: 1 } });
      const saved = await ctx.db.select().from(financialEntries).where(eq(financialEntries.workspaceId, workspaceId)).orderBy(financialEntries.economicDate);
      expect(saved.map(({ litres, status }) => [Number(litres), status])).toEqual([[150, "SUBMITTED"], [45.5, "POSTED"]]);

      // Once corrected it fits the tank and no longer waits; what the import saved stays the same.
      const before = (await read(importId)).result;
      const corrected = { entryId: saved[0]?.id, categoryCode: "FUEL", economicDate: saved[0]?.economicDate, amountMinor: 1, litres: 1, paymentMethod: "CASH", postings: [{ amountMinor: 1 }] };
      await ok(
        ctx.app.inject({
          method: "POST",
          url: "/v1/commands/update-pending-entry",
          headers: { authorization: `Bearer ${director}` },
          payload: { version: 2, envelope: { commandId: randomUUID(), idempotencyKey: `idem-${randomUUID()}`, origin: "HUMAN_UI", expectedVersion: 1 }, payload: corrected },
        }),
      );
      const [now] = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, saved[0]!.id));
      expect([Number(now?.litres), Number(now?.amountMinor)]).toEqual([1, 1]);
      expect((await read(importId)).result).toEqual({ ...before, waiting: 0 });
    });
  });
});
