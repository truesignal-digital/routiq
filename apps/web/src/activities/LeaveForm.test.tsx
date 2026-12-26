// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createActivityPayload, recordMovementLegPayload, type Role } from "@routiq/contracts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assetDetailQueryKey } from "../assets/useAssetDetail.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm } from "../test/form-harness.js";
import { LeaveForm } from "./LeaveForm.js";

const mocks = vi.hoisted(() => ({ toastAdd: vi.fn(), useAssets: vi.fn(), useCategories: vi.fn(), usePersons: vi.fn() }));
vi.mock("@/components/ui/toast.js", () => ({ toast: { add: mocks.toastAdd } }));
vi.mock("../assets/useAssets.js", () => ({ useAssets: mocks.useAssets }));
vi.mock("../categories/useCategories.js", () => ({ useCategories: mocks.useCategories }));
vi.mock("./usePersons.js", async (original) => ({ ...(await original<object>()), usePersons: mocks.usePersons }));
vi.mock("./usePlaces.js", () => ({ usePlaces: () => ({ data: { items: [] } }) }));

const MOUSSA = "22222222-2222-4222-8222-222222222222";
const MOUSSA_PERSON = "00000000-0000-4000-8000-0000000000e1";
const TRUCK = "00000000-0000-4000-8000-000000000004";
const STOPPED = "00000000-0000-4000-8000-000000000005";
const uuid = expect.any(String) as string;
const offsetTime = expect.stringMatching(/T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/) as string;

const listed = (id: string, assetCode: string, grounded = false) => ({
  id,
  assetCode,
  registrationNumber: null,
  manufacturer: "Mercedes",
  model: "Actros",
  branch: { code: "DLA", name: "Douala" },
  grounded,
});

const me = (role: Role): MeContext => ({
  workspaceId: "11111111-1111-4111-8111-111111111111",
  principalId: MOUSSA,
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  role,
  branchScope: "ALL",
  enabledModules: ["CORE", "ASSETS", "ACTIVITIES"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Moussa Bello",
  workspaceName: "Sotrafret",
});

type Seen = { name: string; payload: Record<string, unknown> };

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

function form(client: CommandClient, role: Role, handlers: { onDone?: () => void; onDismiss: () => void }): ReactElement {
  return (
    <MeCtx.Provider value={me(role)}>
      <LeaveForm surface="dialog" client={client} {...handlers} />
    </MeCtx.Provider>
  );
}

function open(client: CommandClient, role: Role = "ADMIN") {
  const handlers = { onDone: vi.fn(), onDismiss: vi.fn() };
  render(<QueryClientProvider client={new QueryClient()}>{form(client, role, handlers)}</QueryClientProvider>);
  return { user: userEvent.setup(), ...handlers };
}

async function pickTruck(user: UserEvent, name: RegExp) {
  await user.click(screen.getByRole("combobox", { name: "Vehicle" }));
  await user.click(await screen.findByRole("option", { name }));
}

const save = () => screen.getByRole("button", { name: "Save the departure" });

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});
beforeEach(() => {
  mocks.useAssets.mockReturnValue({
    data: { pages: [{ items: [listed(TRUCK, "DLA-T-001"), listed(STOPPED, "DLA-T-002", true)], nextCursor: null }] },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  });
  mocks.useCategories.mockReturnValue({ data: [{ code: "HAULAGE_JOB", labelFr: "Transport", labelEn: "Haulage" }] });
  mocks.usePersons.mockReturnValue({
    data: { items: [{ id: MOUSSA_PERSON, displayName: "Moussa Bello", loginPrincipalId: MOUSSA }], nextCursor: null },
  });
});
afterEach(cleanup);

describeCommandForm("LeaveForm", {
  command: "create-activity",
  render: ({ client, onDismiss }) => form(client, "DRIVER", { onDismiss }),
  opened: () => {
    expect(screen.queryByText("Driver")).toBeNull();
    expect(screen.getByLabelText(/^Departure/)).toBeTruthy();
  },
  fill: (user) => pickTruck(user, /DLA-T-001/),
  payload: {
    activityId: uuid,
    branchCode: "DLA",
    activityTypeCode: "HAULAGE_JOB",
    templateCode: "TRUCKING",
    primarySegmentId: uuid,
    primaryAssetId: TRUCK,
    startedAt: offsetTime,
    // The driver leaves at the wheel, so nobody asks them who drives.
    crew: [{ activityPersonId: uuid, personId: MOUSSA_PERSON, role: "DRIVER" }],
  },
});

describe("leaving", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  it("sends the trip with the km, then its route, in the shapes the server takes", async () => {
    const client = scriptedClient({ "create-activity": [committed()], "record-movement-leg": [committed()] });
    const { user, onDone, onDismiss } = open(client);
    await pickTruck(user, /DLA-T-001/);
    await user.type(screen.getByRole("textbox", { name: "From" }), "Douala");
    await user.type(screen.getByRole("textbox", { name: "To" }), "Garoua");
    await user.type(screen.getByLabelText("Km on the dashboard"), "412500");
    await user.click(save());

    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
    expect(onDone).toHaveBeenCalledTimes(1);
    const [trip, leg] = client.seen;
    expect(client.seen.map(({ name }) => name)).toEqual(["create-activity", "record-movement-leg"]);
    expect(createActivityPayload.parse(trip?.payload)).toMatchObject({
      startReading: { readingType: "ODOMETER", value: 412_500, observedAt: trip?.payload.startedAt },
    });
    expect(trip?.payload).not.toHaveProperty("crew");
    expect(recordMovementLegPayload.parse(leg?.payload)).toMatchObject({
      activityId: trip?.payload.activityId,
      segmentId: trip?.payload.primarySegmentId,
      origin: { kind: "place", name: "Douala" },
      destination: { kind: "place", name: "Garoua" },
      departedAt: trip?.payload.startedAt,
    });
  });

  it("asks for the other place when only one is written, and sends nothing", async () => {
    const client = scriptedClient({});
    const { user } = open(client);
    await pickTruck(user, /DLA-T-001/);
    await user.type(screen.getByRole("textbox", { name: "From" }), "Douala");
    await user.click(save());
    expect((await screen.findAllByText("Write the other place too, or leave both empty.")).length).toBeGreaterThan(0);
    expect(client.seen).toEqual([]);
  });

  it("keeps the departure when the route is refused, and sends only the route again", async () => {
    const client = scriptedClient({
      "create-activity": [committed()],
      "record-movement-leg": [{ ok: false, code: "NETWORK_ERROR" }, committed()],
    });
    const { user, onDone, onDismiss } = open(client);
    await pickTruck(user, /DLA-T-001/);
    await user.type(screen.getByRole("textbox", { name: "From" }), "Douala");
    await user.type(screen.getByRole("textbox", { name: "To" }), "Garoua");
    await user.click(save());

    expect(await screen.findByText(/^The departure is saved\. Only the route is missing/)).toBeTruthy();
    expect(onDismiss).not.toHaveBeenCalled();
    expect((screen.getByRole("combobox", { name: "Vehicle" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: i18n.t("commands.record-movement-leg.submit") }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
    expect(client.seen.map(({ name }) => name)).toEqual([
      "create-activity",
      "record-movement-leg",
      "record-movement-leg",
    ]);
    expect(client.seen[2]?.payload).toEqual(client.seen[1]?.payload);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("marks a truck that is off the road in the list, and warns when it is chosen anyway", async () => {
    const { user } = open(scriptedClient({}));
    expect(screen.queryByText(i18n.t("warnings.VEHICLE_GROUNDED"))).toBeNull();
    await pickTruck(user, /DLA-T-002.*off the road/i);
    expect(await screen.findByText(i18n.t("warnings.VEHICLE_GROUNDED"))).toBeTruthy();
  });

  it("lets a truck off the road leave, and says who has to put it back on the road", async () => {
    const session = { username: "ada", workspaceSlug: "sotrafret" };
    sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.startsWith("/v1/next-step?")) return new Response("{}", { status: 404 });
      asked.push(url);
      const release = { kind: "RELEASE", people: [{ name: "Boris T.", role: "ADMIN", isYou: false }], others: 0 };
      return Response.json({ steps: [release] });
    });
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    client.setQueryData(assetDetailQueryKey(session.workspaceSlug, STOPPED), {
      id: STOPPED,
      branch: { code: "DLA" },
      availability: { state: "GROUNDED" },
      lastReading: null,
    });
    const commands = scriptedClient({ "create-activity": [committed({ warnings: ["VEHICLE_GROUNDED"] })] });
    render(<QueryClientProvider client={client}>{form(commands, "ADMIN", { onDismiss: vi.fn() })}</QueryClientProvider>);
    const user = userEvent.setup();
    await pickTruck(user, /DLA-T-002/);
    const who = "The asset cannot be used until Boris T. (Administrator) puts it back on the road.";
    expect(await screen.findByText(who)).toBeTruthy();
    expect(asked.at(-1)).toContain("vehicleStops=true");

    await user.click(save());
    expect(await screen.findByText("Activity started, but the vehicle is off the road")).toBeTruthy();
    expect(screen.getByText(who)).toBeTruthy();
    vi.unstubAllGlobals();
    sessionStore.logout(session);
  });

  it("starts a driver on their own truck, unless it is off the road", async () => {
    const mine = { mine: true };
    const fleet = (grounded: boolean) => ({
      data: { pages: [{ items: [{ ...listed(TRUCK, "DLA-T-001", grounded), ...mine }], nextCursor: null }] },
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
    });
    mocks.useAssets.mockReturnValue(fleet(false));
    open(scriptedClient({}), "DRIVER");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Vehicle" }).textContent).toContain("DLA-T-001"));
    cleanup();

    mocks.useAssets.mockReturnValue(fleet(true));
    open(scriptedClient({}), "DRIVER");
    expect(screen.getByRole("combobox", { name: "Vehicle" }).textContent).not.toContain("DLA-T-001");
  });
});
