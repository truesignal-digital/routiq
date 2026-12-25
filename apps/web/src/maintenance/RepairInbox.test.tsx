// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MaintenanceInbox, MaintenanceInboxItem, MaintenanceInboxSectionCode, NextStep, Role } from "@routiq/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MeCtx } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { actor, issueRow, me, ME_ID, OTHER_ID, workOrderRow } from "../vehicle/test/fixtures.js";
import type { MaintenanceDialog } from "./MaintenanceDialogs.js";
import { RepairInbox } from "./RepairInbox.js";

const submit = vi.hoisted(() => vi.fn());
vi.mock("../commands/instance.js", () => ({ commandClient: { submit } }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, search, resetScroll: _resetScroll, children, ...props }: { to: string; params?: Record<string, string>; search?: Record<string, string>; resetScroll?: boolean; children?: ReactNode }) => (
    <a
      href={`${Object.entries(params ?? {}).reduce((path, [key, value]) => path.replace(`$${key}`, value), to)}?${new URLSearchParams(search).toString()}`}
      {...props}
    >
      {children}
    </a>
  ),
}));

const item = (parts: Partial<MaintenanceInboxItem>): MaintenanceInboxItem => ({ issue: null, workOrder: null, next: null, releaseBlocked: false, ...parts });
const next = (kind: NextStep["kind"], ...names: string[]): NextStep => ({
  kind,
  people: names.map((name) => ({ name, role: "DIRECTOR", isYou: false })),
  others: 0,
});
const herve = actor(OTHER_ID, "Hervé Mbarga");

const session = { username: "sali", workspaceSlug: "sotrafret" };

function open(role: Role, sections: Partial<Record<MaintenanceInboxSectionCode, MaintenanceInboxItem[]>>, totals: Partial<Record<MaintenanceInboxSectionCode, number>> = {}) {
  const body: MaintenanceInbox = {
    sections: (Object.entries(sections) as [MaintenanceInboxSectionCode, MaintenanceInboxItem[]][]).map(([code, items]) => ({
      code,
      total: totals[code] ?? items.length,
      items,
    })),
    doneWindowDays: 7,
  };
  vi.stubGlobal("fetch", async () => Response.json(body));
  const onAction = vi.fn<(dialog: MaintenanceDialog) => void>();
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={me(role)}>
        <RepairInbox onAction={onAction} />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return { ...view, onAction, user: userEvent.setup() };
}

const section = async (name: string | RegExp) => within(await screen.findByRole("region", { name }));

describe("the workshop's inbox (#885)", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });
  afterAll(async () => {
    await i18n.changeLanguage("fr-CM");
  });
  beforeEach(() => {
    sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    submit.mockReset();
    submit.mockResolvedValue({ ok: true, outcome: { commandId: "c", recordId: "r", rowVersion: 2, warnings: [], idempotentReplay: false } });
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(session);
  });

  it("lets a technician take a new problem in one tap, with no form", async () => {
    const { user, onAction } = open("TECHNICIAN", { NEW: [item({ issue: issueRow() })] });
    const fresh = await section("New problems");
    expect(fresh.getByText("Not safe to drive")).toBeTruthy();
    expect(fresh.getByText("Reported by Sali")).toBeTruthy();
    await user.click(fresh.getByRole("button", { name: "I'm on it" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]?.[0]).toMatchObject({ name: "take-issue", version: 1, payload: { issueId: issueRow().id, action: "TAKE" } });
    expect(onAction).not.toHaveBeenCalled();
  });

  it("offers the plan on what is mine", async () => {
    open("TECHNICIAN", { TAKEN: [item({ issue: issueRow({ takenBy: actor(ME_ID, "Sali Ahmadou") }) })] });
    expect((await section("Someone is on it")).getByRole("button", { name: "Plan the repair" })).toBeTruthy();
    expect(screen.getByText("You're on it")).toBeTruthy();
  });

  it("offers only a take-over, in the menu, on what a colleague has", async () => {
    const { user } = open("TECHNICIAN", { TAKEN: [item({ issue: issueRow({ takenBy: herve, rowVersion: 5 }) })] });
    const theirs = await section("Someone is on it");
    expect(theirs.getByText("Hervé Mbarga is on it")).toBeTruthy();
    expect(theirs.getAllByRole("button")).toHaveLength(1);
    await user.click(theirs.getByRole("button"));
    await user.click(await screen.findByRole("menuitem", { name: "Take over" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]?.[0]).toMatchObject({ payload: { action: "TAKE_OVER" }, envelope: { expectedVersion: 5 } });
  });

  it("shows on a sent-back row who said so and what is still wrong", async () => {
    const sentBack = { reason: "Pedal still soft", by: actor("d", "Abdou"), at: "2026-09-25T08:00:00.000Z", artifacts: [], open: true, workOrderId: "w" };
    open("TECHNICIAN", { SENT_BACK: [item({ issue: issueRow({ sentBack }) })] });
    expect((await section("Sent back")).getByText("Abdou: “Pedal still soft”")).toBeTruthy();
  });

  it("says only who sent it back when their reason is the problem itself", async () => {
    const sentBack = { reason: "Oil leaks", by: actor("d", "Abdou"), at: "2026-09-25T08:00:00.000Z", artifacts: [], open: true, workOrderId: "w" };
    open("TECHNICIAN", { SENT_BACK: [item({ issue: issueRow({ description: "Oil leaks", sentBack }) })] });
    const row = await section("Sent back");
    expect(row.getByText("Sent back by Abdou")).toBeTruthy();
    expect(row.getAllByText(/Oil leaks/)).toHaveLength(1);
  });

  it("names who can say yes to somebody who cannot, and gives the button to somebody who can", async () => {
    const waiting = { WAITING: [item({ issue: issueRow(), workOrder: workOrderRow("COMPLETION_SUBMITTED"), next: next("DECIDE_WORK_ORDER_CLOSURE", "Émilienne") })] };
    const technician = open("TECHNICIAN", waiting);
    const row = await section("Waits for a yes");
    expect(row.getByText("Waits for Émilienne (Director)")).toBeTruthy();
    expect(row.queryByRole("button", { name: /approve/i })).toBeNull();
    technician.unmount();

    const { user, onAction } = open("DIRECTOR", waiting);
    const own = await section("Waits for a yes");
    expect(own.queryByText(/Waits for Émilienne/)).toBeNull();
    await user.click(own.getByRole("button", { name: i18n.t("commands.approve-work-order-closure.label") }));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ kind: "decide-work-order", decision: "approve-completion" }));
  });

  it("gives the release to whoever may, tells the others who can, and offers it to nobody while something else stops the vehicle", async () => {
    const repaired = (releaseBlocked: boolean) => ({
      TO_RELEASE: [item({ issue: issueRow({ status: "RESOLVED", closedBy: herve }), workOrder: workOrderRow("COMPLETED"), next: next("RELEASE", "Boris"), releaseBlocked })],
    });
    const admin = open("ADMIN", repaired(false));
    const release = i18n.t("commands.release-asset-to-service.label");
    expect((await section(/^Repaired/)).getByRole("button", { name: release })).toBeTruthy();
    admin.unmount();

    const technician = open("TECHNICIAN", repaired(false));
    const row = await section(/^Repaired/);
    expect(row.getByText("Boris (Director) puts it back on the road")).toBeTruthy();
    expect(row.queryByRole("button", { name: release })).toBeNull();
    technician.unmount();

    open("ADMIN", repaired(true));
    const blocked = await section(/^Repaired/);
    expect(blocked.getByText("Another problem still makes it not safe to drive.")).toBeTruthy();
    expect(blocked.queryByRole("button", { name: release })).toBeNull();
  });

  it("puts what waits for a manager's yes first, and what is new first for the workshop", async () => {
    const both = {
      NEW: [item({ issue: issueRow() })],
      WAITING: [item({ issue: null, workOrder: workOrderRow("SUBMITTED", { issue: null }) })],
    };
    const order = () => screen.getAllByRole("region").map((region) => region.getAttribute("data-section"));
    const technician = open("TECHNICIAN", both);
    await section("New problems");
    expect(order()).toEqual(["NEW", "WAITING"]);
    technician.unmount();
    open("DIRECTOR", both);
    await section("New problems");
    expect(order()).toEqual(["WAITING", "NEW"]);
  });

  it("marks as new only what arrived since the last visit, and nothing on the first", async () => {
    const old = item({ issue: issueRow({ id: "00000000-0000-4000-8000-00000000c0a1", reportedAt: "2026-09-20T08:00:00.000Z" }) });
    const first = open("TECHNICIAN", { NEW: [old] });
    await section("New problems");
    expect(screen.queryByText("New")).toBeNull();
    first.unmount();

    open("TECHNICIAN", { NEW: [item({ issue: issueRow() }), old] });
    const fresh = await section("New problems");
    expect(fresh.getByText("1 new")).toBeTruthy();
    expect(fresh.getAllByText("New")).toHaveLength(1);
  });

  it("never calls new what this person reported", async () => {
    localStorage.setItem(`routiq.maintenance.seen.${session.workspaceSlug}.${ME_ID}`, "2026-01-01T00:00:00.000Z");
    open("TECHNICIAN", { NEW: [item({ issue: issueRow({ reportedBy: actor(ME_ID, "Sali Ahmadou") }) })] });
    await section("New problems");
    expect(screen.queryByText("New")).toBeNull();
  });

  it("shows the rest on request, and links to the list for what the read left out", async () => {
    const many = Array.from({ length: 12 }, (_, index) => item({ issue: issueRow({ id: `00000000-0000-4000-8000-0000000000${10 + index}` }) }));
    const { user } = open("TECHNICIAN", { NEW: many }, { NEW: 60 });
    const fresh = await section("New problems");
    expect(fresh.getAllByRole("listitem")).toHaveLength(10);
    await user.click(fresh.getByRole("button", { name: "See 50 more" }));
    expect(fresh.getAllByRole("listitem")).toHaveLength(12);
    expect(fresh.getByRole("link", { name: "See all" }).getAttribute("href")).toBe("/maintenance/problems?status=OPEN&taker=nobody");
  });

  it("opens the repair while there is one, and the problem before", async () => {
    open("TECHNICIAN", {
      NEW: [item({ issue: issueRow({ id: "00000000-0000-4000-8000-0000000000aa", description: "Mirror" }) })],
      UNDER_WAY: [item({ issue: issueRow(), workOrder: workOrderRow("APPROVED") })],
    });
    await section("Being repaired");
    expect(screen.getByRole("link", { name: "Mirror" }).getAttribute("href")).toBe("/maintenance?panel=issue%3A00000000-0000-4000-8000-0000000000aa");
    expect(screen.getByRole("link", { name: issueRow().description }).getAttribute("href")).toBe(`/maintenance?panel=work_order%3A${workOrderRow("APPROVED").id}`);
  });

  it("puts a technician's started work before new problems, after a repair sent back, with the one filled button", async () => {
    const mine = item({ issue: issueRow({ id: "00000000-0000-4000-8000-0000000000bb", takenBy: actor(ME_ID, "Sali Ahmadou") }) });
    const theirs = item({ issue: issueRow({ id: "00000000-0000-4000-8000-0000000000cc", takenBy: herve }) });
    const technician = open("TECHNICIAN", { NEW: [item({ issue: issueRow() })], TAKEN: [mine, theirs] });
    const started = await section("Someone is on it");
    const order = () => screen.getAllByRole("region").map((region) => region.getAttribute("data-section"));
    expect(order()).toEqual(["TAKEN", "NEW"]);
    const filled = (button: HTMLElement) => button.className.includes("bg-primary");
    expect(filled(started.getByRole("button", { name: "Plan the repair" }))).toBe(true);
    expect(filled((await section("New problems")).getByRole("button", { name: "I'm on it" }))).toBe(false);
    technician.unmount();

    const withSentBack = open("TECHNICIAN", { SENT_BACK: [item({ issue: issueRow() })], NEW: [item({ issue: issueRow() })], TAKEN: [mine] });
    await section("Someone is on it");
    expect(order()).toEqual(["SENT_BACK", "TAKEN", "NEW"]);
    withSentBack.unmount();

    // A colleague's work moves nothing up.
    open("TECHNICIAN", { NEW: [item({ issue: issueRow() })], TAKEN: [theirs] });
    await section("New problems");
    expect(order()).toEqual(["NEW", "TAKEN"]);
  });

  it("names who asked and who should do it once nobody is on a repair", async () => {
    const nobody = workOrderRow("APPROVED", {
      createdBy: actor("b", "Boris"),
      takenBy: herve,
      issue: { ...workOrderRow("APPROVED").issue!, taken: false },
    });
    const underWay = { UNDER_WAY: [item({ issue: issueRow(), workOrder: nobody, next: next("REPAIR", "Paul") })] };
    const reader = open("FINANCE", underWay);
    const row = await section("Being repaired");
    expect(row.getByText("Asked for by Boris")).toBeTruthy();
    expect(row.getByText("To be done by Paul (Director)")).toBeTruthy();
    expect(row.queryByText("Hervé Mbarga")).toBeNull();
    reader.unmount();

    open("ADMIN", underWay);
    const own = await section("Being repaired");
    expect(own.getByText("Asked for by Boris")).toBeTruthy();
    expect(own.getByRole("button", { name: "Finish the repair" })).toBeTruthy();
    expect(own.queryByText(/To be done by/)).toBeNull();
  });
});
