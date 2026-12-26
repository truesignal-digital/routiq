// @vitest-environment jsdom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALL_MODULES,
  ASSET_ID,
  ENTRY_ID,
  ISSUE_ID,
  ME_ID,
  WORK_ORDER_ID,
  WORK_ORDER_NUMBER,
  actor,
  asset,
  documentRow,
  entryDetail,
  entryRow,
  finance,
  historyItem,
  issueRow,
  tripRow,
  vehicleStory,
  workOrderDetail,
  workOrderRow,
} from "./test/fixtures.js";
import { openSelect } from "../test-select.js";
import { closeVehicle, openVehicle, requested } from "./test/harness.js";
import { testUsage } from "../overview/test-usage.js";
import { i18n } from "../i18n/index.js";

vi.mock("../commands/instance.js", async () => {
  const { createCommandClient } = await import("../commands/client.js");
  const { CommandStatusStore } = await import("../commands/store.js");
  const { sessionStore } = await import("../auth/store.js");
  const commandStatusStore = new CommandStatusStore();
  return {
    commandStatusStore,
    commandClient: createCommandClient({
      store: commandStatusStore,
      getToken: () => sessionStore.getToken(),
      fetchImpl: (input, init) => globalThis.fetch(input, init),
    }),
  };
});

afterEach(async () => {
  cleanup();
  await closeVehicle();
});

const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent?.replace(/\d+$/, "").trim());

describe("which sections a viewer gets", () => {
  it("gives every section to a manager with every module", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "ADMIN" });
    await screen.findByText("Available.");
    expect(tabNames()).toEqual(["Overview", "Maintenance", "Money", "Trips", "Documents", "Details", "History"]);
  });

  it("keeps the books from the workshop, and each module's section from a workspace without it", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "TECHNICIAN" });
    await screen.findByText("Available.");
    expect(tabNames()).toEqual(["Overview", "Maintenance", "Trips", "Documents", "Details", "History"]);
    cleanup();
    await openVehicle(`/assets/${ASSET_ID}`, { role: "ADMIN", modules: ["CORE", "ASSETS"] });
    await screen.findByText("Available.");
    expect(tabNames()).toEqual(["Overview", "Details", "History"]);
  });

  it("keeps the books from the counter and the drivers, and documents from the counter (#264)", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}`, { role: "CASHIER", asset: asset({ finance: undefined }) });
    await screen.findByText("Available.");
    expect(tabNames()).toEqual(["Overview", "Maintenance", "Trips", "Details", "History"]);
    expect(requested(recorded, `/v1/assets/${ASSET_ID}/documents`)).toEqual([]);
    expect(requested(recorded, `/v1/assets/${ASSET_ID}/finance`)).toEqual([]);
    cleanup();
    const driver = await openVehicle(`/assets/${ASSET_ID}`, { role: "DRIVER", asset: asset({ finance: undefined }) });
    await screen.findByText("Available.");
    expect(tabNames()).toEqual(["Overview", "Maintenance", "Trips", "Documents", "Details", "History"]);
    expect(requested(driver, `/v1/assets/${ASSET_ID}/finance`)).toEqual([]);
  });

  it("renders the workshop's header and Now without a money card, from a detail with no finance block", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}`, {
      role: "TECHNICIAN",
      asset: asset({ finance: undefined }),
    });
    expect(await screen.findByText("Available.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("VH003");
    expect(screen.getByRole("button", { name: "Report a problem" })).toBeTruthy();
    expect(await screen.findByText("Recent")).toBeTruthy();
    expect(screen.queryByText("This vehicle's share")).toBeNull();
    expect(screen.queryByText(/Lifetime/)).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Details" }));
    // The purchase price is money too: the date alone.
    expect(await screen.findByText("1 March 2024")).toBeTruthy();
    expect(screen.queryByText(/45 000 000/)).toBeNull();
    expect(
      recorded.requests.some(({ url }) => url.pathname.startsWith("/v1/finance") || url.pathname.endsWith("/finance")),
    ).toBe(false);
  });

  it("denies a direct link to Money for the workshop without ever asking for money", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/money`, { role: "TECHNICIAN" });
    expect(await screen.findByText("Your role does not allow this action.")).toBeTruthy();
    await screen.findByText("Available.");
    expect(recorded.requests.some(({ url }) => url.pathname.startsWith("/v1/finance") || url.pathname.endsWith("/finance"))).toBe(false);
    // Nor through the history: money kinds are not offered.
    expect(requested(recorded, `/v1/assets/${ASSET_ID}/stories`).every((url) => url.searchParams.get("kind") !== "MONEY")).toBe(true);
  });

  it("denies the maintenance section when the module is off, without reading work orders", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/maintenance`, {
      role: "ADMIN",
      modules: ALL_MODULES.filter((module) => module !== "MAINTENANCE"),
    });
    expect(await screen.findByText("This module is not enabled for your company.")).toBeTruthy();
    expect(requested(recorded, "/v1/work-orders")).toEqual([]);
    expect(requested(recorded, "/v1/issues")).toEqual([]);
  });

  it("keeps the old documents link: it opens the Documents section", async () => {
    await openVehicle(`/assets/${ASSET_ID}/documents`, { role: "DRIVER", documents: [documentRow()] });
    expect(await screen.findByRole("heading", { name: "Documents" })).toBeTruthy();
    expect(await screen.findByText("Technical inspection")).toBeTruthy();
    expect(screen.getByText("Expired")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Documents", selected: true })).toBeTruthy();
  });
});

describe("Details", () => {
  it("is its own section before History, reached by a deep link, and the header no longer discloses it", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/details`, { role: "ADMIN" });
    expect(await screen.findByRole("heading", { name: "Details" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Details", selected: true })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Right now" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Truck" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Specifications" })).toBeTruthy();
    expect(screen.getByText("Chassis number")).toBeTruthy();
    expect(screen.getByText(/45 000 000/)).toBeTruthy();
    // Identity stays on top; nothing there opens or hides the details any more.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("VH003");
    expect(screen.queryByRole("button", { name: /Details/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hide details" })).toBeNull();
    expect(recorded.history.location.pathname).toBe(`/assets/${ASSET_ID}/details`);
  });

  it("opens from its tab and keeps the month on the way", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08`, { role: "ADMIN" });
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "Money · August 2026" });
    await user.click(screen.getByRole("tab", { name: "Details" }));
    await waitFor(() => expect(recorded.history.location.pathname).toBe(`/assets/${ASSET_ID}/details`));
    expect(recorded.history.location.search).toContain("period=2026-08");
    expect(await screen.findByText("Chassis number")).toBeTruthy();
  });

  it.each([
    ["en", "Details"],
    ["fr-CM", "Détails"],
  ] as const)("%s: the phone's tab bar puts %s just before History, which comes last (#662)", async (locale, name) => {
    await openVehicle(`/assets/${ASSET_ID}/details`, { role: "DRIVER", width: 390, locale });
    await screen.findByRole("tab", { name, selected: true });
    expect(tabNames().at(-2)).toBe(name);
    expect(tabNames().at(-1)).toBe(locale === "en" ? "History" : "Historique");
  });
});

describe("Money", () => {
  // #758: parts from the store are an allocation: the part and how many, the
  // vehicle's share, no "of entry 0", no receipt mark, no menu.
  it("shows items from the store with the item and the quantity", async () => {
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-09`, {
      role: "FINANCE",
      entries: [
        entryRow({
          status: "POSTED",
          postingPeriodCode: "2026-09",
          category: { code: "PARTS", labelFr: "Pièces", labelEn: "Parts", layer: "MAINTENANCE" },
          amountMinor: 0,
          assetShareMinor: 11_000,
          counterpartyName: null,
          paymentMethod: "OTHER",
          evidence: { state: "NOT_EXPECTED", artifactCount: 0 },
          stockMovement: { id: "00000000-0000-4000-8000-0000000000f1", kind: "ISSUE", itemName: "Filtre à huile", quantity: 2 },
        }),
      ],
    });
    expect(await screen.findByText("Items from the store · Filtre à huile × 2")).toBeTruthy();
    expect(screen.queryByText(/of entry/)).toBeNull();
    expect(screen.queryByRole("button", { name: /DLA-2026-00006/ })).toBeNull();
    // An allocation has no record of its own to open.
    expect(screen.queryByRole("button", { name: /Items from the store/ })).toBeNull();
  });

  it("lists the entries on the shared table, with the export in its menu", async () => {
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08`, {
      role: "FINANCE",
      entries: [entryRow({ status: "POSTED", postingPeriodCode: "2026-08" })],
    });
    const user = userEvent.setup();
    const row = (await screen.findByText("DLA-2026-00006")).closest("tr")!;
    const table = row.closest("table")!;
    for (const name of ["Date", "Status", "Amount"]) expect(within(table).getByRole("columnheader", { name })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Export to Excel" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "More options" }));
    expect(await screen.findByRole("menuitem", { name: "Export to Excel" })).toBeTruthy();
  });

  it("reads the month from the URL and names each filter's basis in its query", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08`, {
      role: "FINANCE",
      entries: [entryRow({ status: "POSTED", postingPeriodCode: "2026-08" })],
    });
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "Money · August 2026" })).toBeTruthy();
    await waitFor(() => expect(requested(recorded, `/v1/assets/${ASSET_ID}/finance`).at(-1)?.searchParams.get("periodCode")).toBe("2026-08"));
    const posted = requested(recorded, "/v1/finance/entries").at(-1);
    expect(posted?.searchParams.get("status")).toBe("LEDGER");
    expect(posted?.searchParams.get("periodCode")).toBe("2026-08");
    expect(posted?.searchParams.get("assetId")).toBe(ASSET_ID);

    await openSelect(user, screen.getByRole("combobox", { name: "Entries" }));
    await user.click(await screen.findByRole("option", { name: /^To approve/ }));
    await waitFor(() => expect(requested(recorded, "/v1/finance/entries").at(-1)?.searchParams.get("status")).toBe("SUBMITTED"));
    const review = requested(recorded, "/v1/finance/entries").at(-1);
    expect(review?.searchParams.get("economicMonth")).toBe("2026-08");
    expect(review?.searchParams.has("periodCode")).toBe(false);
    // The vehicle's page never narrows to the shell's agency.
    expect(requested(recorded, "/v1/finance/entries").every((url) => !url.searchParams.has("branchId"))).toBe(true);
    expect(recorded.history.location.search).toContain("entries=review");
  });

  // #639: with no month in the URL, the tab opens on the workspace's month, not the phone's.
  it("opens on the workspace's month when the device is still in the month before", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Noon UTC on 30 September: 1 October already at UTC+14, still September on the device.
    vi.setSystemTime(new Date("2026-09-30T12:00:00Z"));
    try {
      const recorded = await openVehicle(`/assets/${ASSET_ID}/money`, {
        role: "FINANCE",
        timezone: "Pacific/Kiritimati",
      });
      expect(await screen.findByRole("heading", { name: "Money · October 2026" })).toBeTruthy();
      await waitFor(() =>
        expect(requested(recorded, `/v1/assets/${ASSET_ID}/finance`).at(-1)?.searchParams.get("periodCode")).toBe("2026-10"),
      );
      expect(requested(recorded, "/v1/finance/entries").at(-1)?.searchParams.get("periodCode")).toBe("2026-10");
      // October is the current month: there is no month after it to open.
      expect((screen.getByRole("button", { name: "Next month" }) as HTMLButtonElement).disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("one name for the pending state", () => {
    const pending = workOrderDetail("APPROVED", {
      pendingCostLines: [
        {
          postingId: "00000000-0000-4000-8000-0000000000a7",
          entryId: ENTRY_ID,
          entryNumber: "DLA-2026-00006",
          description: "Air valve",
          amountMinor: 310_000,
          currency: "XAF",
          economicDate: "2026-09-23",
          entryStatus: "SUBMITTED",
        },
      ],
    });

    it.each([
      // The pending line is one of the order's costs, marked with the entry's status (#612).
      ["en", "To approve", "Costs"],
      ["fr-CM", "À approuver", "Coûts"],
    ] as const)("%s: the work order's pending cost wears the entry's own badge, and Money says it waits", async (locale, name, heading) => {
      const badge = i18n.t("finance.entries.status.SUBMITTED", { lng: locale });
      await openVehicle(`/assets/${ASSET_ID}/money?period=2026-09&entries=review&panel=work_order:${WORK_ORDER_ID}`, {
        role: "FINANCE",
        locale,
        entries: [entryRow({ status: "SUBMITTED" })],
        workOrderDetails: [pending],
      });
      const panel = await screen.findByRole("dialog", { name: /Brake repair/ });
      expect(await within(panel).findByRole("heading", { name: heading })).toBeTruthy();
      expect(within(panel).getByText(badge)).toBeTruthy();
      expect(within(panel).queryByText(/Pending|En attente$/)).toBeNull();
      cleanup();
      await openVehicle(`/assets/${ASSET_ID}/money?period=2026-09&entries=review`, {
        role: "FINANCE",
        locale,
        entries: [entryRow({ status: "SUBMITTED" })],
      });
      await screen.findByText("DLA-2026-00006");
      expect(screen.getByRole("combobox", { name: i18n.t("vehicle.money.entries", { lng: locale }) }).textContent).toContain(name);
      expect(screen.getAllByText(name).length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText(badge).length).toBeGreaterThanOrEqual(1);
      expect(screen.queryByText(/^Pending$|^En attente$/)).toBeNull();
    });
  });

  it("lists one line per event: a folded cancellation, a later month's, and a cancellation's own line (#427)", async () => {
    const cancellation = {
      entryId: "00000000-0000-4000-8000-0000000000e9",
      entryNumber: "DLA-2026-00009",
      postingPeriodCode: "2026-08",
      postedAt: "2026-08-20T10:00:00.000Z",
      reasonCode: null,
      reasonText: "Entered twice",
      recordedBy: { principalId: null, displayName: "Awa", scope: "WORKSPACE" as const },
      folded: true,
    };
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08`, {
      role: "FINANCE",
      finance: (periodCode) =>
        finance(periodCode ?? "2026-08", {
          posted: { basis: "POSTING_PERIOD", expenseMinor: 310_000, revenueMinor: 0, entryCount: 4, eventCount: 3 },
        }),
      entries: [
        entryRow({ id: "00000000-0000-4000-8000-0000000000e1", entryNumber: "DLA-2026-00008", status: "REVERSED", postingPeriodCode: "2026-08", cancelledBy: cancellation }),
        entryRow({
          id: "00000000-0000-4000-8000-0000000000e2",
          entryNumber: "DLA-2026-00010",
          status: "REVERSED",
          postingPeriodCode: "2026-08",
          cancelledBy: { ...cancellation, entryNumber: "DLA-2026-00011", postingPeriodCode: "2026-09", folded: false },
        }),
        entryRow({
          id: "00000000-0000-4000-8000-0000000000e3",
          entryNumber: "DLA-2026-00012",
          status: "POSTED",
          amountMinor: -50_000,
          assetShareMinor: -50_000,
          postingPeriodCode: "2026-08",
          reversesEntryId: "00000000-0000-4000-8000-0000000000e4",
          cancels: { entryId: "00000000-0000-4000-8000-0000000000e4", entryNumber: "DLA-2026-00002", postingPeriodCode: "2026-07" },
        }),
      ],
    });
    const user = userEvent.setup();
    const folded = (await screen.findByText("DLA-2026-00008")).closest("tr")!;
    const later = screen.getByText("DLA-2026-00010").closest("tr")!;
    const own = screen.getByText("DLA-2026-00012").closest("tr")!;

    // The filter counts the lines it lists, not the rows in the books.
    expect(screen.getByRole("combobox", { name: "Entries" }).textContent).toContain("3");
    expect(folded.querySelector(".line-through")).not.toBeNull();
    expect(later.querySelector(".line-through")).toBeNull();
    expect(within(later).getByText("Cancelled in September 2026")).toBeTruthy();
    expect(own.textContent).toContain("Cancellation of entry DLA-2026-00002 (July 2026)");

    await user.click(within(folded).getByRole("button", { name: "Show cancellation" }));
    expect(within(folded).getByText("Reason: Entered twice")).toBeTruthy();
    // Opening the details does not open the entry's panel.
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("spending by category's shares", () => {
    const categoryCard = async () =>
      (await screen.findByText("Expenses by category")).closest<HTMLElement>('[data-slot="card"]')!;

    it("gives each category its share of a month that spent", async () => {
      await openVehicle(`/assets/${ASSET_ID}/money?period=2026-09`, { role: "FINANCE" });
      const card = await categoryCard();
      // 421,000 and 240,000 of 661,000.
      expect(within(card).getByText("64%")).toBeTruthy();
      expect(within(card).getByText("36%")).toBeTruthy();
    });

    it("shows no share when a cancellation leaves the month negative (#472)", async () => {
      await openVehicle(`/assets/${ASSET_ID}/money?period=2026-10`, {
        role: "FINANCE",
        finance: (periodCode) =>
          finance(periodCode ?? "2026-10", {
            byCategory: [
              { code: "REPAIRS", labelFr: "Réparations", labelEn: "Repairs", layer: "MAINTENANCE", expenseMinor: -85_000 },
            ],
          }),
      });
      const card = await categoryCard();
      expect(within(card).getByText("Repairs")).toBeTruthy();
      expect(card.textContent).toContain("85\u00a0000");
      // It read "-8500000%" before.
      expect(card.textContent).not.toContain("%");
    });

    it("shows no share when the month nets to zero", async () => {
      await openVehicle(`/assets/${ASSET_ID}/money?period=2026-10`, {
        role: "FINANCE",
        finance: (periodCode) =>
          finance(periodCode ?? "2026-10", {
            byCategory: [
              { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel", layer: "DIRECT", expenseMinor: 40_000 },
              { code: "REPAIRS", labelFr: "Réparations", labelEn: "Repairs", layer: "MAINTENANCE", expenseMinor: -40_000 },
            ],
          }),
      });
      expect((await categoryCard()).textContent).not.toContain("%");
    });
  });

  describe("how much the vehicle burns (#766)", () => {
    const usage = (litresPer100Km: number | null) => {
      const fleet = testUsage();
      const [first] = fleet.vehicles;
      const money = first!.money === null ? null : { ...first!.money, litresPer100Km };
      return { ...fleet, vehicles: [{ ...first!, assetId: ASSET_ID, money }] };
    };
    const fuelUse = () => document.querySelector('[data-slot="fuel-use"]');

    it("says the litres per 100 km under this month's fuel", async () => {
      await openVehicle(`/assets/${ASSET_ID}/money`, { role: "FINANCE", usage: usage(34.5) });
      await waitFor(() => expect(fuelUse()?.textContent).toBe("34.5\u00a0L per 100 km"));
    });

    it("says it is not known when a fill-up or the km is missing", async () => {
      await openVehicle(`/assets/${ASSET_ID}/money`, { role: "FINANCE", usage: usage(null) });
      await waitFor(() => expect(fuelUse()?.textContent).toBe("Litres per 100 km: not known"));
    });

    it("says nothing on another month, which the read does not cover", async () => {
      await openVehicle(`/assets/${ASSET_ID}/money?period=2026-07`, { role: "FINANCE", usage: usage(34.5) });
      await screen.findByText("Expenses by category");
      expect(fuelUse()).toBeNull();
    });
  });

  it("opens the pressed month in the whole tab, not only in the chart", async () => {
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-09`, {
      role: "FINANCE",
      finance: (periodCode) =>
        finance(periodCode ?? "2026-09", {
          byCategory: [
            { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel", layer: "DIRECT", expenseMinor: periodCode === "2026-07" ? 70_000 : 421_000 },
          ],
        }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^July 2026: expenses/ }));
    expect(await screen.findByText("6 months to July 2026")).toBeTruthy();
    const card = (await screen.findByText("Expenses by category")).closest<HTMLElement>("[data-slot=card]")!;
    expect(card.textContent).toContain("70\u00a0000");
    // The list keeps its own filter, on what counts.
    expect(screen.getByRole("combobox", { name: "Entries" }).textContent).toContain("Entries: Counted");
  });

  it("asks for the receipt of a posted entry, not of one whose cancellation has posted (#473)", async () => {
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08`, {
      role: "FINANCE",
      entries: [
        entryRow({
          id: "00000000-0000-4000-8000-0000000000e1",
          entryNumber: "DLA-2026-00008",
          status: "REVERSED",
          postingPeriodCode: "2026-08",
        }),
        entryRow({
          id: "00000000-0000-4000-8000-0000000000e2",
          entryNumber: "DLA-2026-00009",
          status: "POSTED",
          postingPeriodCode: "2026-08",
        }),
      ],
    });
    const cancelled = (await screen.findByText("DLA-2026-00008")).closest("tr")!;
    const posted = screen.getByText("DLA-2026-00009").closest("tr")!;
    expect(within(posted).getByText("No receipt")).toBeTruthy();
    expect(within(cancelled).queryByText("No receipt")).toBeNull();
  });

  it("steps back a month and keeps the lifetime figures at the foot", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08`, { role: "ADMIN" });
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "Money · August 2026" });
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await screen.findByRole("heading", { name: "Money · July 2026" });
    expect(recorded.history.location.search).toContain("period=2026-07");
    const lifetime = screen.getByText(/Since it was registered/).textContent;
    expect(lifetime).toMatch(/2\s850\s000/);
    expect(lifetime).toMatch(/Profit 1\s505\s000\sFCFA/);
    expect(lifetime).not.toMatch(/\bnet\b/i);
  });

  it("keeps the figures' room while another month is read, so the entries under them do not jump", async () => {
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08`, { role: "ADMIN" });
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "6 months to August 2026" });
    const answer = globalThis.fetch;
    let release = () => {};
    const july = new Promise<void>((resolve) => (release = resolve));
    const fetching = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input instanceof Request ? input.url : input).includes("/finance?periodCode=2026-07")) await july;
      return answer(input, init);
    });
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(420);
    const room = () => document.querySelector<HTMLElement>("[data-slot='money-figures-room']");
    try {
      await user.click(screen.getByRole("button", { name: "Previous month" }));
      await waitFor(() => expect(room()?.style.minHeight).toBe("420px"));
      release();
      await waitFor(() => expect(room()).toBeNull());
    } finally {
      height.mockRestore();
      fetching.mockRestore();
    }
  });
});

describe("one sign rule for DLA-2026-00008 (E2.8)", () => {
  const fuel = {
    entryNumber: "DLA-2026-00008",
    status: "POSTED",
    category: { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel", layer: null },
    amountMinor: 86_000,
    postingPeriodCode: "2026-08",
  } as const;
  const posted = historyItem({
    eventType: "financial_entry.posted",
    kind: "MONEY",
    subject: { entityType: "financial_entry", id: ENTRY_ID, number: "DLA-2026-00008" },
    amountMinor: 86_000,
    currency: "XAF",
    params: { direction: "EXPENSE", entryNumber: "DLA-2026-00008", categoryLabelFr: "Carburant", categoryLabelEn: "Fuel", status: "POSTED" },
  });
  const flat = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");

  it.each([
    ["en", "−86 000 FCFA", "86 000 FCFA", "Sali recorded an expense of 86 000 FCFA for fuel"],
    ["fr-CM", "−86 000 FCFA", "86 000 FCFA", "Sali a enregistré une dépense de 86 000 FCFA pour carburant"],
  ] as const)("%s: minus on Money, a sentence on History, unsigned on the entry's own panel", async (locale, signed, unsigned, sentence) => {
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08`, {
      role: "FINANCE",
      locale,
      entries: [entryRow({ ...fuel, assetShareMinor: 86_000 })],
    });
    await screen.findByText("DLA-2026-00008");
    expect(screen.getAllByText((_, element) => flat(element?.textContent) === signed && element?.children.length === 0)).toHaveLength(1);
    cleanup();
    await closeVehicle();

    await openVehicle(`/assets/${ASSET_ID}/history`, { role: "FINANCE", locale, history: [posted] });
    const story = await screen.findByTestId("history-story");
    expect(flat(story.textContent)).toContain(sentence);
    expect(flat(story.textContent)).not.toContain(signed);
    cleanup();
    await closeVehicle();

    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08&panel=entry:${ENTRY_ID}`, {
      role: "FINANCE",
      locale,
      entryDetails: [
        entryDetail({
          ...fuel,
          postings: entryDetail().postings.map((line) => ({ ...line, amountMinor: 86_000 })),
        }),
      ],
    });
    const panel = await screen.findByRole("dialog", { name: /Fuel|Carburant/ });
    expect(within(panel).getAllByText((_, element) => flat(element?.textContent) === unsigned && element?.children.length === 0).length).toBeGreaterThan(0);
    expect(within(panel).queryByText((_, element) => flat(element?.textContent) === signed)).toBeNull();
  });

  it("signs a reversal's split share on the ledger and keeps the whole entry unsigned", async () => {
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-08`, {
      role: "FINANCE",
      locale: "en",
      entries: [entryRow({ ...fuel, entryNumber: "DLA-2026-00009", amountMinor: -86_000, assetShareMinor: -43_000 })],
    });
    await screen.findByText("DLA-2026-00009");
    const exact = (text: string) => (_: string, element: Element | null) =>
      flat(element?.textContent) === text && element?.children.length === 0;
    expect(screen.getByText(exact("+43 000 FCFA"))).toBeTruthy();
    expect(screen.getByText(exact("of a 86 000 FCFA entry"))).toBeTruthy();
  });
});

describe("History", () => {
  const PERSON = "00000000-0000-4000-8000-000000000003";
  const reported = historyItem();
  const issued = historyItem({
    eventId: "00000000-0000-4000-8000-0000000000f4",
    eventType: "stock_movement.issued",
    kind: "STOCK",
    occurredAt: "2026-09-23T08:00:00.000Z",
    subject: { entityType: "stock_movement", id: "00000000-0000-4000-8000-0000000000f5", number: "DLA-2026-00031" },
    params: { itemName: "Filtre à huile", quantity: 2, unit: "PIECE", branchName: "Douala" },
    amountMinor: 9_200,
    currency: "XAF",
  });
  const released = historyItem({
    eventId: "00000000-0000-4000-8000-0000000000f1",
    eventType: "work_order.asset_released",
    occurredAt: "2026-09-23T09:00:00.000Z",
    subject: { entityType: "work_order", id: WORK_ORDER_ID, number: null },
    params: { description: "Brake pads", recordNumber: 3 },
    note: "Tested on the Bonabéri road",
  });
  const repair = vehicleStory(released, {
    id: `operational_issue:${ISSUE_ID}`,
    root: { entityType: "operational_issue", id: ISSUE_ID },
    params: { description: "Brake pressure warning", safetyCritical: true },
    state: "BACK_ON_ROAD",
    firstAt: reported.occurredAt,
    startedOn: reported.happenedOn,
    opening: reported,
    handledBy: { ...reported.actor, principalId: PERSON, displayName: "Hervé" },
    payers: [{ paidBy: "PERSON", name: "Hervé", settled: false }],
    lineCount: 3,
    spentMinor: 9_200,
    currency: "XAF",
  });
  const told = { stories: [repair], history: [released, issued, reported] };
  const plain = (element: Element | null | undefined) => (element?.textContent ?? "").replace(/\s/g, " ");

  it("tells a repair as one closed block with where it stands, what it cost and how long it took", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/history`, { role: "ADMIN", ...told });
    const block = await screen.findByTestId("history-story");
    const summary = within(block).getByRole("button");
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(plain(summary)).toContain("Brake pressure warning");
    expect(plain(summary)).toContain("Back on the road · Reported by Sali, repaired by Hervé · ");
    expect(plain(summary)).toContain("3 steps · started 22 September 2026");
    expect(plain(summary)).toContain("−9 200 FCFApaid by Hervé, to pay back");
    expect(screen.queryAllByTestId("history-line")).toHaveLength(0);
    // The steps are fetched only when somebody wants them.
    expect(requested(recorded, `/v1/assets/${ASSET_ID}/history`)).toHaveLength(0);
  });

  it("opens on its steps from the first to the last, each with who, what and when", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/history`, { role: "ADMIN", ...told });
    await userEvent.click(within(await screen.findByTestId("history-story")).getByRole("button"));
    const lines = await screen.findAllByTestId("history-line");
    expect(lines.map(plain)).toEqual([
      expect.stringContaining("Sali reported a problem: not safe to drive"),
      expect.stringContaining("Sali took 2 × Filtre à huile out of the Douala store"),
      expect.stringContaining("Sali put the truck back on the road"),
    ]);
    expect(plain(lines[1])).toContain("9 200 FCFA");
    expect(plain(lines[2])).toContain("Tested on the Bonabéri road");
    expect(plain(lines[2])).toContain("Work order WO-0003");
    expect(requested(recorded, `/v1/assets/${ASSET_ID}/history`)[0]?.searchParams.get("story")).toBe(repair.id);
  });

  it.each([
    ["posted only", { spentMinor: 9_200 }, "−9 200 FCFA", null],
    ["part to approve", { spentMinor: 9_200, spentToApproveMinor: 310_000 }, "−319 200 FCFA", "of which 310 000 FCFA to approve"],
    ["all to approve", { spentMinor: null, spentToApproveMinor: 310_000 }, "−310 000 FCFA", "To approve"],
    ["rejected", { spentMinor: null }, null, null],
    ["cancelled", { spentMinor: 0 }, null, null],
  ])("says what a story cost and what of it waits: %s", async (_, money, total, waits) => {
    await openVehicle(`/assets/${ASSET_ID}/history`, { role: "ADMIN", ...told, stories: [{ ...repair, ...money }] });
    const summary = plain(within(await screen.findByTestId("history-story")).getByRole("button"));
    if (total === null) expect(summary).not.toMatch(/FCFA|paid by/);
    else expect(summary).toContain(total + (waits ?? ""));
    if (waits === null) expect(summary).not.toMatch(/to approve/i);
  });

  it("says once that a story waits when its state says it for all the money", async () => {
    const waiting = { ...repair, state: "WAITS_APPROVAL" as const, spentToApproveMinor: 310_000 };
    const summary = async () => plain(within(await screen.findByTestId("history-story")).getByRole("button"));
    await openVehicle(`/assets/${ASSET_ID}/history`, { role: "ADMIN", ...told, stories: [{ ...waiting, spentMinor: null }] });
    expect((await summary()).match(/to approve/gi)).toEqual(["To approve"]);
    cleanup();
    await openVehicle(`/assets/${ASSET_ID}/history`, { role: "ADMIN", ...told, stories: [waiting] });
    expect(await summary()).toContain("of which 310 000 FCFA to approve");
  });

  it("shows a story without its money when the server sends none", async () => {
    await openVehicle(`/assets/${ASSET_ID}/history`, {
      role: "TECHNICIAN",
      stories: [{ ...repair, spentMinor: null, currency: null }],
      history: [released, { ...issued, amountMinor: null, currency: null }, reported],
    });
    const block = await screen.findByTestId("history-story");
    await userEvent.click(within(block).getByRole("button"));
    expect(plain((await screen.findAllByTestId("history-line"))[1])).toContain("2 × Filtre à huile");
    expect(plain(block)).not.toMatch(/FCFA/);
  });

  it("says so when a story has more steps than were loaded", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/history`, { role: "ADMIN", ...told, historyNextCursor: "older" });
    await userEvent.click(within(await screen.findByTestId("history-story")).getByRole("button"));
    await userEvent.click(await screen.findByRole("button", { name: "Show earlier steps" }));
    await waitFor(() =>
      expect(requested(recorded, `/v1/assets/${ASSET_ID}/history`).some((url) => url.searchParams.get("cursor") === "older")).toBe(true),
    );
  });

  it("files a story under the day it happened and says quietly when it was recorded", async () => {
    const fuel = historyItem({
      eventType: "financial_entry.posted",
      kind: "MONEY",
      occurredAt: "2026-12-25T20:00:00.000Z",
      happenedOn: "2026-07-21",
      happenedAt: null,
      recordedOn: "2026-12-25",
      subject: { entityType: "financial_entry", id: ENTRY_ID, number: "DLA-2026-00008" },
      amountMinor: 1_180_000,
      currency: "XAF",
      params: { direction: "EXPENSE", categoryLabelFr: "Carburant", categoryLabelEn: "Fuel", status: "POSTED" },
    });
    await openVehicle(`/assets/${ASSET_ID}/history`, { role: "ADMIN", history: [fuel] });
    const block = await screen.findByTestId("history-story");
    expect(screen.getByRole("heading", { name: "21 July 2026" })).toBeTruthy();
    expect(plain(block)).toContain("Sali recorded an expense of 1 180 000 FCFA for fuel");
    expect(plain(block)).toContain("recorded 25 December 2026");
    expect(plain(block)).not.toMatch(/\d\d:\d\d/);
    // Its number opens the entry, so it is a button and says so.
    expect(within(block).getByRole("button", { name: "Open DLA-2026-00008" })).toBeTruthy();
  });

  it.each([
    ["to approve", "WAITS_APPROVAL", null, "Sali asked for 450 000 FCFA for repairs · to approve"],
    ["refused", "REFUSED", "Nadège", "Sali asked for 450 000 FCFA for repairsRejected by Nadège · "],
  ] as const)("tells an expense %s in one sentence with its amount and where it stands", async (_, state, by, words) => {
    const asked = historyItem({
      eventType: "financial_entry.submitted",
      kind: "MONEY",
      subject: { entityType: "financial_entry", id: ENTRY_ID, number: "DLA-2026-00017" },
      amountMinor: 450_000,
      currency: "XAF",
      params: { direction: "EXPENSE", categoryLabelFr: "Réparations", categoryLabelEn: "Repairs", status: "SUBMITTED" },
    });
    await openVehicle(`/assets/${ASSET_ID}/history`, {
      role: "ADMIN",
      stories: [
        vehicleStory(asked, {
          state,
          lineCount: by === null ? 1 : 2,
          handledBy: by === null ? null : { ...asked.actor, displayName: by },
          spentToApproveMinor: state === "WAITS_APPROVAL" ? 450_000 : null,
        }),
      ],
    });
    const summary = plain(await screen.findByTestId("history-story"));
    expect(summary).toContain(words);
    expect(summary.match(/450 000/g)).toHaveLength(1);
    expect(summary.match(/to approve/gi) ?? []).toHaveLength(state === "WAITS_APPROVAL" ? 1 : 0);
  });

  it.each([
    ["DRIVER", true],
    ["TECHNICIAN", true],
    ["CASHIER", false],
    ["ADMIN", false],
  ] as const)("tells %s that some expenses are not shown to them: %s", async (role, hidden) => {
    await openVehicle(`/assets/${ASSET_ID}/history`, { role, ...told });
    await screen.findByTestId("history-story");
    expect(screen.queryByText("Your role doesn't see all the expenses of this truck.") !== null).toBe(hidden);
  });

  it("shows a single event as its own line, with nothing to open", async () => {
    await openVehicle(`/assets/${ASSET_ID}/history`, {
      role: "ADMIN",
      history: [historyItem({ eventType: "widget.frobnicated", kind: "LIFECYCLE", subject: { entityType: "asset", id: ASSET_ID, number: null }, params: {} })],
    });
    const block = await screen.findByTestId("history-story");
    expect(plain(block)).toContain("Sali made another change");
    expect(within(block).queryByRole("button")).toBeNull();
  });

  it("filters by kind and person through the URL and loads more with the cursor", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/history?kind=MAINTENANCE`, {
      role: "ADMIN",
      ...told,
      storiesNextCursor: "next-page",
      historyPeople: [{ principalId: PERSON, displayName: "Sali" }],
    });
    const user = userEvent.setup();
    const asked = () => requested(recorded, `/v1/assets/${ASSET_ID}/stories`);
    await screen.findByTestId("history-story");
    expect(asked().some((url) => url.searchParams.get("kind") === "MAINTENANCE")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(asked().some((url) => url.searchParams.get("cursor") === "next-page")).toBe(true));

    await openSelect(user, screen.getByRole("combobox", { name: "Type" }));
    await user.click(await screen.findByRole("option", { name: "Money" }));
    await waitFor(() => expect(recorded.history.location.search).toContain("kind=MONEY"));
    await openSelect(user, screen.getByRole("combobox", { name: "Person" }));
    await user.click(await screen.findByRole("option", { name: "Sali" }));
    await waitFor(() => expect(asked().some((url) => url.searchParams.get("person") === PERSON)).toBe(true));
    expect(recorded.history.location.search).toContain("kind=MONEY");
  });

  it.each([
    ["DRIVER", { Money: true, "Parts from stock": false, Documents: true }],
    ["TECHNICIAN", { Money: false, "Parts from stock": true, Documents: true }],
    ["CASHIER", { Money: true, "Parts from stock": false, Documents: false }],
    ["FINANCE", { Money: true, "Parts from stock": true, Documents: true }],
  ] as const)("offers %s only the kinds it may read", async (role, expected) => {
    await openVehicle(`/assets/${ASSET_ID}/history`, { role, modules: [...ALL_MODULES, "INVENTORY"], ...told });
    await screen.findByTestId("history-story");
    await openSelect(userEvent.setup(), screen.getByRole("combobox", { name: "Type" }));
    const kinds = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(Object.fromEntries(Object.keys(expected).map((kind) => [kind, kinds.includes(kind)]))).toEqual(expected);
  });

  it("says a filter matched nothing, and keeps the filters to undo it", async () => {
    await openVehicle(`/assets/${ASSET_ID}/history?kind=TRIPS`, { role: "ADMIN", stories: [] });
    expect(await screen.findByText("Nothing matches these filters.")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Type" })).toBeTruthy();
  });

  it("offers no filters on a vehicle with no history yet", async () => {
    await openVehicle(`/assets/${ASSET_ID}/history`, { role: "ADMIN", stories: [] });
    expect(await screen.findByText(i18n.t("vehicle.history.empty"))).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Type" })).toBeNull();
  });

  // A phone wraps "Leg recorded on trip DLA-2026-" / "00003" at the hyphen
  // unless the number is its own unbreakable run (#430).
  const recordNumbers = (root: HTMLElement) =>
    [...root.querySelectorAll("[data-record-number]")]
      .filter((node) => node.classList.contains("whitespace-nowrap"))
      .map((node) => node.textContent);

  it.each(["en", "fr-CM"] as const)("%s: keeps trip numbers in event titles on one line (#430)", async (locale) => {
    await openVehicle(`/assets/${ASSET_ID}/history?kind=TRIPS`, {
      role: "ADMIN",
      locale,
      history: [
        historyItem({
          eventId: "00000000-0000-4000-8000-0000000000e1",
          eventType: "movement_leg.recorded",
          kind: "TRIPS",
          subject: { entityType: "movement_leg", id: "00000000-0000-4000-8000-0000000000e2", number: "DLA-2026-00003" },
          params: {},
        }),
        historyItem({
          eventId: "00000000-0000-4000-8000-0000000000e3",
          eventType: "activity.created",
          kind: "TRIPS",
          subject: { entityType: "activity", id: "00000000-0000-4000-8000-0000000000e4", number: "DLA-2026-00004" },
          params: {},
        }),
      ],
    });
    const list = (await screen.findAllByTestId("history-story"))[0]?.closest("ol");
    if (list === null || list === undefined) throw new Error("no history list");
    expect(recordNumbers(list)).toEqual(["DLA-2026-00003", "DLA-2026-00004"]);
  });

  it("keeps the trip number on one line in a Money row's trip link (#430)", async () => {
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-09`, {
      role: "FINANCE",
      entries: [
        entryRow({
          status: "POSTED",
          assetLinks: {
            activityId: "00000000-0000-4000-8000-0000000000e4",
            activityNumber: "DLA-2026-00004",
            workOrderId: null,
            workOrderNumber: null,
          },
        }),
      ],
    });
    const link = await screen.findByRole("button", { name: "for trip DLA-2026-00004" });
    expect(recordNumbers(link)).toEqual(["DLA-2026-00004"]);
  });

  it("names a Money row's work order by its number, kept on one line (#608)", async () => {
    await openVehicle(`/assets/${ASSET_ID}/money?period=2026-09`, {
      role: "FINANCE",
      entries: [entryRow({ status: "POSTED" })],
    });
    const link = await screen.findByRole("button", { name: "for work order WO-0007" });
    expect(recordNumbers(link)).toEqual(["WO-0007"]);
  });
});

describe("Maintenance and Trips", () => {
  it("lists work in progress and unplanned problems, with the role's step marked", async () => {
    await openVehicle(`/assets/${ASSET_ID}/maintenance`, {
      role: "TECHNICIAN",
      workOrders: [workOrderRow("APPROVED", { takenBy: actor(ME_ID, "Sali") })],
      issues: [
        issueRow({ workOrders: [{ id: workOrderRow("APPROVED").id, number: WORK_ORDER_NUMBER, status: "APPROVED", sentBack: false, completedBy: null }] }),
        issueRow({ id: "00000000-0000-4000-8000-00000000c009", description: "Rear mudguard cracked", safetyCritical: false, category: "BODYWORK" }),
      ],
    });
    expect(await screen.findByText("Brake repair: replace pads and air valve")).toBeTruthy();
    expect(screen.getByText("Next step is yours")).toBeTruthy();
    expect(screen.getByText("Rear mudguard cracked")).toBeTruthy();
    // The problem already in a work order is not "new".
    expect(screen.queryByText("Brake pressure warning on the Kekem descent")).toBeNull();
    expect(await screen.findByText("Bodywork")).toBeTruthy();
    // Each row reads by its number (#608).
    const orderRow = screen.getByText("Brake repair: replace pads and air valve").closest("li")!;
    expect(within(orderRow).getByText("WO-0007")).toBeTruthy();
    expect(orderRow.textContent).toContain("from problem PRB-0003");
    expect(within(screen.getByText("Rear mudguard cracked").closest("li")!).getByText("PRB-0003")).toBeTruthy();
  });

  it("names whoever is on a repair, as Maintenance does, not the first of the role", async () => {
    await openVehicle(`/assets/${ASSET_ID}/maintenance`, {
      role: "ADMIN",
      workOrders: [workOrderRow("APPROVED")],
      nextSteps: [{ kind: "REPAIR", people: [{ name: "Paul E.", role: "TECHNICIAN", isYou: false }], others: 0 }],
    });
    const row = (await screen.findByText("Brake repair: replace pads and air valve")).closest("li")!;
    expect(await within(row).findByText("Hervé is on the repair.")).toBeTruthy();
    expect(within(row).queryByText(/Paul E\./)).toBeNull();
  });

  it("names who should repair to a manager who could also finish it, while nobody is on it", async () => {
    await openVehicle(`/assets/${ASSET_ID}/maintenance`, {
      role: "ADMIN",
      workOrders: [workOrderRow("APPROVED", { issue: { ...workOrderRow("APPROVED").issue!, taken: false } })],
      nextSteps: [{ kind: "REPAIR", people: [{ name: "Hervé K.", role: "TECHNICIAN", isYou: false }], others: 0 }],
    });
    const row = (await screen.findByText("Brake repair: replace pads and air valve")).closest("li")!;
    expect(await within(row).findByText("Hervé K. (Technician) repairs it next.")).toBeTruthy();
    expect(within(row).queryByText("Next step is yours")).toBeNull();
  });

  it("lists a driver's work orders without an amount or a missing estimate (#390)", async () => {
    await openVehicle(`/assets/${ASSET_ID}/maintenance`, {
      role: "DRIVER",
      workOrders: [workOrderRow("APPROVED", { expectedCostMinor: null })],
    });
    const title = await screen.findByText("Brake repair: replace pads and air valve");
    const item = within(title.closest("li")!);
    expect(item.queryByText("No estimate")).toBeNull();
    expect(item.queryByText(/planned/)).toBeNull();
  });

  it("keeps the estimate but shows no actual cost or cost lines while FINANCE is off (#640)", async () => {
    // What the API sends with FINANCE off: the estimate, and no Finance figure.
    const hidden = { actualCostMinor: null, declaredCostMinor: null, costToCome: null };
    await openVehicle(`/assets/${ASSET_ID}/maintenance?panel=work_order:${WORK_ORDER_ID}`, {
      role: "DIRECTOR",
      modules: ALL_MODULES.filter((code) => code !== "FINANCE"),
      workOrders: [workOrderRow("APPROVED", hidden)],
      workOrderDetails: [
        workOrderDetail("APPROVED", { ...hidden, costLines: null, pendingCostLines: null, otherBranchesCostMinor: null }),
      ],
    });
    const dialog = await screen.findByRole("dialog", { name: "Brake repair: replace pads and air valve" });
    expect(within(dialog).getByText("Expected cost")).toBeTruthy();
    expect(within(dialog).queryByText("Actual cost")).toBeNull();
    expect(within(dialog).queryByRole("heading", { name: "Costs" })).toBeNull();
    const item = within(screen.getAllByText("Brake repair: replace pads and air valve").find((el) => el.closest("li"))!.closest("li")!);
    expect(item.getByText(/planned/)).toBeTruthy();
  });

  it("says Money is not included when FINANCE is off, without reading the books", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/money`, {
      role: "DIRECTOR",
      modules: ALL_MODULES.filter((code) => code !== "FINANCE"),
    });
    expect(await screen.findByText("This module is not enabled for your company.")).toBeTruthy();
    expect(
      recorded.requests.some(({ url }) => url.pathname.startsWith("/v1/finance") || url.pathname.endsWith("/finance")),
    ).toBe(false);
  });

  it("says what a closed order's cost is instead of inventing a zero (#131)", async () => {
    const done = (id: string, description: string, overrides: Parameters<typeof workOrderRow>[1]) =>
      workOrderRow("COMPLETED", {
        id,
        description,
        issue: null,
        completedAt: "2026-09-30T10:00:00.000Z",
        ...overrides,
      });
    await openVehicle(`/assets/${ASSET_ID}/maintenance`, {
      role: "TECHNICIAN",
      workOrders: [
        done("00000000-0000-4000-8000-00000000d101", "Weld the rear mudguard bracket", {
          costOutcome: "INVOICE_PENDING",
          actualCostMinor: 0,
          costToCome: { reason: "INVOICE_PENDING", awaitingApproval: false },
        }),
        done("00000000-0000-4000-8000-00000000d102", "Replace the right rear tyre valve", {
          costOutcome: "NO_COST",
          actualCostMinor: 0,
        }),
        done("00000000-0000-4000-8000-00000000d103", "Recharge the A/C", {
          costOutcome: "LINES",
          actualCostMinor: 55_000,
        }),
      ],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Done/ }));
    const row = (description: string) => {
      const item = screen.getByText(description).closest("li");
      if (item === null) throw new Error(`no row for ${description}`);
      return within(item);
    };
    expect(row("Weld the rear mudguard bracket").getByText("Invoice not received yet")).toBeTruthy();
    // The invoice is still to come (#82); the other two closed with their cost settled.
    expect(row("Weld the rear mudguard bracket").getByText("Cost to come")).toBeTruthy();
    expect(screen.getAllByText("Cost to come")).toHaveLength(1);
    expect(row("Replace the right rear tyre valve").getByText("No cost")).toBeTruthy();
    expect(row("Recharge the A/C").getByText(/55 000/)).toBeTruthy();
    expect(screen.queryByText(/FCFA\s0$/)).toBeNull();
  });

  it("shows a refused order's status and the start of its reason on its row (#746)", async () => {
    await openVehicle(`/assets/${ASSET_ID}/maintenance`, {
      role: "ADMIN",
      workOrders: [
        workOrderRow("REJECTED", {
          issue: null,
          rejectedAt: "2026-09-23T09:00:00.000Z",
          rejectReason: "Quote too high, ask a second garage",
        }),
      ],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Done/ }));
    const item = screen.getByText("Brake repair: replace pads and air valve").closest("li");
    if (item === null) throw new Error("no row for the refused order");
    expect(within(item).getByText("Rejected")).toBeTruthy();
    expect(within(item).getByText("Quote too high, ask a second garage")).toBeTruthy();
  });

  it("gives each trip one state and shows its start and end as times (#94)", async () => {
    await openVehicle(`/assets/${ASSET_ID}/trips`, {
      role: "ADMIN",
      trips: [
        tripRow(),
        tripRow({
          id: "00000000-0000-4000-8000-0000000000b8",
          activityNumber: "DLA-2026-00001",
          status: "CLOSED",
          completeness: "COMPLETE",
          endedAt: "2026-07-15T17:20:00.000Z",
          destinationName: "Garoua",
        }),
      ],
    });
    const open = (await screen.findByText("Douala → Yaoundé")).closest("li");
    const closed = screen.getByText("Douala → Garoua").closest("li");
    if (!(open instanceof HTMLElement) || !(closed instanceof HTMLElement)) throw new Error("no trip rows");

    expect(within(open).getByText("In progress")).toBeTruthy();
    expect(within(open).getByText("Ended: Not recorded")).toBeTruthy();
    expect(within(open).queryByText(/still open/i)).toBeNull();

    expect(within(closed).getByText("Closed")).toBeTruthy();
    expect(within(closed).getByText(/^Ended: \d/)).toBeTruthy();
    expect(within(closed).queryByText("In progress")).toBeNull();
  });

  it("starts a trip on the sheet with this vehicle", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}/trips`, { role: "DRIVER", trips: [tripRow()] });
    const user = userEvent.setup();
    expect(await screen.findByText("Douala → Yaoundé")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Record a trip" }));
    await waitFor(() => expect(recorded.history.location.pathname).toBe("/activities/record"));
    expect(recorded.history.location.search).toContain(`assetId=${ASSET_ID}`);
    await act(async () => {});
  });
});


// #662: the truck shares the record header of the money entry and the trip.
describe("the truck's record header", () => {
  it("titles the page with the code and the plate, and leaves the status to the sentence under it", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "ADMIN" });
    const header = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="record-header"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(within(header).getByRole("heading", { level: 1 }).textContent).toContain("VH003");
    expect(within(header).queryByText("Available")).toBeNull();
    expect(screen.getByText("Available.")).toBeTruthy();
    expect(header.querySelector('[data-slot="record-facts"]')?.textContent).toContain("LT 482 AB");
    const filled = within(header)
      .queryAllByRole("button")
      .filter((button) => /(^|\s)bg-primary(\s|$)/.test(button.className));
    expect(filled.length).toBeLessThanOrEqual(1);
  });
});
