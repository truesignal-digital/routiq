import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import fr from "../i18n/locales/fr.json";
import { company } from "../test/company";
import { answers, button, callsTo, fakeServer, open, refusal, signedIn } from "../test/console";

const LIST = "/v1/workspaces";
const page = (items: unknown[], nextCursor: string | null = null) => ({ status: 200, body: { items, nextCursor } });

fakeServer();

beforeEach(() => {
  answers["/v1/session"] = signedIn;
});

describe("the companies", () => {
  it("each show their type, the modules that are on and their open agencies", async () => {
    answers[LIST] = page([
      company({
        modules: company().modules.map((module) => ({
          ...module,
          enabled: ["ASSETS", "FINANCE", "INVENTORY"].includes(module.code),
        })),
      }),
      company({
        slug: "transports-exemple",
        name: "Transports Exemple",
        presets: [],
        branches: ["Douala", "Yaoundé", "Garoua", "Maroua", "Kribi"].map((name) => ({ code: name, name, active: true })),
      }),
      company({ slug: "vide", name: "Vide", branches: [] }),
    ]);
    open("/");
    const first = within(await screen.findByRole("row", { name: /^Voyages Kamer/ }));
    expect(first.getByRole("link", { name: "Voyages Kamer" }).getAttribute("href")).toBe("/companies/voyages-kamer");
    expect(first.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
      "Voyages Kamervoyages-kamer",
      fr.types.PASSENGER_TRANSPORT,
      "Douala",
      "Véhicules, Finances et Stock",
    ]);
    expect(screen.getAllByRole("columnheader").map((head) => head.textContent)).toEqual([
      fr.companies.company,
      fr.companies.type,
      fr.companies.agencies,
      fr.companies.modules,
    ]);
    expect(document.title).toBe("Entreprises · Console ROUTIQ");
    const second = within(screen.getByRole("row", { name: /^Transports Exemple/ }));
    expect(second.getByText(fr.types.none)).toBeTruthy();
    expect(second.getByText("Douala, Yaoundé, Garoua et 2 autres")).toBeTruthy();
    expect(within(screen.getByRole("row", { name: /^Vide/ })).getByText(fr.companies.noAgency)).toBeTruthy();
  });

  it("open on their own page", async () => {
    answers[LIST] = page([company()]);
    answers[`${LIST}/voyages-kamer`] = { status: 200, body: company() };
    answers[`${LIST}/voyages-kamer/changes`] = page([]);
    const user = open("/");
    await user.click(await screen.findByRole("link", { name: "Voyages Kamer" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Voyages Kamer" })).toBeTruthy();
    expect(window.location.pathname).toBe("/companies/voyages-kamer");
    const menu = within(screen.getByRole("navigation", { name: fr.shell.navigation }));
    expect(menu.getByRole("link", { name: fr.companies.title }).getAttribute("aria-current")).toBe("true");
    expect(await screen.findByText(fr.company.changes.empty)).toBeTruthy();
  });

  it("come a page at a time, and keep the first when the next one fails", async () => {
    answers[LIST] = page([company()], "next");
    answers[`${LIST}?cursor=next`] = "offline";
    const user = open("/");
    await user.click(await screen.findByRole("button", { name: fr.companies.more }));
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.UNREACHABLE);
    expect(screen.getByRole("link", { name: "Voyages Kamer" })).toBeTruthy();
    answers[`${LIST}?cursor=next`] = page([company({ slug: "autre", name: "Autre" })]);
    await user.click(button(fr.common.retry));
    expect(await screen.findByRole("link", { name: "Autre" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Voyages Kamer" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: fr.companies.more })).toBeNull();
    expect(callsTo(LIST)).toHaveLength(1);
  });

  it("say how one is created when there is none", async () => {
    open("/");
    expect(await screen.findByText(fr.companies.empty)).toBeTruthy();
    expect(screen.getByText(fr.companies.emptyHint)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("offer a retry when they cannot be read", async () => {
    answers[LIST] = refusal(500, "INTERNAL");
    const user = open("/");
    expect((await screen.findByRole("alert")).textContent).toContain(fr.errors.INTERNAL);
    expect(screen.queryByText(fr.companies.empty)).toBeNull();
    answers[LIST] = page([company()]);
    await user.click(button(fr.common.retry));
    expect(await screen.findByRole("link", { name: "Voyages Kamer" })).toBeTruthy();
  });
});
