// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NextStepResponse } from "@routiq/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormDialog } from "@/components/command-form.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm, fakeClient } from "../test/form-harness.js";
import { CreateWorkOrderForm } from "./CreateWorkOrderForm.js";

const ASSET_ID = "00000000-0000-4000-8000-000000000004";
const session = { username: "herve", workspaceSlug: "sotrafret" };

describeCommandForm("Create a work order", {
  command: "create-work-order",
  render: (props) => (
    <CreateWorkOrderForm surface="dialog" pinnedAssetId={ASSET_ID} pinnedAssetLabel="VH001" {...props} />
  ),
  opened: () => {
    expect(screen.getByText("VH001")).toBeTruthy();
    // Nothing is guessed: no amount is written before the person gives one.
    expect((screen.getByLabelText("Expected cost") as HTMLInputElement).value).toBe("");
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("What has to be repaired?"), "  Replace the front pads ");
    await user.type(screen.getByLabelText("Expected cost"), "85000");
    await user.tab();
  },
  payload: {
    workOrderId: expect.any(String) as string,
    assetId: ASSET_ID,
    description: "Replace the front pads",
    expectedCostMinor: 85_000,
    currency: "XAF",
  },
});

describe("who acts on a work order", () => {
  const asked: string[] = [];
  const approver: NextStepResponse = {
    steps: [{ kind: "DECIDE_WORK_ORDER", people: [{ name: "Boris T.", role: "ADMIN", isYou: false }], others: 0 }],
  };

  beforeEach(async () => {
    asked.length = 0;
    await i18n.changeLanguage("en");
    sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.startsWith("/v1/next-step?")) return new Response("{}", { status: 404 });
      asked.push(url);
      return Response.json(approver);
    });
  });

  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(session);
    await i18n.changeLanguage("fr-CM");
  });

  it("names the approver before sending an amount above the limit, and stays open on it after", async () => {
    const onDone = vi.fn();
    function Host() {
      const [open, setOpen] = useState(true);
      return (
        <FormDialog open={open} onClose={() => setOpen(false)}>
          <CreateWorkOrderForm
            surface="panel"
            pinnedAssetId={ASSET_ID}
            pinnedAssetLabel="VH001"
            client={fakeClient(committed({ recordStatus: "SUBMITTED" }))}
            onDone={onDone}
            onDismiss={() => setOpen(false)}
          />
        </FormDialog>
      );
    }
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Host />
      </QueryClientProvider>,
    );
    const form = await screen.findByRole("dialog", { name: "Create work order" });
    await user.type(within(form).getByLabelText("What has to be repaired?"), "Replace the gearbox");
    await user.type(within(form).getByLabelText("Expected cost"), "450000");
    expect(await within(form).findByText(/Boris T\. \(Administrator\) has to approve it\./)).toBeTruthy();
    await waitFor(() => expect(asked.at(-1)).toContain("amountMinor=450000"));

    await user.click(within(form).getByRole("button", { name: "Create the work order" }));
    expect(await within(form).findByText("What happens next")).toBeTruthy();
    expect(within(form).getByText("Boris T. (Administrator) has to approve it.")).toBeTruthy();
    expect(within(form).queryByRole("button", { name: "Create the work order" })).toBeNull();
    expect(onDone).toHaveBeenCalledOnce();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
