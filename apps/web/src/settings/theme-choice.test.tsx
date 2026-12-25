// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanySettingsResponse, MeResponse, Role } from "@routiq/contracts";
import { MeCtx, useMe } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import type { CommandClient } from "../commands/instance.js";
import { i18n } from "../i18n/index.js";
import { errorMessage } from "../lib/error-message.js";
import { useCompanyTheme } from "../shell/company-theme.js";
import { companySettings } from "../test/company.js";
import { fakeClient } from "../test/form-harness.js";
import { CompanyThemePicker } from "./CompanyThemePicker.js";
import { ThemeProposal } from "./ThemeProposal.js";
import { useCompanySettings } from "./useCompanySettings.js";

const identity = { username: "awa", workspaceSlug: "ngwa" };
const shown = () => document.documentElement.dataset.theme;
let settings: CompanySettingsResponse;
let me: MeResponse;

function Shell({ client, page }: { client: CommandClient; page: "settings" | "dashboard" }) {
  const { data } = useMe();
  const read = useCompanySettings();
  useCompanyTheme(data);
  return (
    <MeCtx.Provider value={data}>
      {data !== undefined && <p>signed in</p>}
      {page === "dashboard" && <ThemeProposal client={client} />}
      {page === "settings" && read.data !== undefined && <CompanyThemePicker settings={read.data} client={client} />}
    </MeCtx.Provider>
  );
}

function open(page: "settings" | "dashboard", client: CommandClient) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Shell client={client} page={page} />
    </QueryClientProvider>,
  );
}

const as = (role: Role, theme?: CompanySettingsResponse["theme"]) => {
  settings = companySettings({ theme: theme ?? null });
  me = { role, enabledModules: ["CORE"], ...(theme && { companyTheme: theme }) } as unknown as MeResponse;
};
const picture = (name: string) => screen.findByRole("radio", { name });
const button = (name: string) => screen.getByRole("button", { name });

beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));
beforeEach(() => {
  localStorage.clear();
  sessionStore.save({ ...identity, token: "t", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal("fetch", (path: string) => Promise.resolve(Response.json(path === "/v1/me" ? me : settings)));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.logout(identity);
});

describe("CompanyThemePicker", () => {
  it("shows the four themes with the company's own chosen, and nothing to save yet", async () => {
    as("DIRECTOR", "OCEAN");
    open("settings", fakeClient());
    expect(((await picture("Ocean")) as HTMLInputElement).checked).toBe(true);
    expect(screen.getAllByRole("radio")).toHaveLength(4);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("tries a theme on the whole app; Cancel puts the old one back and sends nothing", async () => {
    as("DIRECTOR", "OCEAN");
    const client = fakeClient();
    open("settings", client);
    await userEvent.click(await picture("Plum"));
    expect(shown()).toBe("PLUM");
    await userEvent.click(button("Cancel"));
    expect(shown()).toBe("OCEAN");
    expect(client.seen).toHaveLength(0);
  });

  it("saves the tried theme at the version on screen and stays in it", async () => {
    as("DIRECTOR", "OCEAN");
    const client = fakeClient();
    open("settings", client);
    await userEvent.click(await picture("Forest"));
    const seen: (string | undefined)[] = [];
    const watch = new MutationObserver(() => seen.push(shown()));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    settings = { ...settings, theme: "FOREST", version: 8 };
    me = { ...me, companyTheme: "FOREST" };
    await userEvent.click(button("Save theme"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save theme" })).toBeNull());
    expect(client.seen[0]).toMatchObject({
      name: "set-company-theme",
      payload: { theme: "FOREST" },
      envelope: { expectedVersion: 7 },
    });
    watch.disconnect();
    expect(shown()).toBe("FOREST");
    expect(seen).not.toContain("OCEAN");
  });

  it("says why a theme was refused and keeps it tried", async () => {
    as("DIRECTOR", "OCEAN");
    open("settings", fakeClient({ ok: false, code: "ROLE_FORBIDDEN" }));
    await userEvent.click(await picture("Plum"));
    await userEvent.click(button("Save theme"));
    expect(await screen.findByText(errorMessage(i18n, "ROLE_FORBIDDEN"))).toBeTruthy();
    expect(shown()).toBe("PLUM");
    expect(button("Save theme")).toHaveProperty("disabled", false);
  });

  it("saves at the new version after someone else changed the settings", async () => {
    as("DIRECTOR", "OCEAN");
    const client = fakeClient({ ok: false, code: "VERSION_CONFLICT" });
    open("settings", client);
    await userEvent.click(await picture("Plum"));
    settings = { ...settings, version: 9 };
    await userEvent.click(button("Save theme"));
    expect(await screen.findByText(i18n.t("settings.theme.conflict"))).toBeTruthy();
    await waitFor(async () => {
      await userEvent.click(button("Save theme"));
      expect(client.seen.at(-1)?.envelope).toMatchObject({ expectedVersion: 9 });
    });
  });

  it("goes back to the company's theme when the page is left before saving", async () => {
    as("DIRECTOR", "OCEAN");
    const { rerender } = render(<p />);
    const queries = new QueryClient();
    const at = (page: "settings" | "dashboard") => (
      <QueryClientProvider client={queries}>
        <Shell client={fakeClient()} page={page} />
      </QueryClientProvider>
    );
    rerender(at("settings"));
    await userEvent.click(await picture("Plum"));
    rerender(at("dashboard"));
    expect(shown()).toBe("OCEAN");
  });
});

describe("ThemeProposal", () => {
  it.each(["DIRECTOR", "ADMIN"] as const)("asks the %s of a company that never chose", async (role) => {
    as(role);
    open("dashboard", fakeClient());
    expect(await screen.findByRole("heading", { name: "Choose the look of your app" })).toBeTruthy();
    expect(screen.getAllByRole("button").map((each) => each.textContent)).toEqual(["Keep ROUTIQ"]);
  });

  it.each([
    ["FINANCE", undefined],
    ["DRIVER", undefined],
    ["DIRECTOR", "ROUTIQ"],
    ["ADMIN", "PLUM"],
  ] as const)("does not ask the %s when the theme is %s", async (role, theme) => {
    as(role, theme);
    open("dashboard", fakeClient());
    await screen.findByText("signed in");
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("stores ROUTIQ when it is kept, and never asks again", async () => {
    as("DIRECTOR");
    const client = fakeClient();
    open("dashboard", client);
    const keep = await screen.findByRole("button", { name: "Keep ROUTIQ" });
    await waitFor(() => expect(keep).toHaveProperty("disabled", false));
    me = { ...me, companyTheme: "ROUTIQ" };
    await userEvent.click(keep);
    await waitFor(() => expect(screen.queryByRole("heading")).toBeNull());
    expect(client.seen[0]).toMatchObject({ payload: { theme: "ROUTIQ" }, envelope: { expectedVersion: 7 } });
  });

  it("tries a theme on the whole app, then stores it", async () => {
    as("ADMIN");
    const client = fakeClient();
    open("dashboard", client);
    await userEvent.click(await picture("Forest"));
    expect(shown()).toBe("FOREST");
    me = { ...me, companyTheme: "FOREST" };
    await userEvent.click(button("Use Forest"));
    await waitFor(() => expect(screen.queryByRole("heading")).toBeNull());
    expect(client.seen[0]).toMatchObject({ payload: { theme: "FOREST" } });
    expect(shown()).toBe("FOREST");
  });
});
