// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { TransferOrderForm } from "./TransferOrderForm.js";

const FILTER_ID = "11111111-1111-4111-8111-111111111111";
const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/);
const sessionIdentity = { username: "herve", workspaceSlug: "sotrafret" };

const technician: MeContext = {
  workspaceId: "11111111-1111-4111-8111-111111111119",
  principalId: "22222222-2222-4222-8222-222222222222",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  role: "TECHNICIAN",
  branchScope: "ALL",
  enabledModules: ["CORE", "ASSETS", "FINANCE", "INVENTORY"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Hervé Nkoulou",
  workspaceName: "Sotrafret",
};
const items = [
  { id: FILTER_ID, name: "Filtre à huile", unit: "PIECE", category: null, minimumQuantity: null, active: true, rowVersion: 1 },
];
const branches = [
  { code: "DLA", name: "Douala", held: true },
  { code: "YDE", name: "Yaoundé", held: true },
];
/** What each store can give, by branch code; a branch left out does not answer. */
let available: Record<string, number>;

beforeEach(() => {
  available = { DLA: 25 };
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const { pathname, searchParams } = new URL(input, "http://test");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (pathname === "/v1/inventory-items") return json({ items, nextCursor: null });
      const units = available[searchParams.get("sourceBranchCode") ?? ""];
      if (pathname === "/v1/transfer-orders/availability" && units !== undefined) return json({ available: units });
      return new Response("{}", { status: 503 });
    }),
  );
});
afterEach(() => {
  sessionStore.logout(sessionIdentity);
  vi.unstubAllGlobals();
});

const end = (name: "From" | "To", branch: string) =>
  within(screen.getByRole("group", { name: new RegExp(`^${name}`) })).findByRole<HTMLInputElement>("radio", { name: branch });

async function pickFilter(user: UserEvent) {
  await user.type(screen.getByRole("combobox", { name: /^Item/ }), "Fil");
  await user.click(await screen.findByRole("option", { name: /Filtre à huile/ }));
}

async function fill(user: UserEvent) {
  await user.click(await end("From", "Douala"));
  // With one branch left, the sender names the receiver.
  await waitFor(() => expect(screen.getByRole("group", { name: "To" }).textContent).toBe("ToYaoundé"));
  await pickFilter(user);
  await user.type(screen.getByLabelText("Quantity"), "10");
}

describeCommandForm("TransferOrderForm", {
  command: "submit-transfer-order",
  render: ({ client, onDismiss }) => (
    <MeCtx.Provider value={technician}>
      <TransferOrderForm branches={branches} client={client} onDismiss={onDismiss} />
    </MeCtx.Provider>
  ),
  opened: () => expect(document.querySelectorAll("[data-slot=transfer-line]")).toHaveLength(1),
  fill,
  payload: {
    transferId: uuid,
    sourceBranchCode: "DLA",
    destinationBranchCode: "YDE",
    lines: [{ lineKey: uuid, itemId: FILTER_ID, quantity: 10 }],
  },
});

describe("TransferOrderForm", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  function open(shown: Parameters<typeof TransferOrderForm>[0]["branches"], client = fakeClient()) {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MeCtx.Provider value={technician}>
          <TransferOrderForm branches={shown} client={client} onDismiss={vi.fn()} />
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
    return { client, user: userEvent.setup() };
  }
  const offered = (name: "From" | "To") =>
    within(screen.getByRole("group", { name: new RegExp(`^${name}`) }))
      .getAllByRole<HTMLInputElement>("radio")
      .map((radio) => `${radio.value}${radio.checked ? " chosen" : ""}`);
  const send = (user: UserEvent) => user.click(screen.getByRole("button", { name: "Send for approval" }));

  it("offers another branch's stock only to the branches the viewer holds", async () => {
    const { user } = open([
      { code: "BAF", name: "Bafoussam", held: false },
      { code: "DLA", name: "Douala", held: false },
      { code: "YDE", name: "Yaoundé", held: true },
    ]);
    await user.click(await end("From", "Yaoundé"));
    expect(offered("To")).toEqual(["BAF", "DLA"]);
    await user.click(await end("To", "Bafoussam"));
    expect(offered("From")).toEqual(["BAF", "DLA", "YDE chosen"]);

    // Bafoussam is not theirs either, so it cannot stay the other end.
    await user.click(await end("From", "Douala"));
    await waitFor(() => expect(within(screen.getByRole("group", { name: "To" })).queryByRole("radio")).toBeNull());
    expect(screen.getByRole("group", { name: "To" }).textContent).toContain("Yaoundé");
    expect(screen.getByText(/You are asking another branch for stock/)).toBeTruthy();
  });

  it("clears a destination that is no longer possible when several are left", async () => {
    const { user } = open([
      { code: "BAF", name: "Bafoussam", held: false },
      { code: "DLA", name: "Douala", held: false },
      { code: "GAR", name: "Garoua", held: true },
      { code: "YDE", name: "Yaoundé", held: true },
    ]);
    await user.click(await end("From", "Yaoundé"));
    await user.click(await end("To", "Bafoussam"));
    await user.click(await end("From", "Douala"));
    await waitFor(() => expect(offered("To")).toEqual(["GAR", "YDE"]));
  });

  it("says what the sending store has and refuses more before anything is sent", async () => {
    available = { DLA: 6 };
    const { client, user } = open(branches);
    await user.click(await end("From", "Douala"));
    await pickFilter(user);
    expect(await screen.findByText("Available in Douala: 6")).toBeTruthy();

    await user.type(screen.getByLabelText("Quantity"), "10");
    expect(await screen.findByText(/The sending store can give 6 at most/)).toBeTruthy();
    await send(user);
    expect(client.seen).toHaveLength(0);

    await user.clear(screen.getByLabelText("Quantity"));
    await user.type(screen.getByLabelText("Quantity"), "6");
    await waitFor(() => expect(screen.queryByText(/can give 6 at most/)).toBeNull());
    await send(user);
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ payload: { lines: [{ lineKey: uuid, itemId: FILTER_ID, quantity: 6 }] } });
  });

  it("says when the sending store has none", async () => {
    available = { DLA: 0 };
    const { user } = open(branches);
    await user.click(await end("From", "Douala"));
    await pickFilter(user);
    expect(await screen.findByText("None available in Douala")).toBeTruthy();
    await user.type(screen.getByLabelText("Quantity"), "1");
    expect(await screen.findByText(/The sending store has none to give/)).toBeTruthy();
  });

  it("checks the new store when the sending branch changes", async () => {
    available = { DLA: 6, YDE: 12 };
    const { user } = open(branches);
    await user.click(await end("From", "Douala"));
    await pickFilter(user);
    await user.type(screen.getByLabelText("Quantity"), "10");
    expect(await screen.findByText(/can give 6 at most/)).toBeTruthy();
    await user.click(await end("From", "Yaoundé"));
    expect(await screen.findByText("Available in Yaoundé: 12")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/at most/)).toBeNull());
  });

  it("leaves the check to the server when the stock could not be read", async () => {
    available = {};
    const { client, user } = open(branches);
    await fill(user);
    expect(await screen.findByText("Could not check the stock in Douala. It is checked when you send.")).toBeTruthy();
    await send(user);
    await waitFor(() => expect(client.seen).toHaveLength(1));
  });

  it("shows what is left when the stock went while the form was open", async () => {
    const client = fakeClient({ ok: false, code: "TRANSFER_OVER_AVAILABLE" });
    const { user } = open(branches, client);
    await fill(user);
    expect(await screen.findByText("Available in Douala: 25")).toBeTruthy();
    available = { DLA: 4 };
    await send(user);
    expect(await screen.findByText(/does not have enough of one of these items/)).toBeTruthy();
    expect(await screen.findByText("Available in Douala: 4")).toBeTruthy();
    expect((await screen.findAllByText(/can give 4 at most/)).length).toBeGreaterThan(0);
  });

  it("opens no dialog of its own inside one the host already holds", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MeCtx.Provider value={technician}>
          <Dialog open>
            <DialogContent>
              <TransferOrderForm branches={branches} surface="panel" client={fakeClient()} onDismiss={vi.fn()} />
            </DialogContent>
          </Dialog>
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Send for approval" })).toBeTruthy();
  });
});
