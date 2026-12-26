// @vitest-environment jsdom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import {
  ISSUE_ID,
  WORK_ORDER_ID,
  issueDetail,
  issueRow,
  workOrderDetail,
  workOrderRow,
} from "../vehicle/test/fixtures.js";
import { closeVehicle, openVehicle } from "../vehicle/test/harness.js";

afterEach(async () => {
  cleanup();
  await closeVehicle();
});

const PROBLEM = issueRow().description;

it("opens a problem over the inbox, with its actions, and Back closes it there", async () => {
  const { history } = await openVehicle("/maintenance", {
    role: "TECHNICIAN",
    inbox: {
      sections: [{ code: "NEW", total: 1, items: [{ issue: issueRow(), workOrder: null, next: null, releaseBlocked: false }] }],
      doneWindowDays: 7,
    },
    issueDetails: [issueDetail()],
  });
  await userEvent.click(await screen.findByRole("link", { name: PROBLEM }));

  const panel = await screen.findByRole("dialog", { name: PROBLEM });
  expect(await within(panel).findByRole("button", { name: "I'm on it" })).toBeTruthy();
  expect(history.location.pathname).toBe("/maintenance");
  expect(decodeURIComponent(history.location.search)).toContain(`panel=issue:${ISSUE_ID}`);

  await act(async () => history.back());
  await waitFor(() => expect(screen.queryByRole("dialog", { name: PROBLEM })).toBeNull());
  expect(history.location.pathname).toBe("/maintenance");
  expect(await screen.findByRole("link", { name: PROBLEM })).toBeTruthy();
});

it("opens a repair from its address, and closing it stays in Maintenance", async () => {
  const { history } = await openVehicle(`/maintenance?panel=work_order:${WORK_ORDER_ID}`, {
    role: "TECHNICIAN",
    workOrderDetails: [workOrderDetail("APPROVED")],
  });
  const name = workOrderRow("APPROVED").description;
  const panel = await screen.findByRole("dialog", { name });
  await userEvent.click(within(panel).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name })).toBeNull());
  expect(history.location.pathname).toBe("/maintenance");
  expect(history.location.search).not.toContain("panel");
});

it("names who is on a repair, not only who opened it", async () => {
  const work = workOrderDetail("APPROVED", {
    createdBy: { principalId: "77777777-7777-4777-8777-777777777771", displayName: "Paul", scope: "WORKSPACE" },
    takenBy: { principalId: "77777777-7777-4777-8777-777777777772", displayName: "Awa", scope: "WORKSPACE" },
  });
  await openVehicle(`/maintenance?panel=work_order:${WORK_ORDER_ID}`, { role: "ADMIN", workOrderDetails: [work] });
  const panel = await screen.findByRole("dialog", { name: work.description });
  const label = await within(panel).findByText("Who is on it");
  expect(label.nextElementSibling?.textContent).toBe("Awa");
});
