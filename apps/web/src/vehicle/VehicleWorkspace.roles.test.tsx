// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@routiq/contracts";
import {
  ASSET_ID,
  ME_ID,
  OTHER_ISSUE_ID,
  WORK_ORDER_ID,
  actor,
  asset,
  attention,
  grounded,
  groundingWorkOrder,
  workOrderDetail,
} from "./test/fixtures.js";
import { closeVehicle, openVehicle, requested } from "./test/harness.js";

// The shared command client captures `fetch` at import; route it through the stub.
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

const inRepair = asset({ availability: grounded([groundingWorkOrder("APPROVED")]) });
/** The grounding work order's number as each language prints it (#608). */
const WO_REF = "WO-0007";
const WO_REF_FR = "OT-0007";

/** The status block: the sentence, its notes and the role's step. */
async function sentence(): Promise<HTMLElement> {
  const lead = await screen.findByText(/Off the road for \d+ days|À l'arrêt depuis \d+ jours/);
  return lead.closest("[role=status]") as HTMLElement;
}

describe("the status sentence and the step beside it, per role", () => {
  const cases: Array<{
    role: Role;
    button?: string;
    locked?: { button: string; reason: string };
    caption?: RegExp;
    doNotDrive?: boolean;
  }> = [
    { role: "DIRECTOR", locked: { button: "Put back on the road", reason: `${WO_REF} must be finished first.` } },
    { role: "ADMIN", locked: { button: "Put back on the road", reason: `${WO_REF} must be finished first.` } },
    { role: "TECHNICIAN", button: "Complete work" },
    // Work-order sign-off moved to the managers (ADR-0009): Finance and the counter only read.
    { role: "FINANCE" },
    { role: "CASHIER" },
    { role: "DRIVER", doNotDrive: true },
  ];

  it.each(cases)("$role", async ({ role, button, locked, caption, doNotDrive }) => {
    await openVehicle(`/assets/${ASSET_ID}`, { role, asset: inRepair });
    const block = within(await sentence());
    expect(block.getByText(/Brake pressure warning on the Kekem descent/)).toBeTruthy();
    expect(block.getByText(/Waiting on the workshop to finish the repair/)).toBeTruthy();
    if (button !== undefined) {
      const go = block.getByRole("button", { name: button }) as HTMLButtonElement;
      expect(go.disabled).toBe(false);
    } else if (locked !== undefined) {
      const release = block.getByRole("button", { name: locked.button }) as HTMLButtonElement;
      expect(release.disabled).toBe(true);
      expect(release.getAttribute("aria-describedby")).toBeTruthy();
      expect(document.getElementById(release.getAttribute("aria-describedby") ?? "")?.textContent).toBe(locked.reason);
      expect(block.queryByRole("button", { name: /Complete work/ })).toBeNull();
    } else {
      expect(block.queryByRole("button", { name: /Complete work|Back on the road|Approve/ })).toBeNull();
    }
    if (caption !== undefined) {
      expect(block.getByText(caption)).toBeTruthy();
      expect(block.getByRole("button", { name: `Open work order ${WO_REF}` })).toBeTruthy();
    }
    expect(block.queryByText("Do not drive it until a manager puts it back on the road.") !== null).toBe(
      doNotDrive === true,
    );
  });

  it("names the maker lock instead of offering the approval", async () => {
    const mine = groundingWorkOrder("SUBMITTED", { createdBy: actor(ME_ID, "Awa") });
    await openVehicle(`/assets/${ASSET_ID}?panel=work_order:${WORK_ORDER_ID}`, {
      role: "ADMIN",
      asset: asset({ availability: grounded([mine]) }),
      workOrderDetails: [workOrderDetail("SUBMITTED", { createdBy: actor(ME_ID, "Awa") })],
    });
    const panel = await screen.findByRole("dialog", { name: /Brake repair/ });
    const approve = (await within(panel).findByRole("button", { name: "Approve work order" })) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(within(panel).getByText(new RegExp(`You created ${WO_REF}, so someone else approves it\\.`))).toBeTruthy();
  });

  it("offers the Administrateur the approval, and Finance none", async () => {
    const submitted = { asset: asset({ availability: grounded([groundingWorkOrder("SUBMITTED")]) }) };
    const path = `/assets/${ASSET_ID}?panel=work_order:${WORK_ORDER_ID}`;
    await openVehicle(path, { role: "ADMIN", ...submitted, workOrderDetails: [workOrderDetail("SUBMITTED")] });
    let panel = await screen.findByRole("dialog", { name: /Brake repair/ });
    expect(((await within(panel).findByRole("button", { name: "Approve work order" })) as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    await openVehicle(path, { role: "FINANCE", ...submitted, workOrderDetails: [workOrderDetail("SUBMITTED")] });
    panel = await screen.findByRole("dialog", { name: /Brake repair/ });
    await within(panel).findByText(/Brake repair/);
    expect(within(panel).queryByRole("button", { name: "Approve work order" })).toBeNull();
  });

  it("keeps Complete work for the managers in the work order's footer and the actions sheet", async () => {
    await openVehicle(`/assets/${ASSET_ID}?panel=work_order:${WORK_ORDER_ID}`, {
      role: "ADMIN",
      asset: inRepair,
      workOrderDetails: [workOrderDetail("APPROVED")],
    });
    const panel = await screen.findByRole("dialog", { name: /Brake repair/ });
    expect(await within(panel).findByRole("button", { name: "Complete work" })).toBeTruthy();
    cleanup();
    await openVehicle(`/assets/${ASSET_ID}`, { role: "ADMIN", asset: inRepair });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions" }));
    const sheet = await screen.findByRole("dialog", { name: "All actions" });
    expect((within(sheet).getByRole("button", { name: /Complete work/ }) as HTMLButtonElement).disabled).toBe(false);
    const release = within(sheet).getByRole("button", { name: /Put back on the road/ }) as HTMLButtonElement;
    expect(release.disabled).toBe(true);
  });

  it("offers the release, then locks it for whoever vouched for the repair", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, {
      role: "ADMIN",
      asset: asset({ availability: grounded([groundingWorkOrder("COMPLETED")]) }),
    });
    expect(within(await sentence()).getByRole("button", { name: "Put back on the road" })).toBeTruthy();
    cleanup();
    await openVehicle(`/assets/${ASSET_ID}`, {
      role: "ADMIN",
      asset: asset({
        availability: grounded([groundingWorkOrder("COMPLETED", { completedBy: actor(ME_ID, "Boris") })]),
      }),
    });
    const block = within(await sentence());
    expect(block.getByText(/You declared this repair finished/)).toBeTruthy();
    expect((block.getByRole("button", { name: "Put back on the road" }) as HTMLButtonElement).disabled).toBe(true);
  });

  describe("a completed repair waiting for release", () => {
    const done = asset({ availability: grounded([groundingWorkOrder("COMPLETED")]) });
    const event = (kind: string, minute: number) => ({
      eventId: `00000000-0000-4000-8000-0000000001${String(minute).padStart(2, "0")}`,
      kind,
      occurredAt: `2026-09-24T10:${String(minute).padStart(2, "0")}:00.000Z`,
      actor: actor(ME_ID, "Hervé"),
      note: null,
      noteCode: null,
    });
    const direct = workOrderDetail("COMPLETED", {
      chronologie: [event("work_order.created", 1), event("work_order.approved", 2), event("work_order.completed", 3)],
    });
    const signedOff = workOrderDetail("COMPLETED", {
      chronologie: [
        event("work_order.created", 1),
        event("work_order.approved", 2),
        event("work_order.completion_submitted", 3),
        event("work_order.completion_approved", 4),
      ],
    });

    it("says completed, never approved, when the completion landed COMPLETED directly", async () => {
      await openVehicle(`/assets/${ASSET_ID}`, { role: "FINANCE", asset: done, workOrderDetails: [direct] });
      const block = await sentence();
      await waitFor(() =>
        expect(block.textContent).toContain(`The repair (${WO_REF}) is completed; waiting on a manager to put it back on the road.`),
      );
      expect(block.textContent).not.toMatch(/is approved/);
    });

    it("says approved once a completion approval happened", async () => {
      await openVehicle(`/assets/${ASSET_ID}`, { role: "FINANCE", asset: done, workOrderDetails: [signedOff] });
      const block = await sentence();
      await waitFor(() =>
        expect(block.textContent).toContain(`The repair (${WO_REF}) is approved; waiting on a manager to put it back on the road.`),
      );
    });

    it("says completed when the timeline cannot be read", async () => {
      await openVehicle(`/assets/${ASSET_ID}`, { role: "FINANCE", asset: done });
      const block = await sentence();
      await waitFor(() => expect(block.textContent).toContain(`The repair (${WO_REF}) is completed;`));
    });

    it("says it in French", async () => {
      await openVehicle(`/assets/${ASSET_ID}`, { role: "FINANCE", asset: done, workOrderDetails: [direct], locale: "fr-CM" });
      const block = await sentence();
      await waitFor(() =>
        expect(block.textContent).toContain(
          `La réparation (${WO_REF_FR}) est terminée ; un responsable doit le remettre en route.`,
        ),
      );
      expect(block.textContent).not.toMatch(/validée/);
    });
  });

  // #562: nobody can release while another safety-critical problem is open, so
  // the sentence names that problem instead of sending people to a manager.
  describe("another safety-critical problem still open", () => {
    const steering = { id: OTHER_ISSUE_ID, number: 5, description: "Steering locks on the left" };
    const OTHER_REF = "PRB-0005";
    const blocked = asset({ availability: grounded([groundingWorkOrder("COMPLETED")], {}, [steering]) });

    it("names the open problem, not a manager", async () => {
      await openVehicle(`/assets/${ASSET_ID}`, { role: "FINANCE", asset: blocked });
      const block = await sentence();
      await waitFor(() =>
        expect(block.textContent).toContain(
          `The repair (${WO_REF}) is completed, but another problem still makes it not safe to drive: “Steering locks on the left” (${OTHER_REF}). It must be closed before it goes back on the road.`,
        ),
      );
      expect(block.textContent).not.toMatch(/waiting on a manager/);
      // Each record links under its own number (#608).
      expect(within(block).getByRole("button", { name: WO_REF })).toBeTruthy();
      expect(within(block).getByRole("button", { name: OTHER_REF })).toBeTruthy();
    });

    it("says it in French", async () => {
      await openVehicle(`/assets/${ASSET_ID}`, { role: "FINANCE", asset: blocked, locale: "fr-CM" });
      const block = await sentence();
      await waitFor(() =>
        expect(block.textContent).toContain(
          `La réparation (${WO_REF_FR}) est terminée, mais un autre problème l'empêche encore de rouler : « Steering locks on the left » (PB-0005). Il doit être clos avant de le remettre en route.`,
        ),
      );
      expect(block.textContent).not.toMatch(/en attente d'un responsable/);
    });
  });

  it("gives the manager's locked release its reason in French", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "ADMIN", asset: inRepair, locale: "fr-CM" });
    const block = within(await sentence());
    const release = block.getByRole("button", { name: "Remettre en route" }) as HTMLButtonElement;
    expect(release.disabled).toBe(true);
    expect(document.getElementById(release.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      `${WO_REF_FR} doit d'abord être terminé.`,
    );
  });

  it("speaks French, quoting the report", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "ADMIN", asset: inRepair, locale: "fr-CM" });
    const block = within(await sentence());
    expect(block.getByText(/« Brake pressure warning on the Kekem descent »/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Vue d'ensemble/ })).toBeTruthy();
  });

  it("says an expired document by its date, never as a legal verdict", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, {
      role: "ADMIN",
      attention: [
        attention("DOCUMENT_EXPIRED", {
          params: { documentTypeLabelFr: "Visite technique", documentTypeLabelEn: "Technical inspection", expiresAt: "2026-09-23", daysLeft: -2 },
        }),
      ],
    });
    const block = (await screen.findByText("Available.")).closest("[role=status]") as HTMLElement;
    await waitFor(() => expect(block.textContent).toMatch(/Also: Technical inspection expired on 23 September 2026\./));
    expect(within(block).getByRole("button", { name: "Technical inspection" })).toBeTruthy();
    expect(block.textContent).not.toMatch(/legally/);
  });

  it("reads NOT_ASSESSED when the maintenance module is off", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, {
      role: "ADMIN",
      modules: ["CORE", "ASSETS", "FINANCE", "DOCUMENTS", "ACTIVITIES"],
      asset: asset({ availability: { state: "NOT_ASSESSED" } }),
    });
    expect(await screen.findByText("Availability not assessed.")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Maintenance/ })).toBeNull();
  });

  it("shows not-found at once, without retrying the 404", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}`, {
      role: "DRIVER",
      assetStatus: 404,
      defaultRetries: true,
    });
    // Well inside the first retry's 1 s backoff.
    expect(
      await screen.findByText("This vehicle does not exist or is outside your branches.", {}, { timeout: 500 }),
    ).toBeTruthy();
    expect(requested(recorded, `/v1/assets/${ASSET_ID}`)).toHaveLength(1);
  });

  it("retries any other failure twice before offering a retry", async () => {
    const recorded = await openVehicle(`/assets/${ASSET_ID}`, { role: "DRIVER", assetStatus: 500 });
    expect((await screen.findByRole("alert")).textContent).toContain("We couldn't load this vehicle.");
    expect(requested(recorded, `/v1/assets/${ASSET_ID}`)).toHaveLength(3);
  });

  it("says a vehicle outside the caller's branches is not found, and offers a retry on failure", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "DRIVER", assetStatus: 404 });
    expect(await screen.findByText("This vehicle does not exist or is outside your branches.")).toBeTruthy();
    cleanup();
    await openVehicle(`/assets/${ASSET_ID}`, { role: "DRIVER", assetStatus: 500 });
    expect((await screen.findByRole("alert")).textContent).toContain("We couldn't load this vehicle.");
  });
});

describe("header, phone actions and all-actions sheet, per role", () => {
  const header: Record<Role, string[]> = {
    DIRECTOR: ["Record expense", "More actions"],
    ADMIN: ["Record expense", "More actions"],
    FINANCE: ["Record expense", "More actions"],
    CASHIER: ["Record expense", "More actions"],
    TECHNICIAN: ["Report a problem", "More actions"],
    DRIVER: ["Log fuel", "Report a problem", "More actions"],
  };

  it.each(Object.entries(header) as Array<[Role, string[]]>)("%s header at 1280 px", async (role, labels) => {
    await openVehicle(`/assets/${ASSET_ID}`, { role });
    await screen.findByText("Available.");
    for (const label of labels) expect(screen.getByRole("button", { name: label }), label).toBeTruthy();
    const others = ["Log fuel", "Report a problem", "Record expense"].filter((label) => !labels.includes(label));
    for (const label of others) expect(screen.queryByRole("button", { name: label }), label).toBeNull();
  });

  const bar: Record<Role, string[]> = {
    DIRECTOR: ["Record expense", "Report a problem", "Record a trip", "More"],
    ADMIN: ["Record expense", "Report a problem", "Record a trip", "More"],
    FINANCE: ["Record expense", "Record revenue", "Add note", "More"],
    CASHIER: ["Record expense", "Record revenue", "Add note", "More"],
    TECHNICIAN: ["Create work order", "Report a problem", "Add note", "More"],
    DRIVER: ["Log fuel", "Report a problem", "Record the km", "More"],
  };

  it.each(Object.entries(bar) as Array<[Role, string[]]>)("%s actions at 390 px, on the page and not pinned", async (role, labels) => {
    await openVehicle(`/assets/${ASSET_ID}`, { role, width: 390 });
    await screen.findByText("Available.");
    const toolbar = await screen.findByRole("toolbar", { name: "Quick actions" });
    expect(within(toolbar).getAllByRole("button").map((b) => b.textContent)).toEqual(labels);
    expect(toolbar.className).not.toMatch(/fixed|sticky/);
  });

  it("names the repair to plan, not a new work order, when a problem has none yet", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "TECHNICIAN", width: 390, attention: [attention("ISSUE_UNPLANNED")] });
    const user = userEvent.setup();
    const toolbar = await screen.findByRole("toolbar", { name: "Quick actions" });
    expect(await within(toolbar).findByRole("button", { name: "Plan the repair" })).toBeTruthy();
    await user.click(within(toolbar).getByRole("button", { name: "More" }));
    const sheet = await screen.findByRole("dialog", { name: "All actions" });
    expect(within(sheet).getByRole("button", { name: /^Plan the repair/ })).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: /^Create work order/ })).toBeNull();
  });

  it("lists Finance's own area first, locks what waits, and searches", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "FINANCE" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions" }));
    const sheet = await screen.findByRole("dialog", { name: "All actions" });
    const groups = within(sheet).getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(groups[0]).toBe("Money");
    const review = within(sheet).getByRole("button", { name: /See the entry/ });
    expect((review as HTMLButtonElement).disabled).toBe(true);
    expect(review.textContent).toContain("Nothing to approve.");
    // Finance records no reading, so the fuel line leaves the odometer out.
    expect(within(sheet).getByText("Fuel paid for this vehicle.")).toBeTruthy();
    expect(within(sheet).queryByText(/odometer/)).toBeNull();
    await user.type(within(sheet).getByRole("textbox", { name: "Search actions" }), "commission");
    await waitFor(() => expect(within(sheet).queryByRole("button", { name: /See the entry/ })).toBeNull());
    expect(within(sheet).getByText(/No action matches/)).toBeTruthy();
  });

  it("shows the workshop only what it may take", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "TECHNICIAN" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions" }));
    const sheet = await screen.findByRole("dialog", { name: "All actions" });
    expect(within(sheet).getAllByRole("heading", { level: 3 })[0]?.textContent).toBe("Maintenance");
    expect(within(sheet).queryByRole("button", { name: /Record expense/ })).toBeNull();
    expect(within(sheet).queryByRole("button", { name: /Put back on the road/ })).toBeNull();
    expect(within(sheet).getByRole("button", { name: /Record the km/ })).toBeTruthy();
  });
});

// #92: after the repair, an amber middle state until a manager releases the vehicle.
describe("grounded → repaired, waiting for release → available", () => {
  const ready = attention("ASSET_AWAITING_RELEASE", { severity: "CRITICAL", partOfGrounding: true });
  const done = asset({ availability: grounded([groundingWorkOrder("COMPLETED")]) });
  const block = async (lead: RegExp) => (await screen.findByText(lead)).closest("[role=status]") as HTMLElement;
  const REPAIRED = /^Repair done — a manager must put it back on the road\.$/;

  it("is red while the repair is open", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, {
      role: "ADMIN",
      asset: inRepair,
      attention: [attention("WORK_ORDER_IN_PROGRESS", { partOfGrounding: true })],
    });
    expect((await sentence()).dataset.tone).toBe("critical");
    expect(screen.queryByText(REPAIRED)).toBeNull();
  });

  it("turns amber once the repair is completed, and offers the release to who may release", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "ADMIN", asset: done, attention: [ready] });
    const status = await block(REPAIRED);
    expect(status.dataset.tone).toBe("waiting");
    // The bold line already says who acts; the rest only names the work order.
    expect(status.textContent).toContain(`${WO_REF} is completed.`);
    expect(status.textContent?.match(/put it back on the road/g)).toHaveLength(1);
    const release = within(status).getByRole("button", { name: "Put back on the road" }) as HTMLButtonElement;
    expect(release.disabled).toBe(false);
  });

  it("tells other roles who releases it, without the button", async () => {
    for (const role of ["TECHNICIAN", "FINANCE", "DRIVER"] as const) {
      await openVehicle(`/assets/${ASSET_ID}`, { role, asset: done, attention: [ready] });
      const status = await block(REPAIRED);
      expect(status.dataset.tone, role).toBe("waiting");
      expect(status.textContent, role).toContain("a manager must put it back on the road");
      expect(within(status).queryByRole("button", { name: "Put back on the road" }), role).toBeNull();
      cleanup();
      await closeVehicle();
    }
  });

  it("keeps the release locked for whoever completed the repair", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, {
      role: "ADMIN",
      asset: asset({
        availability: grounded([groundingWorkOrder("COMPLETED", { completedBy: actor(ME_ID, "Boris") })]),
      }),
      attention: [ready],
    });
    const status = await block(REPAIRED);
    expect(status.dataset.tone).toBe("waiting");
    expect((within(status).getByRole("button", { name: "Put back on the road" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(status).getByText(/You declared this repair finished/)).toBeTruthy();
  });

  it("stays red while another safety-critical problem is open", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, {
      role: "ADMIN",
      asset: done,
      attention: [attention("ISSUE_UNPLANNED", { severity: "CRITICAL", params: { safetyCritical: true } })],
    });
    expect((await sentence()).dataset.tone).toBe("critical");
    expect(screen.queryByText(REPAIRED)).toBeNull();
  });

  it("is green once released", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "ADMIN" });
    expect((await block(/^Available\.$/)).dataset.tone).toBe("success");
  });

  it("says it in French", async () => {
    await openVehicle(`/assets/${ASSET_ID}`, { role: "ADMIN", asset: done, attention: [ready], locale: "fr-CM" });
    const status = await block(/^Réparation terminée — un responsable doit le remettre en route\.$/);
    expect(status.dataset.tone).toBe("waiting");
    expect(status.textContent).toContain("un responsable doit le remettre en route");
  });
});
