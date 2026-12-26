// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordExpensePayload,
  recordMeterReadingPayload,
  type CommandWarningCode,
  type Role,
} from "@routiq/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { MeCtx, type MeContext } from "../../auth/me.js";
import { sessionStore } from "../../auth/store.js";
import type { CommandClient, SubmitResult } from "../../commands/client.js";
import { i18n } from "../../i18n/index.js";
import { describeCommandForm } from "../../test/form-harness.js";
import { LogFuelForm } from "./LogFuelForm.js";
import { SUPPLIER_TYPES, supplierRow } from "../../test/supplier.js";

const mocks = vi.hoisted(() => ({ toastAdd: vi.fn(), useAssets: vi.fn() }));

vi.mock("@/components/ui/toast.js", () => ({ toast: { add: mocks.toastAdd } }));
vi.mock("../../assets/useAssets.js", () => ({ useAssets: mocks.useAssets }));

const ASSET_ID = "00000000-0000-4000-8000-000000000004";
const LISTED_ASSET = {
  id: ASSET_ID,
  assetCode: "DLA-T-001",
  registrationNumber: "LT 123 AB",
  manufacturer: "Mercedes",
  model: "Actros",
  branch: { code: "DLA", name: "Douala" },
};
const sessionIdentity = { username: "moussa", workspaceSlug: "sotrafret" };

type Seen = { name: string; payload: unknown; envelope: { expectedVersion?: number } };

/** Answers each command from its own queue, in the order the form sends them. */
function scriptedClient(
  script: Record<string, SubmitResult[]>,
): CommandClient & { seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    submit: async (submission) => {
      seen.push(submission as Seen);
      const next = script[submission.name]?.shift();
      if (next === undefined) throw new Error(`unscripted ${submission.name}`);
      return next;
    },
  };
}

function committed(
  recordStatus?: "POSTED" | "SUBMITTED",
  warnings: CommandWarningCode[] = [],
): SubmitResult {
  return {
    ok: true,
    outcome: {
      commandId: crypto.randomUUID(),
      recordId: crypto.randomUUID(),
      rowVersion: 1,
      warnings,
      idempotentReplay: false,
      ...(recordStatus === undefined ? {} : { recordStatus }),
    },
  };
}

function membership(role: Role): MeContext {
  return {
    workspaceId: "11111111-1111-4111-8111-111111111111",
    principalId: "22222222-2222-4222-8222-222222222222",
    principalType: "HUMAN",
    membershipId: "33333333-3333-4333-8333-333333333333",
    role,
    branchScope: "ALL",
    enabledModules: ["CORE", "ASSETS", "ACTIVITIES", "FINANCE"],
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
    displayName: "Moussa Bello",
    workspaceName: "Sotrafret",
  };
}

function renderForm(
  client: CommandClient,
  handlers = { onDone: vi.fn(), onDismiss: vi.fn() },
  role: Role = "DRIVER",
  tankLitres?: number,
) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MeCtx.Provider value={membership(role)}>
        <Sheet open>
          <SheetContent>
            <LogFuelForm
              surface="panel"
              assetId={ASSET_ID}
              assetLabel="DLA-T-001 · Mercedes Actros"
              branchCode="DLA"
              lastReading={{ readingType: "ODOMETER", value: 412_000 }}
              tankLitres={tankLitres}
              back={{ label: "DLA-T-001", onBack: vi.fn() }}
              client={client}
              {...handlers}
            />
          </SheetContent>
        </Sheet>
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return handlers;
}

async function fill({ amount, odometer }: { amount: string; odometer?: string }, user: UserEvent = userEvent.setup()) {
  await user.type(screen.getByLabelText("Amount paid"), amount);
  // Leaving the amount lays it out as the money it is (45,000).
  await user.tab();
  fireEvent.change(screen.getByLabelText("Date and time"), {
    target: { value: "2026-09-25T07:40" },
  });
  if (odometer !== undefined) {
    fireEvent.change(screen.getByLabelText("Reading"), {
      target: { value: odometer },
    });
  }
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useAssets.mockReturnValue({
    data: { pages: [{ items: [LISTED_ASSET], nextCursor: null }] },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  });
  sessionStore.save({
    ...sessionIdentity,
    token: "token",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
});

afterEach(() => {
  sessionStore.logout(sessionIdentity);
  cleanup();
});

describeCommandForm("LogFuelForm", {
  command: { command: "record-expense", intent: "fuel" },
  // v3 carries the litres (#766).
  version: 4,
  render: ({ client, onDismiss }) => (
    <MeCtx.Provider value={membership("DRIVER")}>
      <LogFuelForm
        surface="dialog"
        assetId={ASSET_ID}
        assetLabel="DLA-T-001 · Mercedes Actros"
        branchCode="DLA"
        lastReading={{ readingType: "ODOMETER", value: 412_000 }}
        client={client}
        onDismiss={onDismiss}
      />
    </MeCtx.Provider>
  ),
  opened: () => {
    expect(screen.getByText("DLA-T-001 · Mercedes Actros")).toBeTruthy();
    expect((screen.getByLabelText("Amount paid") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Date and time") as HTMLInputElement).value).not.toBe("");
    expect(screen.getByText("Last reading: 412 000 km")).toBeTruthy();
  },
  fill: (user) => fill({ amount: "45000" }, user),
  payload: {
    entryId: expect.any(String),
    branchCode: "DLA",
    economicDate: "2026-09-25",
    categoryCode: "FUEL",
    amountMinor: 45_000,
    currency: "XAF",
    paymentMethod: "CASH",
    estimateStatus: "ACTUAL",
    postings: [{ assetId: ASSET_ID, amountMinor: 45_000, assetAttribution: "DIRECT" }],
  },
  refusal: "PERIOD_LOCKED",
});

describeCommandForm("LogFuelForm with no vehicle given", {
  command: { command: "record-expense", intent: "fuel" },
  version: 4,
  render: ({ client, onDismiss }) => (
    <MeCtx.Provider value={membership("DRIVER")}>
      <LogFuelForm surface="dialog" client={client} onDismiss={onDismiss} />
    </MeCtx.Provider>
  ),
  opened: () => {
    const [first] = document.querySelectorAll('[data-slot="kit-label"]');
    expect(first?.textContent).toBe("Vehicle");
  },
  fill: async (user) => {
    await user.click(screen.getByRole("combobox", { name: "Vehicle" }));
    await user.click(await screen.findByRole("option", { name: /^DLA-T-001/ }));
    await fill({ amount: "45000" }, user);
  },
  payload: {
    entryId: expect.any(String),
    // The picked vehicle's own branch, from the list it was picked in.
    branchCode: "DLA",
    economicDate: "2026-09-25",
    categoryCode: "FUEL",
    amountMinor: 45_000,
    currency: "XAF",
    paymentMethod: "CASH",
    estimateStatus: "ACTUAL",
    postings: [{ assetId: ASSET_ID, amountMinor: 45_000, assetAttribution: "DIRECT" }],
  },
  refusal: "PERIOD_LOCKED",
});

describe("LogFuelForm", () => {
  // The harness above puts the language back to French when it is done.
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  it("records the FUEL expense, then the odometer, as two commands in that order", async () => {
    const client = scriptedClient({
      "record-expense": [committed("POSTED")],
      "record-meter-reading": [committed()],
    });
    const { onDone, onDismiss } = renderForm(client);

    const panel = screen.getByRole("dialog", { name: "Log fuel" });
    expect(within(panel).getByText("DLA-T-001 · Mercedes Actros")).toBeTruthy();
    expect(within(panel).getByText("Last reading: 412 000 km")).toBeTruthy();

    await fill({ amount: "45000", odometer: "412850" });
    await userEvent.click(screen.getByRole("button", { name: "Save fuel" }));

    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    expect(client.seen.map((submission) => submission.name)).toEqual([
      "record-expense",
      "record-meter-reading",
    ]);

    const expense = recordExpensePayload.parse(client.seen[0]!.payload);
    expect(expense.categoryCode).toBe("FUEL");
    expect(expense.branchCode).toBe("DLA");
    expect(expense.economicDate).toBe("2026-09-25");
    // XAF has exponent 0: 45 000 typed is 45 000 minor units.
    expect(expense.amountMinor).toBe(45_000);
    expect(expense.postings).toEqual([
      { assetId: ASSET_ID, amountMinor: 45_000, assetAttribution: "DIRECT" },
    ]);

    const reading = recordMeterReadingPayload.parse(client.seen[1]!.payload);
    expect(reading.assetId).toBe(ASSET_ID);
    expect(reading.readingType).toBe("ODOMETER");
    expect(reading.value).toBe(412_850);
    expect(reading.observedAt).toMatch(/^2026-09-25T07:40:00[+-]\d{2}:\d{2}$/);
    expect("activityId" in (client.seen[1]!.payload as object)).toBe(false);

    // One fill-up, one toast.
    expect(mocks.toastAdd).toHaveBeenCalledOnce();
    expect(mocks.toastAdd).toHaveBeenCalledWith({
      type: "success",
      title: "Expense recorded and counted",
      description: "Km reading saved",
    });
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("sends the expense alone when no odometer was read", async () => {
    const client = scriptedClient({ "record-expense": [committed("SUBMITTED")] });
    const { onDismiss } = renderForm(client);

    await fill({ amount: "250000" });
    await userEvent.click(screen.getByRole("button", { name: "Save fuel" }));

    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    expect(client.seen.map((submission) => submission.name)).toEqual(["record-expense"]);
    // Above the threshold it waits for an approver, and the toast says so.
    expect(mocks.toastAdd).toHaveBeenCalledWith({
      type: "success",
      title: "Expense sent for approval",
    });
  });

  it("keeps the expense when the reading is refused, says so, and retries only the reading", async () => {
    const client = scriptedClient({
      "record-expense": [committed("POSTED")],
      "record-meter-reading": [
        { ok: false, code: "VALIDATION_FAILED" },
        committed(undefined, ["METER_READING_DECREASED"]),
      ],
    });
    const { onDone, onDismiss } = renderForm(client);

    await fill({ amount: "45000", odometer: "41285" });
    await userEvent.click(screen.getByRole("button", { name: "Save fuel" }));

    await waitFor(() =>
      expect(
        screen.getByText(
          "The fuel expense is recorded. The km reading was not saved.",
        ),
      ).toBeTruthy(),
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    // The expense stands: its fields are closed, and nothing was announced yet.
    expect((screen.getByLabelText("Amount paid") as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(onDismiss).not.toHaveBeenCalled();
    expect(mocks.toastAdd).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Reading"), {
      target: { value: "412850" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Record the reading" }));

    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    // The retry replays the reading; the expense is never sent a second time.
    expect(client.seen.map((submission) => submission.name)).toEqual([
      "record-expense",
      "record-meter-reading",
      "record-meter-reading",
    ]);
    const retried = recordMeterReadingPayload.parse(client.seen[2]!.payload);
    expect(retried.value).toBe(412_850);
    expect(retried.readingId).toBe(
      recordMeterReadingPayload.parse(client.seen[1]!.payload).readingId,
    );
    expect(mocks.toastAdd).toHaveBeenCalledWith({
      type: "success",
      title: "Expense recorded and counted",
      description: "The reading is lower than the previous one\nKm reading saved",
    });
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("lets the operator close after a refused reading, leaving the expense recorded", async () => {
    const client = scriptedClient({
      "record-expense": [committed("POSTED")],
      "record-meter-reading": [{ ok: false, code: "ASSET_NOT_OPERATIONAL" }],
    });
    const { onDone, onDismiss } = renderForm(client);

    await fill({ amount: "45000", odometer: "412850" });
    await userEvent.click(screen.getByRole("button", { name: "Save fuel" }));
    await screen.findByText(
      "The fuel expense is recorded. The km reading was not saved.",
    );

    const close = screen
      .getAllByRole("button", { name: "Close" })
      .find((button) => button.getAttribute("data-slot") !== "sheet-close");
    await userEvent.click(close!);

    expect(onDismiss).toHaveBeenCalledOnce();
    // The host still refreshes: a recorded expense is there to show.
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("offers no odometer to a role the reading command refuses (FINANCE)", async () => {
    const client = scriptedClient({ "record-expense": [committed("POSTED")] });
    const { onDismiss } = renderForm(client, { onDone: vi.fn(), onDismiss: vi.fn() }, "FINANCE");

    await screen.findByLabelText("Amount paid");
    expect(screen.queryByLabelText("Reading")).toBeNull();
    expect(screen.queryByText(/odometer/i)).toBeNull();

    await fill({ amount: "45000" });
    await userEvent.click(screen.getByRole("button", { name: "Save fuel" }));

    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    expect(client.seen.map((submission) => submission.name)).toEqual(["record-expense"]);
  });

  it("offers no odometer to the cashier either (#755)", async () => {
    renderForm(scriptedClient({}), { onDone: vi.fn(), onDismiss: vi.fn() }, "CASHIER");
    await screen.findByLabelText("Amount paid");
    expect(screen.queryByLabelText("Reading")).toBeNull();
  });

  it("shows the receipt photo before the optional details, without opening them", async () => {
    renderForm(scriptedClient({}));

    const receipt = await screen.findByText("Receipt photo");
    expect(receipt.closest("[hidden]")).toBeNull();
    const optional = document.querySelector('[data-slot="form-optional"]')!;
    expect(optional.contains(receipt)).toBe(false);
    expect(optional.compareDocumentPosition(receipt) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it("sends no reading when the expense itself is refused", async () => {
    const client = scriptedClient({
      "record-expense": [{ ok: false, code: "PERIOD_LOCKED" }],
    });
    const { onDismiss } = renderForm(client);

    await fill({ amount: "45000", odometer: "412850" });
    await userEvent.click(screen.getByRole("button", { name: "Save fuel" }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(client.seen.map((submission) => submission.name)).toEqual(["record-expense"]);
    expect(screen.getByRole("button", { name: "Save fuel" })).toBeTruthy();
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe("LogFuelForm: the station from the supplier list (#754)", () => {
  const STATION_ID = "44444444-4444-4444-8444-444444444444";
  const asked: string[] = [];

  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/v1/categories")) return Response.json({ categories: SUPPLIER_TYPES });
        asked.push(url);
        const items = url.includes("q=Tot") || !url.includes("q=")
          ? [supplierRow({ id: STATION_ID, displayName: "Total Bonabéri", kind: "FUEL_STATION" })]
          : [];
        return new Response(JSON.stringify({ items, nextCursor: null }), { status: 200 });
      }),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  async function openStation(user: UserEvent) {
    const optional = document.querySelector('[data-slot="form-optional"]')!;
    await user.click(within(optional as HTMLElement).getAllByRole("button")[0]!);
    await user.click(screen.getByRole("combobox", { name: "Station" }));
  }

  it("searches the list as you type and sends the picked station by id, with no typed text", async () => {
    const client = scriptedClient({ "record-expense": [committed("POSTED")] });
    const { onDismiss } = renderForm(client);
    const user = userEvent.setup();

    await fill({ amount: "45000" }, user);
    await openStation(user);
    await user.type(screen.getByRole("searchbox", { name: "Search a supplier" }), "Tot");
    await waitFor(() => expect(asked).toContain("/v1/suppliers?q=Tot"));
    await user.click(await screen.findByRole("option", { name: /Total Bonabéri/ }));
    expect(screen.getByRole("combobox", { name: "Station" }).textContent).toContain("Total Bonabéri");

    await user.click(screen.getByRole("button", { name: "Save fuel" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    const sent = client.seen[0] as Seen & { version?: number; payload: Record<string, unknown> };
    expect(sent).toMatchObject({ name: "record-expense", version: 4 });
    expect(sent.payload["supplierId"]).toBe(STATION_ID);
    expect("counterpartyName" in sent.payload).toBe(false);
  });

  it("creates a missing station from the picker and picks it, without leaving the form", async () => {
    const client = scriptedClient({
      "register-supplier": [committed()],
      "record-expense": [committed("POSTED")],
    });
    const { onDismiss } = renderForm(client);
    const user = userEvent.setup();

    await fill({ amount: "45000" }, user);
    await openStation(user);
    await user.type(screen.getByRole("searchbox", { name: "Search a supplier" }), "Tradex Bépanda");
    await user.click(await screen.findByRole("button", { name: "Create supplier “Tradex Bépanda”" }));
    // The name typed is kept, and the fuel form starts it as a fuel station.
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Tradex Bépanda");
    await waitFor(() => expect((screen.getByLabelText("Type") as HTMLInputElement).value).toBe("Fuel station"));
    await user.click(screen.getByRole("button", { name: "Add supplier" }));

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Station" }).textContent).toContain("Tradex Bépanda"),
    );
    const created = client.seen[0] as Seen & { payload: { supplierId: string } };
    expect(created).toMatchObject({
      name: "register-supplier",
      payload: { displayName: "Tradex Bépanda", type: { code: "FUEL_STATION" } },
    });
    expect(onDismiss).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Save fuel" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    expect((client.seen[1]?.payload as Record<string, unknown>)["supplierId"]).toBe(created.payload.supplierId);
  });
});

describe("LogFuelForm: who acts next", () => {
  const asked: string[] = [];

  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.startsWith("/v1/next-step?")) return new Response("{}", { status: 404 });
      asked.push(url);
      return Response.json({
        steps: [{ kind: "DECIDE_ENTRY", people: [{ name: "Boris T.", role: "ADMIN", isYou: false }], others: 0 }],
      });
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("asks who checks a fill-up above the tank, whatever the amount", async () => {
    renderForm(scriptedClient({}), undefined, "DRIVER", 400);
    const user = userEvent.setup();
    await fill({ amount: "50000" }, user);
    await waitFor(() => expect(asked.at(-1)).toContain("amountMinor=50000"));
    expect(asked.at(-1)).not.toContain("waiting");
    await user.type(screen.getByLabelText("Litres"), "450");
    await waitFor(() => expect(asked.at(-1)).toContain("waiting=true"));
    expect(asked.at(-1)).toContain("makerId=22222222-2222-4222-8222-222222222222");
  });

  it("names who approves this amount, and says it again once the fuel is saved", async () => {
    const { onDone, onDismiss } = renderForm(scriptedClient({ "record-expense": [committed("SUBMITTED")] }));
    const user = userEvent.setup();
    await fill({ amount: "250000" }, user);
    expect(await screen.findByText(/Boris T\./)).toBeTruthy();
    expect(asked.at(-1)).toContain("after=record-expense");
    expect(asked.at(-1)).toContain("amountMinor=250000");

    await user.click(screen.getByRole("button", { name: "Save fuel" }));
    expect(await screen.findByText("What happens next")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save fuel" })).toBeNull();
    expect(onDone).toHaveBeenCalledOnce();
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe("LogFuelForm: the litres (#766)", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  const litres = () => screen.getByLabelText("Litres") as HTMLInputElement;
  const sent = (client: { seen: Seen[] }) => client.seen[0]?.payload as Record<string, unknown>;

  it("sends the litres typed, with one decimal", async () => {
    const client = scriptedClient({ "record-expense": [committed("POSTED")] });
    const { onDismiss } = renderForm(client, undefined, "DRIVER", 400);
    const user = userEvent.setup();
    await fill({ amount: "45000" }, user);
    await user.type(litres(), "350,5");
    expect(screen.queryByText(/More than the tank holds/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save fuel" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    expect(sent(client)["litres"]).toBe(350.5);
  });

  it("warns above the tank and still saves", async () => {
    const client = scriptedClient({ "record-expense": [committed("SUBMITTED", ["LITRES_ABOVE_TANK"])] });
    const { onDone } = renderForm(client, undefined, "DRIVER", 400);
    const user = userEvent.setup();
    await fill({ amount: "45000" }, user);
    await user.type(litres(), "450");
    expect(screen.getByText(/More than the tank holds \(400\sL\)/)).toBeTruthy();
    expect(litres().getAttribute("aria-invalid")).not.toBe("true");
    await user.click(screen.getByRole("button", { name: "Save fuel" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(sent(client)["litres"]).toBe(450);
  });

  it("saves without litres, and says nothing about a tank nobody recorded", async () => {
    const client = scriptedClient({ "record-expense": [committed("POSTED"), committed("POSTED")] });
    const { onDismiss } = renderForm(client);
    const user = userEvent.setup();
    await fill({ amount: "45000" }, user);
    await user.type(litres(), "4500");
    expect(screen.queryByText(/More than the tank holds/)).toBeNull();
    await user.clear(litres());
    await user.click(screen.getByRole("button", { name: "Save fuel" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
    expect("litres" in JSON.parse(JSON.stringify(sent(client)))).toBe(false);
  });

  it.each([
    ["0", "Must be more than 0."],
    ["45.53", "One decimal at most, for example 45.5."],
    // 45.5 as a pump prints it, 45 500 as an amount is written: never guessed.
    ["45.500", "One decimal at most, for example 45.5."],
  ])("refuses %s litres on the field itself and says why", async (typed, sentence) => {
    const client = scriptedClient({});
    renderForm(client);
    const user = userEvent.setup();
    await fill({ amount: "45000" }, user);
    await user.type(litres(), typed);
    await user.click(screen.getByRole("button", { name: "Save fuel" }));
    await waitFor(() => expect(litres().getAttribute("aria-invalid")).toBe("true"));
    expect(screen.getByText(sentence)).toBeTruthy();
    expect(client.seen).toEqual([]);
  });
});
