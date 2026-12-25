// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NextStepResponse } from "@routiq/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormDialog } from "@/components/command-form.js";
import { sessionStore } from "../auth/store.js";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm, fakeClient } from "../test/form-harness.js";
import { asset, grounded } from "../vehicle/test/fixtures.js";
import { ReportIssueForm } from "./ReportProblemForm.js";

const ASSET_ID = "00000000-0000-4000-8000-000000000004";
const session = { username: "sali", workspaceSlug: "sotrafret" };

describeCommandForm("Report a problem", {
  command: "report-issue",
  render: (props) => (
    <ReportIssueForm surface="dialog" pinnedAssetId={ASSET_ID} pinnedAssetLabel="VH001" {...props} />
  ),
  opened: () => {
    expect(screen.getByText("VH001")).toBeTruthy();
    // No answer is preselected: the person beside the vehicle gives it.
    for (const answer of screen.getAllByRole("radio")) expect((answer as HTMLInputElement).checked).toBe(false);
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("What is wrong?"), "  Brakes pull to the left ");
    await user.click(screen.getByRole("radio", { name: "No" }));
  },
  payload: {
    issueId: expect.any(String) as string,
    assetId: ASSET_ID,
    description: "Brakes pull to the left",
    safetyCritical: true,
  },
});

describe("who acts on a reported problem", () => {
  const asked: string[] = [];
  let answer: NextStepResponse | undefined;
  let stoppedFor: string | undefined;

  beforeEach(async () => {
    asked.length = 0;
    stoppedFor = undefined;
    await i18n.changeLanguage("en");
    sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === `/v1/assets/${ASSET_ID}` && stoppedFor !== undefined) return Response.json(asset({ id: ASSET_ID, availability: grounded([], { description: stoppedFor }) }));
      if (!url.startsWith("/v1/next-step?")) return new Response("{}", { status: 404 });
      asked.push(url);
      return answer === undefined ? new Response("{}", { status: 500 }) : Response.json(answer);
    });
  });

  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(session);
    await i18n.changeLanguage("fr-CM");
  });

  function Host({ client, onDone }: { client: CommandClient; onDone: () => void }) {
    const [open, setOpen] = useState(true);
    return (
      <FormDialog open={open} onClose={() => setOpen(false)}>
        <ReportIssueForm
          surface="panel"
          pinnedAssetId={ASSET_ID}
          pinnedAssetLabel="VH001"
          client={client}
          onDone={onDone}
          onDismiss={() => setOpen(false)}
        />
      </FormDialog>
    );
  }

  async function report(result: SubmitResult = committed()) {
    const onDone = vi.fn();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Host client={fakeClient(result)} onDone={onDone} />
      </QueryClientProvider>,
    );
    const form = await screen.findByRole("dialog", { name: "Report a problem" });
    await user.type(within(form).getByLabelText("What is wrong?"), "Brakes");
    await user.click(within(form).getByRole("radio", { name: "No" }));
    return { form, onDone, user };
  }

  const others: NextStepResponse = {
    steps: [
      { kind: "RELEASE", people: [{ name: "Boris T.", role: "ADMIN", isYou: false }], others: 0 },
      { kind: "PLAN_REPAIR", people: [{ name: "Hervé K.", role: "TECHNICIAN", isYou: false }], others: 0 },
    ],
  };

  it("says what answering No does before anybody answers", async () => {
    answer = others;
    const { form } = await report();
    expect(within(form).getByText(/goes off the road at once, until the Director or an Administrator puts it back/)).toBeTruthy();
    expect(within(form).queryByText(/Already off the road/)).toBeNull();
  });

  it("names the problem a truck is already stopped for, so nobody reports it twice", async () => {
    answer = others;
    stoppedFor = "Brake pedal goes to the floor";
    const { form } = await report();
    expect(await within(form).findByText("Already off the road for this problem: Brake pedal goes to the floor")).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Report the problem" })).toBeTruthy();
  });

  it("says it before sending, and keeps saying it once saved, until it is closed", async () => {
    answer = others;
    const { form, onDone, user } = await report();
    expect(await within(form).findByText(/Hervé K\. \(Technician\) plans the repair and says what it will cost\./)).toBeTruthy();
    await waitFor(() => expect(asked.at(-1)).toContain("vehicleStops=true"));

    await user.click(within(form).getByRole("button", { name: "Report the problem" }));
    expect(await within(form).findByText("Problem reported")).toBeTruthy();
    expect(within(form).getByText("What happens next")).toBeTruthy();
    expect(within(form).getByText("Hervé K. (Technician) plans the repair and says what it will cost.")).toBeTruthy();
    expect(within(form).queryByRole("button", { name: "Report the problem" })).toBeNull();
    expect(onDone).toHaveBeenCalledOnce();

    // Saved, so Escape closes it without asking to discard anything.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("names every field left empty, the truck and the choice included", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ReportIssueForm surface="dialog" client={fakeClient()} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Report the problem" }));
    const summary = await screen.findByRole("region", { name: "3 things to fix" });
    expect(within(summary).getAllByRole("button").map((link) => link.textContent?.split(":")[0])).toEqual([
      "Asset",
      "What is wrong?",
      "Can the asset be used safely?",
    ]);
  });

  it("takes whoever plans the repair straight on to the work order", async () => {
    answer = { steps: [{ kind: "PLAN_REPAIR", people: [{ name: "Sali M.", role: "TECHNICIAN", isYou: true }], others: 0 }] };
    const { form, user } = await report();
    expect(await within(form).findByText(/^Now plan the repair/)).toBeTruthy();
    expect(within(form).queryByRole("button", { name: "Plan the repair" })).toBeNull();
    await user.click(within(form).getByRole("button", { name: "Report the problem" }));
    await user.click(await within(form).findByRole("button", { name: "Plan the repair" }));

    const order = await screen.findByRole("dialog", { name: "Plan the repair" });
    expect((within(order).getByLabelText(/What has to be repaired/) as HTMLTextAreaElement).value).toBe("Brakes");
  });

  it("stays silent and still saves when the answer cannot be loaded", async () => {
    answer = undefined;
    const { form, onDone, user } = await report();
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    expect(form.querySelector("[data-slot=next-step]")).toBeNull();
    await user.click(within(form).getByRole("button", { name: "Report the problem" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
