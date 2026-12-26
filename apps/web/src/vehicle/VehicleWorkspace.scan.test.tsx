// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../auth/store.js";
import { ASSET_ID } from "./test/fixtures.js";
import { closeVehicle, identity, openVehicle } from "./test/harness.js";

vi.mock("../commands/instance.js", async () => {
  const { createCommandClient } = await import("../commands/client.js");
  const { CommandStatusStore } = await import("../commands/store.js");
  const { sessionStore: store } = await import("../auth/store.js");
  const commandStatusStore = new CommandStatusStore();
  return {
    commandStatusStore,
    commandClient: createCommandClient({
      store: commandStatusStore,
      getToken: () => store.getToken(),
      fetchImpl: (input, init) => globalThis.fetch(input, init),
    }),
  };
});

const COMPANY = identity.workspaceSlug;
const SCANNED = `/assets/${ASSET_ID}?company=${COMPANY}`;

afterEach(async () => {
  cleanup();
  const active = sessionStore.getActive();
  if (active !== undefined) sessionStore.logout(active);
  vi.restoreAllMocks();
  await closeVehicle();
});

/** The device remembers this person from before; `undefined` is a phone never used for the app. */
function remembered(last: { username: string; workspaceSlug: string } | undefined) {
  vi.spyOn(sessionStore, "getLastIdentity").mockReturnValue(last);
}

async function signIn(username: string, company?: string) {
  const user = userEvent.setup();
  if (company !== undefined) {
    const field = await screen.findByLabelText("Company code");
    await user.clear(field);
    await user.type(field, company);
  }
  const name = await screen.findByLabelText("Username");
  await user.clear(name);
  await user.type(name, username);
  await user.type(screen.getByLabelText("PIN code"), "4821");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  return user;
}

const vehicleOpens = () => screen.findByRole("heading", { level: 1, name: /VH003|LT 482 AB/ });

describe("a scanned vehicle opens after sign-in (#768)", () => {
  it("on a phone nobody has used, with the company already filled in", async () => {
    remembered(undefined);
    const { router } = await openVehicle(SCANNED, { role: "ADMIN", signedOut: true, members: { amina: "ADMIN" } });
    expect(((await screen.findByLabelText("Company code")) as HTMLInputElement).value).toBe(COMPANY);
    await signIn("amina");
    await vehicleOpens();
    expect(router.state.location.href).toBe(SCANNED);
  });

  it("for someone other than the last person on the phone", async () => {
    remembered({ username: "herve", workspaceSlug: COMPANY });
    const { router } = await openVehicle(SCANNED, { role: "ADMIN", signedOut: true, members: { amina: "ADMIN" } });
    await signIn("amina");
    await vehicleOpens();
    expect(router.state.location.href).toBe(SCANNED);
  });

  it("after the person chooses their own PIN", async () => {
    remembered(undefined);
    const { router } = await openVehicle(SCANNED, {
      role: "ADMIN",
      signedOut: true,
      members: { amina: "ADMIN" },
      pinChangeRequired: true,
    });
    const user = await signIn("amina");
    await user.type(await screen.findByLabelText("Current PIN"), "4821");
    await user.type(screen.getByLabelText("New PIN"), "905173");
    await user.type(screen.getByLabelText("New PIN again"), "905173");
    await user.click(screen.getByRole("button", { name: "Change PIN" }));
    await vehicleOpens();
    expect(router.state.location.href).toBe(SCANNED);
  });

  it("scanned while the app still waits for a PIN to be chosen", async () => {
    const { router } = await openVehicle(SCANNED, { role: "ADMIN", pinChangeRequired: true });
    await screen.findByLabelText("Current PIN");
    expect(router.state.location.search).toEqual({ redirect: SCANNED });
  });

  // The router reads an all-digit value as a number, which is no page.
  it("and a damaged link still opens sign-in", async () => {
    remembered(undefined);
    await openVehicle("/login?redirect=2024", { role: "ADMIN", signedOut: true });
    expect(await screen.findByLabelText("Company code")).toBeTruthy();
  });

  it("but never the page the last person left, for someone else", async () => {
    remembered({ username: "herve", workspaceSlug: COMPANY });
    const { router } = await openVehicle(`/assets/${ASSET_ID}/money?company=${COMPANY}`, {
      role: "ADMIN",
      signedOut: true,
      members: { amina: "ADMIN" },
    });
    await signIn("amina", COMPANY);
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  // The router reads an all-digit company code as a number.
  it.each(["autre-societe", "2024"])("says so when the code is another company's (%s)", async (other) => {
    remembered(undefined);
    await openVehicle(`/assets/${ASSET_ID}?company=${other}`, {
      role: "ADMIN",
      signedOut: true,
      members: { amina: "ADMIN" },
      assetStatus: 404,
    });
    await signIn("amina", COMPANY);
    expect(await screen.findByText(new RegExp(`This link is for another company.*company code ${other}\\.`))).toBeTruthy();
  });

  it("keeps the ordinary not-found message for a vehicle of this company", async () => {
    await openVehicle(SCANNED, { role: "ADMIN", assetStatus: 404 });
    expect(await screen.findByText("This vehicle does not exist or is outside your branches.")).toBeTruthy();
  });
});
