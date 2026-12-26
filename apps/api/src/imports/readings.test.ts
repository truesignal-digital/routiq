import { recordMeterReadingCommand } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import { plateIdentity } from "./company.js";
import { readingKind, type ReadingRefs } from "./readings.js";
import { runSample, type SampleSetup } from "./samples/run.js";

const WORKBOOK = "08-tout-ensemble.xlsx";
const FUEL = 6;
const vehicle = (plate: string, gone = false) => ({ id: `id-${plateIdentity(plate)}`, assetCode: `V-${plateIdentity(plate)}`, plate, gone });
const FLEET = ["LT 123 AB", "LT 204 CD", "LT 318 EF", "CE 411 GH", "CE 507 JK", "OU 612 LM", "LT 733 NP", "LT 845 QR", "CE 919 ST", "NW 128 UV"].map((plate) => vehicle(plate));

function run(name: string, { fleet = FLEET, known = [], ...setup }: SampleSetup & { fleet?: ReadingRefs["fleet"]; known?: { id: string; day: string; value: number }[] } = {}) {
  return runSample(readingKind, { fleet, readings: new Map([[vehicle("LT 318 EF").id, known]]) }, name, setup);
}

describe("odometer readings", () => {
  it("takes the 40 readings of a fuel log, whichever way a plate is written", () => {
    const { counts, line, questions } = run(WORKBOOK);
    expect(counts).toMatchObject({ total: 40, ready: 40 });
    expect(questions).toEqual([]);
    expect(line(5, FUEL)?.values).toEqual({ vehicle: "CE 411 GH", readingDate: "2026-01-24", value: 123340 });
  });

  it("does not take the day a vehicle was bought for the day it was read", () => {
    const { sheets, question, line } = run("01-vehicules-flotte.xlsx", { answers: { readingDate: "2026-11-30" } });
    expect(sheets[0]?.columns.find((column) => column.heading === "Date d'achat")?.field).toBeNull();
    expect(question("readingDate")).toMatchObject({ suggestion: "2026-11-30", answer: "2026-11-30" });
    expect(line(8)).toMatchObject({ state: "READY", values: { vehicle: "LT 318 EF", readingDate: "2026-11-30", value: 132700 } });
  });

  it("stops at a vehicle ROUTIQ does not have, and at one that was sold", () => {
    const { line } = run(WORKBOOK, { fleet: [vehicle("LT 318 EF", true)] });
    expect(line(2, FUEL)?.issues).toEqual([{ field: "vehicle", code: "UNKNOWN_VEHICLE" }]);
    expect(line(4, FUEL)?.issues).toEqual([{ field: "vehicle", code: "VEHICLE_GONE" }]);
  });

  it("knows a reading it already has", () => {
    const { line } = run(WORKBOOK, { known: [{ id: "a", day: "2026-01-17", value: 122560 }] });
    expect(line(4, FUEL)).toMatchObject({ state: "EXISTING", existingId: "a" });
  });

  it.each([
    ["higher before", { id: "a", day: "2026-01-10", value: 125000 }, [{ code: "RECORD_SAYS", field: "value", value: 125000 }]],
    ["lower after", { id: "a", day: "2026-01-20", value: 90000 }, [{ code: "RECORD_SAYS", field: "value", value: 90000 }]],
    ["another one of the same day", { id: "a", day: "2026-01-17", value: 122000 }, [{ code: "RECORD_SAYS", field: "value", value: 122000 }]],
    ["lower before", { id: "a", day: "2026-01-10", value: 90000 }, []],
  ])("warns about a reading that is %s, and still takes the row", (_what, known, notes) => {
    expect(run(WORKBOOK, { known: [known] }).line(4, FUEL)).toMatchObject({ state: "READY", notes });
  });

  it("plans what record-meter-reading takes, on the company's own day", () => {
    const { line, context } = run(WORKBOOK, { fleet: [{ ...vehicle("LT 318 EF"), id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301" }] });
    const [command] = readingKind.plan(line(4, FUEL)?.values ?? {}, "f47ac10b-58cc-4372-a567-0e02b2c3d479", context);
    expect(command?.payload).toMatchObject({ observedAt: "2026-01-16T23:00:00.000Z", value: 122560 });
    expect(recordMeterReadingCommand.shape.payload.safeParse(command?.payload).success).toBe(true);
  });
});
