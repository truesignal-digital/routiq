// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { I18nextProvider } from "react-i18next";
import { MeCtx, type MeContext } from "../auth/me.js";
import { i18n } from "../i18n/index.js";
import { LANGUAGE_STORAGE_KEY } from "../i18n/language.js";
import { MySettingsScreen } from "./MySettingsScreen.js";

const me: MeContext = {
  workspaceId: "11111111-1111-4111-8111-111111111111",
  principalId: "22222222-2222-4222-8222-222222222222",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  displayName: "Sali Ahmadou",
  workspaceName: "Transports Ngwa",
  role: "DRIVER",
  branchScope: "ALL",
  enabledModules: ["CORE"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
};

function renderSettings(value: MeContext = me) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>
        <MeCtx.Provider value={value}>
          <MySettingsScreen />
        </MeCtx.Provider>
      </I18nextProvider>
    </QueryClientProvider>,
  );
}

afterEach(async () => {
  cleanup();
  localStorage.clear();
  await i18n.changeLanguage("fr-CM");
});

describe("My settings", () => {
  it("says who you are and where you work", async () => {
    renderSettings();
    expect(await screen.findByRole("heading", { level: 1, name: "Mes réglages" })).toBeTruthy();
    expect(screen.getByText("Sali Ahmadou")).toBeTruthy();
    expect(screen.getByText("Transports Ngwa")).toBeTruthy();
    expect(screen.getByText("Chauffeur")).toBeTruthy();
    expect(screen.getByText("Toutes les agences")).toBeTruthy();
  });

  it.each([
    ["DIRECTOR", "Seul ROUTIQ peut changer votre nom, votre rôle ou vos agences."],
    ["ADMIN", "Seule la Direction peut changer votre nom, votre rôle ou vos agences."],
    ["FINANCE", "Seule la Direction peut changer votre nom, votre rôle ou vos agences."],
    ["DRIVER", "Seul un administrateur ou la Direction peut changer votre nom, votre rôle ou vos agences."],
  ] as const)("tells a %s who may change their name, role and branches", async (role, sentence) => {
    renderSettings({ ...me, role });
    expect(await screen.findByText(sentence)).toBeTruthy();
  });

  it("remembers the language picked here for the next load, on this device", async () => {
    renderSettings();

    await userEvent.click(await screen.findByRole("radio", { name: "English" }));
    expect(await screen.findByRole("heading", { name: "Language" })).toBeTruthy();
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
    expect((screen.getByRole("radio", { name: "English" }) as HTMLInputElement).checked).toBe(true);

    await userEvent.click(screen.getByRole("radio", { name: "Français" }));
    expect(await screen.findByRole("heading", { name: "Langue" })).toBeTruthy();
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("fr-CM");
  });

  it("offers Light, Dark and Same as this device under Appearance", async () => {
    await i18n.changeLanguage("en");
    renderSettings();
    const group = await screen.findByRole("group", { name: "Appearance" });
    expect([...group.querySelectorAll("label")].map((option) => option.textContent)).toEqual([
      "Light",
      "Dark",
      "Same as this device",
    ]);
  });

  it("names the version at the foot, so a tester can say which one they used", async () => {
    const meta = Object.assign(document.createElement("meta"), { name: "routiq-version", content: "v0.5.0" });
    document.head.append(meta);
    try {
      renderSettings();
      expect(await screen.findByText("par ROUTIQ · v0.5.0")).toBeTruthy();
    } finally {
      meta.remove();
    }
  });

  it("has no Sign out of its own: that lives in the name menu", async () => {
    await i18n.changeLanguage("en");
    renderSettings();
    await screen.findByRole("heading", { name: "My settings" });
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  });

  it("opens Change my PIN from the settings, on the member's own login", async () => {
    renderSettings();
    await userEvent.click(await screen.findByRole("button", { name: "Changer mon code PIN" }));
    expect(await screen.findByLabelText(/^Code PIN actuel/)).toBeTruthy();
  });
});
