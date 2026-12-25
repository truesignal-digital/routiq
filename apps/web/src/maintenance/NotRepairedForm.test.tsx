// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { asset, ASSET_ID, grounded, WORK_ORDER_ID } from "../vehicle/test/fixtures.js";
import { NotRepairedForm } from "./NotRepairedForm.js";

const workOrder = { id: WORK_ORDER_ID, assetId: ASSET_ID, rowVersion: 4 };

const fill = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByLabelText("What is still wrong?"), "Pedal still soft");
  await user.click(await screen.findByRole("radio", { name: "Yes" }));
};
const opened = () => {
  for (const answer of screen.getAllByRole("radio")) expect((answer as HTMLInputElement).checked).toBe(false);
};
const payload = {
  workOrderId: WORK_ORDER_ID,
  reason: "Pedal still soft",
  safetyCritical: false,
  newIssueId: expect.any(String) as string,
};

describeCommandForm("Not repaired, from the driver", {
  command: "report-repair-not-fixed",
  render: (props) => <NotRepairedForm surface="dialog" workOrder={workOrder} refusal={false} {...props} />,
  opened,
  fill,
  payload,
});

describeCommandForm("Not repaired, from the manager who refuses", {
  command: "reject-work-order-completion",
  version: 2,
  render: (props) => <NotRepairedForm surface="dialog" workOrder={workOrder} refusal {...props} />,
  opened,
  fill,
  payload,
});

describe("Not repaired", () => {
  const session = { username: "sali", workspaceSlug: "sotrafret" };

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  });
  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(session);
    await i18n.changeLanguage("fr-CM");
  });

  function open(refusal: boolean, offRoad: boolean) {
    vi.stubGlobal("fetch", async () =>
      Response.json(asset(offRoad ? { availability: grounded([]) } : { availability: { state: "AVAILABLE" } } as Parameters<typeof asset>[0])),
    );
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NotRepairedForm surface="dialog" workOrder={workOrder} refusal={refusal} client={client} onDismiss={() => undefined} />
      </QueryClientProvider>,
    );
    return { client, user: userEvent.setup() };
  }

  it("asks whether it can be driven only once it knows the vehicle is on the road", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NotRepairedForm surface="dialog" workOrder={workOrder} refusal client={fakeClient()} onDismiss={() => undefined} />
      </QueryClientProvider>,
    );
    screen.getByLabelText("What is still wrong?");
    expect(screen.queryByRole("radio")).toBeNull();
    answer(Response.json(asset({ availability: { state: "AVAILABLE" } } as Parameters<typeof asset>[0])));
    expect(await screen.findAllByRole("radio")).toHaveLength(2);
  });

  it("still asks when the vehicle cannot be read", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ code: "INTERNAL" }, { status: 500 }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NotRepairedForm surface="dialog" workOrder={workOrder} refusal client={fakeClient()} onDismiss={() => undefined} />
      </QueryClientProvider>,
    );
    expect(await screen.findAllByRole("radio")).toHaveLength(2);
  });

  it("does not ask whether a vehicle already off the road can be driven, and sends no answer", async () => {
    const { client, user } = open(false, true);
    await waitFor(() => expect(screen.queryByRole("radio")).toBeNull());
    await user.type(screen.getByLabelText("What is still wrong?"), "Pedal still soft");
    await user.click(screen.getByRole("button", { name: "Send it back" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).not.toHaveProperty("safetyCritical");
  });

  it("sends without a photo, and quotes the version only for the refusal", async () => {
    const driver = open(false, false);
    await fill(driver.user);
    await driver.user.click(screen.getByRole("button", { name: "Send it back" }));
    await waitFor(() => expect(driver.client.seen).toHaveLength(1));
    expect(driver.client.seen[0]).toMatchObject({ envelope: { sourceArtifactIds: [] } });
    expect(driver.client.seen[0]).not.toHaveProperty("envelope.expectedVersion");
    cleanup();

    const manager = open(true, false);
    await fill(manager.user);
    await manager.user.click(screen.getByRole("button", { name: i18n.t("commands.reject-work-order-completion.submit") }));
    await waitFor(() => expect(manager.client.seen).toHaveLength(1));
    expect(manager.client.seen[0]).toMatchObject({ envelope: { expectedVersion: 4 } });
  });
});
