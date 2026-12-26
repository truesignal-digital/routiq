// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { sessionStore } from "@/auth/store.js";
import { i18n } from "@/i18n/index.js";
import { CompanySignInLink } from "./CompanySignInLink.js";

const admin = { username: "sali", workspaceSlug: "sotrafret" };
const LINK = `${window.location.origin}/login?company=sotrafret`;

beforeAll(async () => void (await i18n.changeLanguage("en")));
afterAll(async () => void (await i18n.changeLanguage("fr-CM")));
beforeEach(() => void sessionStore.save({ ...admin, token: "t", expiresAt: "2099-01-01T00:00:00Z" }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStore.logout(admin);
});

it("copies this company's sign-in address and says so", async () => {
  const user = userEvent.setup();
  render(<CompanySignInLink />);
  expect(screen.getByText(LINK)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Copy the link" }));
  expect(await screen.findByRole("button", { name: "Link copied" })).toBeTruthy();
  expect(await navigator.clipboard.readText()).toBe(LINK);
});

it("says to copy it by hand when the browser refuses", async () => {
  const user = userEvent.setup();
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
  render(<CompanySignInLink />);
  await user.click(screen.getByRole("button", { name: "Copy the link" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not copy. Select the link and copy it.");
});
