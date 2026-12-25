// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { closeActivityPayload, recordMeterReadingPayload, type ActivityDetail, type Role } from "@routiq/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FormDialog } from "@/components/command-form.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { commandClient } from "../commands/instance.js";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { committed } from "../test/form-harness.js";
import { ArriveForm } from "./ArriveForm.js";

const mocks = vi.hoisted(() => ({
  useActivities: vi.fn(),
  useActivity: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("./useActivities.js", () => ({ useActivities: mocks.useActivities, useActivity: mocks.useActivity }));
vi.mock("../assets/useAssets.js", () => ({ useAssets: () => ({ data: undefined }) }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  useNavigate: () => mocks.navigate,
  Link: ({ to, onClick, children }: { to: string; onClick?: () => void; children: ReactElement }) => (
    <a href={to} onClick={onClick}>
      {children}
    </a>
  ),
}));

const MOUSSA = "22222222-2222-4222-8222-222222222222";
const OFFICE = "22222222-2222-4222-8222-222222222223";
const TRUCK = "00000000-0000-4000-8000-000000000004";
const TRIP = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const uuid = expect.any(String) as string;
const offsetTime = expect.stringMatching(/T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/) as string;

const trip = (over: Partial<ActivityDetail> = {}) =>
  ({
    id: TRIP,
    activityNumber: "ACT-2026-0007",
    activityType: { code: "HAULAGE_JOB", labelFr: "Transport", labelEn: "Haulage" },
    status: "OPEN",
    startedAt: "2026-07-20T06:00:00.000Z",
    endedAt: null,
    originName: "Douala",
    destinationName: "Garoua",
    primaryAssetCode: "DLA-T-001",
    driverName: "Moussa Bello",
    recordedByPrincipalId: MOUSSA,
    rowVersion: 7,
    segments: [{ id: "s1", assetId: TRUCK, assetCode: "DLA-T-001", role: "PRIMARY", endedAt: null }],
    readings: [],
    ...over,
  }) as unknown as ActivityDetail;

const me = (role: Role) =>
  ({
    principalId: MOUSSA,
    role,
    enabledModules: ["CORE", "ASSETS", "ACTIVITIES"],
    enabledPresets: ["TRUCKING"],
  }) as unknown as MeContext;

type Seen = { name: string; payload: Record<string, unknown>; envelope: { expectedVersion?: number } };

/** Answers each command from its own queue, in the order the form sends them. */
function scriptedClient(script: Record<string, SubmitResult[]>): CommandClient & { seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    submit: async (submission) => {
      seen.push(submission as unknown as Seen);
      const next = script[submission.name]?.shift();
      if (next === undefined) throw new Error(`unscripted ${submission.name}`);
      return next;
    },
  };
}

const wrapped = (role: Role, form: ReactElement) => (
  <QueryClientProvider client={new QueryClient()}>
    <MeCtx.Provider value={me(role)}>{form}</MeCtx.Provider>
  </QueryClientProvider>
);

function openArrivals(role: Role, trips: ActivityDetail[]) {
  mocks.useActivities.mockReturnValue({
    data: { pages: [{ items: trips, nextCursor: null }] },
    isPending: false,
    isError: false,
    hasNextPage: false,
  });
  mocks.useActivity.mockImplementation((id: string) => ({ data: trips.find((entry) => entry.id === id), isError: false }));
  const onDismiss = vi.fn();
  render(
    wrapped(
      role,
      <FormDialog open onClose={onDismiss}>
        <ArriveForm surface="panel" onDone={vi.fn()} onDismiss={onDismiss} />
      </FormDialog>,
    ),
  );
  return { user: userEvent.setup(), onDismiss };
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});
beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("arriving", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens the only trip on the road straight away, says which it is, and sends the km before closing", async () => {
    const client = scriptedClient({ "record-meter-reading": [committed()], "close-activity": [committed()] });
    vi.spyOn(commandClient, "submit").mockImplementation(client.submit);
    const { user, onDismiss } = openArrivals("DRIVER", [trip()]);
    expect(screen.getByText(/DLA-T-001 · Douala → Garoua/)).toBeTruthy();
    expect((screen.getByLabelText(/^Arrival date and time/) as HTMLInputElement).value).not.toBe("");

    await user.type(screen.getByLabelText("Km on the dashboard"), "413400");
    await user.click(screen.getByRole("button", { name: "Save the arrival" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));

    const [reading, close] = client.seen;
    expect(client.seen.map(({ name }) => name)).toEqual(["record-meter-reading", "close-activity"]);
    expect(recordMeterReadingPayload.parse(reading?.payload)).toEqual({
      readingId: uuid,
      assetId: TRUCK,
      readingType: "ODOMETER",
      value: 413_400,
      observedAt: close?.payload.endedAt,
      source: "ACTIVITY_END",
      activityId: TRIP,
    });
    expect(closeActivityPayload.parse(close?.payload)).toEqual({ activityId: TRIP, endedAt: offsetTime });
    expect(close?.envelope.expectedVersion).toBe(7);
  });

  it("keeps saved km when the arrival is refused, and sends only the arrival again", async () => {
    const client = scriptedClient({
      "record-meter-reading": [committed()],
      "close-activity": [{ ok: false, code: "NETWORK_ERROR" }, committed()],
    });
    vi.spyOn(commandClient, "submit").mockImplementation(client.submit);
    const { user, onDismiss } = openArrivals("DRIVER", [trip()]);
    await user.type(screen.getByLabelText("Km on the dashboard"), "413400");
    await user.click(screen.getByRole("button", { name: "Save the arrival" }));
    await waitFor(() => expect(client.seen).toHaveLength(2));
    await waitFor(() => expect((screen.getByLabelText("Km on the dashboard") as HTMLInputElement).disabled).toBe(true));

    await user.click(screen.getByRole("button", { name: "Save the arrival" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
    expect(client.seen.map(({ name }) => name)).toEqual(["record-meter-reading", "close-activity", "close-activity"]);
  });

  it.each([
    ["before the departure", "2026-07-19T18:30"],
    ["in the minute it left", "2026-07-20T07:00"],
  ])("refuses an arrival %s", async (_, arrival) => {
    const client = scriptedClient({});
    vi.spyOn(commandClient, "submit").mockImplementation(client.submit);
    const { user } = openArrivals("DRIVER", [trip({ startedAt: new Date("2026-07-20T07:00").toISOString() })]);
    fireEvent.change(screen.getByLabelText(/^Arrival date and time/), { target: { value: arrival } });
    await user.click(screen.getByRole("button", { name: "Save the arrival" }));
    expect((await screen.findAllByText("Arrival must come after departure.")).length).toBeGreaterThan(0);
    expect(client.seen).toEqual([]);
  });

  it("asks which trip when several are on the road, and leads back to the list", async () => {
    const { user } = openArrivals("ADMIN", [
      trip(),
      trip({ id: OTHER, primaryAssetCode: "DLA-T-002", destinationName: "Bertoua", driverName: "Sali Oumarou" }),
    ]);
    const list = screen.getByRole("dialog", { name: "Which vehicle arrived?" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    await user.click(within(list).getByRole("button", { name: /DLA-T-002 · Douala → Bertoua.*Sali Oumarou/ }));
    expect(await screen.findByText(/DLA-T-002 · Douala → Bertoua/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back to Arrivals" }));
    expect(await screen.findByRole("dialog", { name: "Which vehicle arrived?" })).toBeTruthy();
  });

  it("offers the page for a whole trip when nothing is on the road", async () => {
    const { user, onDismiss } = openArrivals("DRIVER", []);
    await user.click(screen.getByRole("button", { name: "Record it from start to end" }));
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/activities/record" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("tells a driver the office closes the trip the office recorded", () => {
    openArrivals("DRIVER", [trip({ recordedByPrincipalId: OFFICE })]);
    expect(screen.getByText(/^The office recorded this departure/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save the arrival" })).toBeNull();
  });
});
