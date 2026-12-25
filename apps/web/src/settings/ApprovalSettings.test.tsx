// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApprovalThresholdsResponse } from "@routiq/contracts";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { ApprovalSettings } from "./ApprovalSettings.js";

const mocks = vi.hoisted(() => ({
  useApprovalThresholds: vi.fn(),
  notifyCommandSuccess: vi.fn(),
  enabledModules: [] as string[],
}));
vi.mock("../auth/me.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/me.js")>()),
  useMeContext: () => ({ enabledModules: mocks.enabledModules }),
}));
vi.mock("./useApprovalThresholds.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useApprovalThresholds.js")>()),
  useApprovalThresholds: mocks.useApprovalThresholds,
}));
vi.mock("../lib/notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/notify.js")>()),
  notifyCommandSuccess: mocks.notifyCommandSuccess,
}));

const chain = (finance: "FINANCE_APPROVES" | "FINANCE_PEER_APPROVES") => [
  { upToMinor: 100_000, outcome: "POSTS_DIRECTLY" as const },
  { upToMinor: 1_000_000, outcome: finance },
  { upToMinor: null, outcome: "DIRECTION_APPROVES" as const },
];

const thresholds: ApprovalThresholdsResponse = {
  currency: "XAF",
  version: 12,
  recordingThresholdMinor: 100_000,
  financeCeilingMinor: 1_000_000,
  workOrderThresholdMinor: 100_000,
  roles: [
    {
      role: "DIRECTOR",
      chains: [{ commandType: "record-expense", steps: [{ upToMinor: null, outcome: "POSTS_DIRECTLY" }] }],
    },
    { role: "ADMIN", chains: [{ commandType: "record-expense", steps: chain("FINANCE_APPROVES") }] },
    { role: "FINANCE", chains: [{ commandType: "record-expense", steps: chain("FINANCE_PEER_APPROVES") }] },
  ],
  overrides: [],
  affectedRoles: ["ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"],
  lastChange: { changedAt: "2026-10-05T09:00:00.000Z", changedBy: "Emilienne Mbarga" },
};

function recordingClient(result: SubmitResult) {
  const seen: unknown[] = [];
  const client: CommandClient = {
    submit: async (submission) => {
      seen.push(submission);
      return result;
    },
  };
  return { client, seen };
}

const saved: SubmitResult = {
  ok: true,
  outcome: { commandId: "c1", recordId: "r1", rowVersion: 2, warnings: [], idempotentReplay: false },
};

function renderSettings(client: CommandClient) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ApprovalSettings client={client} />
    </QueryClientProvider>,
  );
}

function plain(text: string | null | undefined) {
  return (text ?? "").replace(/\s/g, " ");
}

async function openForm() {
  await userEvent.click(screen.getByRole("button", { name: "Change approval amounts" }));
  return screen.getByRole("dialog");
}

async function retype(field: HTMLElement, value: string) {
  await userEvent.clear(field);
  await userEvent.type(field, value);
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.enabledModules = ["FINANCE", "MAINTENANCE"];
  mocks.useApprovalThresholds.mockReturnValue({ data: thresholds, isPending: false, isError: false });
});

afterEach(cleanup);

describe("ApprovalSettings (#354)", () => {
  const lines = (list: HTMLElement) =>
    within(list).getAllByRole("listitem").map((item) => plain(item.textContent));

  it("states each rule once in plain words, then only what departs from it", () => {
    renderSettings(recordingClient(saved).client);

    expect(lines(screen.getByRole("list", { name: "Expenses and revenue" }))).toEqual([
      "Up to 100 000 FCFA: counts at once",
      "Up to 1 000 000 FCFA: Finance approves",
      "Above 1 000 000 FCFA: the Director approves",
    ]);
    expect(lines(screen.getByRole("list", { name: "Work orders" }))).toEqual([
      "Up to 100 000 FCFA: nobody has to approve it",
      "Above 100 000 FCFA: an Administrator or the Director approves",
    ]);
    // The Administrator meets the company's own rule, so the screen does not say it again.
    expect(lines(screen.getByRole("list", { name: "Exceptions" }))).toEqual([
      "Nobody approves their own entry or work order.",
      "Director: never waits, for an entry or a work order",
      "Finance: another Finance member or the Director approves",
    ]);
    expect(screen.getByText("Emilienne Mbarga changed them on 5 October 2026.")).toBeTruthy();
    expect(screen.queryByText("Purchase orders")).toBeNull();
  });

  it("says who approves a purchase order where the company buys through orders", () => {
    mocks.enabledModules = ["FINANCE", "INVENTORY", "PURCHASING"];
    renderSettings(recordingClient(saved).client);

    expect(screen.getByRole("heading", { name: "Purchase orders" }).nextElementSibling?.textContent).toBe(
      "At any amount, an Administrator or the Director approves. Only the Director may approve their own order.",
    );
  });

  it("lists a branch's own amount and a role with its own chain among the exceptions", () => {
    mocks.useApprovalThresholds.mockReturnValue({
      data: {
        ...thresholds,
        roles: [
          {
            role: "TECHNICIAN",
            chains: [
              {
                commandType: "record-expense",
                steps: [
                  { upToMinor: 20_000, outcome: "POSTS_DIRECTLY" },
                  { upToMinor: null, outcome: "DIRECTION_APPROVES" },
                ],
              },
            ],
          },
        ],
        overrides: [
          {
            commandType: "create-work-order",
            branchName: "Douala",
            categoryCode: null,
            amountMinMinor: null,
            amountMaxMinor: 50_000,
            requiredRole: "TECHNICIAN",
          },
        ],
      },
      isPending: false,
      isError: false,
    });
    renderSettings(recordingClient(saved).client);

    expect(lines(screen.getByRole("list", { name: "Exceptions" }))).toEqual([
      "Nobody approves their own entry or work order.",
      "Technician: Up to 20 000 FCFA: counts at once · Above 20 000 FCFA: the Director approves",
      "Work orders, Douala: Technician up to 50 000 FCFA",
    ]);
  });

  it("neither shows nor asks for a work-order limit the company does not have", async () => {
    mocks.useApprovalThresholds.mockReturnValue({
      data: { ...thresholds, workOrderThresholdMinor: null },
      isPending: false,
      isError: false,
    });
    const { client, seen } = recordingClient(saved);
    renderSettings(client);
    expect(screen.queryByRole("list", { name: "Work orders" })).toBeNull();

    const form = await openForm();
    expect(within(form).queryByLabelText("Work orders need nobody up to")).toBeNull();
    await retype(within(form).getByLabelText("Counts at once up to"), "150000");
    await userEvent.click(within(form).getByRole("button", { name: "Save amounts" }));
    expect(seen).toMatchObject([
      { version: 3, payload: { recordingThresholdMinor: 150_000, financeCeilingMinor: 1_000_000 } },
    ]);
    expect(seen[0]).not.toHaveProperty("payload.workOrderThresholdMinor");
  });

  describe("with the Finance module off", () => {
    const withoutMoney: ApprovalThresholdsResponse = { ...thresholds, roles: [], affectedRoles: [], lastChange: null };

    beforeEach(() => {
      mocks.enabledModules = ["MAINTENANCE"];
      mocks.useApprovalThresholds.mockReturnValue({ data: withoutMoney, isPending: false, isError: false });
    });

    it("shows and changes the work-order limit, and says nothing of money entries", async () => {
      const { client, seen } = recordingClient(saved);
      renderSettings(client);
      expect(screen.queryByText("Expenses and revenue")).toBeNull();
      expect(lines(screen.getByRole("list", { name: "Work orders" }))).toEqual([
        "Up to 100 000 FCFA: nobody has to approve it",
        "Above 100 000 FCFA: an Administrator or the Director approves",
      ]);
      expect(lines(screen.getByRole("list", { name: "Exceptions" }))).toEqual([
        "Nobody approves their own work order.",
        "Director: work orders never wait",
      ]);

      const form = await openForm();
      expect(within(form).getAllByRole("textbox")).toHaveLength(1);
      await retype(within(form).getByLabelText("Work orders need nobody up to"), "250000");
      await userEvent.click(within(form).getByRole("button", { name: "Save amounts" }));
      expect(seen).toMatchObject([
        {
          version: 3,
          payload: {
            recordingThresholdMinor: 100_000,
            financeCeilingMinor: 1_000_000,
            workOrderThresholdMinor: 250_000,
          },
        },
      ]);
    });

    it("offers no change when the company has no amount to set", () => {
      mocks.enabledModules = ["PURCHASING"];
      mocks.useApprovalThresholds.mockReturnValue({
        data: { ...withoutMoney, workOrderThresholdMinor: null },
        isPending: false,
        isError: false,
      });
      const { unmount } = renderSettings(recordingClient(saved).client);
      expect(screen.queryByRole("button", { name: "Change approval amounts" })).toBeNull();
      expect(screen.getByRole("heading", { name: "Purchase orders" })).toBeTruthy();
      expect(screen.queryByText("This company has no approval amount to set.")).toBeNull();
      unmount();

      mocks.enabledModules = [];
      renderSettings(recordingClient(saved).client);
      expect(screen.getByText("This company has no approval amount to set.")).toBeTruthy();
    });
  });

  it("moves the work-order limit alone, and announces it to nobody", async () => {
    const { client, seen } = recordingClient(saved);
    renderSettings(client);
    const form = await openForm();

    await retype(within(form).getByLabelText("Work orders need nobody up to"), "250000");
    expect(lines(within(form).getByRole("list", { name: "Work orders" }))).toEqual([
      "Up to 250 000 FCFA: nobody has to approve it",
      "Above 250 000 FCFA: an Administrator or the Director approves",
    ]);
    expect(within(form).queryByText(/will see the new rules/)).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: "Save amounts" }));

    expect(seen).toMatchObject([
      {
        version: 3,
        payload: {
          recordingThresholdMinor: 100_000,
          financeCeilingMinor: 1_000_000,
          workOrderThresholdMinor: 250_000,
        },
      },
    ]);
  });

  it("sends the money bands through update-approval-threshold v3, against the bands it read", async () => {
    const { client, seen } = recordingClient(saved);
    renderSettings(client);
    const form = await openForm();

    await retype(within(form).getByLabelText("Counts at once up to"), "150000");
    await retype(within(form).getByLabelText("Finance approves up to"), "2000000");
    await userEvent.click(within(form).getByRole("button", { name: "Save amounts" }));

    expect(seen).toMatchObject([
      {
        name: "update-approval-threshold",
        version: 3,
        envelope: { expectedVersion: 12 },
        payload: { recordingThresholdMinor: 150_000, financeCeilingMinor: 2_000_000 },
      },
    ]);
    expect(mocks.notifyCommandSuccess).toHaveBeenCalledWith("settings", "thresholdsSaved", []);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("tells Direction, before saving, who will see the new rules", async () => {
    renderSettings(recordingClient(saved).client);
    const form = await openForm();
    await retype(within(form).getByLabelText("Counts at once up to"), "150000");
    expect(
      within(form).getByText(
        "Administrator, Finance, Cashier, Technician, and Driver members will see the new rules on their next screen.",
      ),
    ).toBeTruthy();
  });

  it("sends nothing while neither band has changed", async () => {
    const { client, seen } = recordingClient(saved);
    renderSettings(client);
    const form = await openForm();

    const submit = within(form).getByRole("button", { name: "Save amounts" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(submit);
    expect(seen).toEqual([]);
  });

  it("keeps the recording threshold below the Finance ceiling, and sends nothing until it is", async () => {
    const { client, seen } = recordingClient(saved);
    renderSettings(client);
    const form = await openForm();

    await retype(within(form).getByLabelText("Counts at once up to"), "1000000");
    await userEvent.click(within(form).getByRole("button", { name: "Save amounts" }));

    expect(
      within(form).getByText("Keep this below the amount Finance approves up to."),
    ).toBeTruthy();
    expect(seen).toEqual([]);
  });

  it("refuses a fraction of a franc: XAF has no decimals", async () => {
    const { client, seen } = recordingClient(saved);
    renderSettings(client);
    const form = await openForm();

    await retype(within(form).getByLabelText("Counts at once up to"), "150000.5");
    await userEvent.click(within(form).getByRole("button", { name: "Save amounts" }));

    expect(seen).toEqual([]);
  });

  it("answers a refusal from the server with its translated code", async () => {
    renderSettings(
      recordingClient({ ok: false, code: "RECORDING_THRESHOLD_NOT_BELOW_CEILING" }).client,
    );
    const form = await openForm();
    await retype(within(form).getByLabelText("Counts at once up to"), "150000");
    await userEvent.click(within(form).getByRole("button", { name: "Save amounts" }));

    expect(
      within(form).getByText(
        "The amount that counts at once must stay below the amount Finance approves up to.",
      ),
    ).toBeTruthy();
  });
});
