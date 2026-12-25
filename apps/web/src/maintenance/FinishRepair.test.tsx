// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FormDialog } from "@/components/command-form.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { FinishRepair } from "./FinishRepair.js";

const session = { username: "herve", workspaceSlug: "ngwa" };
const branch = { id: "00000000-0000-4000-8000-0000000000b1", code: "DLA", name: "Douala" };
const repair = {
  id: "00000000-0000-4000-8000-0000000000a1",
  number: 7,
  status: "APPROVED",
  description: "Front brakes",
  asset: { id: "00000000-0000-4000-8000-000000000004", assetCode: "VH003", registrationNumber: "LT 482 AB" },
  branch,
  expectedCostMinor: 45_000,
  actualCostMinor: null,
  declaredCostMinor: null,
  costOutcome: null,
  costToCome: null,
  currency: "XAF",
  issue: null,
  createdAt: "2026-09-29T08:00:00.000Z",
  completedAt: null,
  cancelledAt: null,
  rejectedAt: null,
  rejectedBy: null,
  rowVersion: 3,
};

const asked: string[] = [];
let listed: () => Response;

beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));
beforeEach(() => {
  asked.length = 0;
  sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal("fetch", async (url: string) => {
    if (!url.startsWith("/v1/work-orders?")) return new Response("{}", { status: 404 });
    asked.push(url);
    return listed();
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.logout(session);
});

function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <FormDialog open onClose={vi.fn()}>
        <FinishRepair surface="panel" onDone={vi.fn()} onDismiss={vi.fn()} />
      </FormDialog>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe("I finished a repair", () => {
  it("lists the repairs in progress, opens the one picked, and leads back", async () => {
    listed = () => Response.json({ items: [repair], nextCursor: null });
    const user = open();
    await user.click(await screen.findByRole("button", { name: /Front brakes.*LT 482 AB/ }));
    expect(asked[0]).toContain("status=APPROVED");

    await user.click(await screen.findByRole("button", { name: "Back to Repairs in progress" }));
    expect(await screen.findByRole("dialog", { name: "Which repair is finished?" })).toBeTruthy();
  });

  it("starts the repair that is not in the list, and leads back", async () => {
    listed = () => Response.json({ items: [repair], nextCursor: null });
    const user = open();
    await user.click(await screen.findByRole("button", { name: /^It is not in the list/ }));
    expect(await screen.findByRole("dialog", { name: "Create work order" })).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Back to Repairs in progress" }));
    expect(await screen.findByRole("dialog", { name: "Which repair is finished?" })).toBeTruthy();
  });

  it("says no repair is in progress", async () => {
    listed = () => Response.json({ items: [], nextCursor: null });
    open();
    expect(await screen.findByText("No repair is in progress.")).toBeTruthy();
  });

  it("offers to try again when the list does not arrive", async () => {
    listed = () => new Response("{}", { status: 503 });
    const user = open();
    const retry = await screen.findByRole("button", { name: "Try again" });
    listed = () => Response.json({ items: [repair], nextCursor: null });
    await user.click(retry);
    expect(await screen.findByRole("button", { name: /Front brakes/ })).toBeTruthy();
  });
});
