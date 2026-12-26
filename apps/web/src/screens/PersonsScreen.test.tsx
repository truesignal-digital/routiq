// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsePersonsParams } from "../activities/usePersons.js";
import { openSelect } from "../test-select.js";

/** One record per distinct query key — an unchanged key is a cache hit. */
const issuedQueries: UsePersonsParams[] = [];

const navigate = vi.fn();
vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  return { ...actual, useNavigate: () => navigate, Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) => <a href={to} {...rest}>{children}</a> };
});

const written: unknown[][][] = [];
vi.mock("write-excel-file/browser", () => ({
  default: (rows: ({ value: unknown } | null)[][]) => ({
    toFile: () => {
      written.push(rows.map((row) => row.map((cell) => cell?.value ?? null)));
      return Promise.resolve();
    },
  }),
}));

vi.mock("react-i18next", async () => {
  const actual = await vi.importActual("react-i18next");
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string) => key,
      i18n: { language: "fr", resolvedLanguage: "fr", exists: () => true, t: (k: string) => k },
    }),
    initReactI18next: { type: "3rdParty", init: () => {} },
  };
});

const persons = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    displayName: "Amadou Bello",
    personCode: "D-014",
    defaultRole: "DRIVER" as const,
    branchId: "22222222-2222-4222-8222-222222222222",
    active: true,
    loginPrincipalId: null,
    rowVersion: 1,
  },
  {
    id: "33333333-3333-4333-8333-333333333333",
    displayName: "Estelle Ngo",
    personCode: null,
    defaultRole: null,
    branchId: "22222222-2222-4222-8222-222222222222",
    active: false,
    loginPrincipalId: null,
    rowVersion: 1,
  },
  {
    id: "44444444-4444-4444-8444-444444444444",
    displayName: "Sali Ngono",
    personCode: "D-021",
    defaultRole: "DRIVER" as const,
    branchId: "22222222-2222-4222-8222-222222222222",
    active: true,
    loginPrincipalId: "55555555-5555-4555-8555-555555555555",
    login: {
      username: "sali",
      displayName: "Sali Ngono",
      role: "DRIVER" as const,
      branchScope: ["22222222-2222-4222-8222-222222222222"],
      active: true,
      rowVersion: 1,
    },
    rowVersion: 2,
  },
];

const members = [
  {
    principalId: "55555555-5555-4555-8555-555555555555",
    displayName: "Sali Ngono",
    username: "sali",
    role: "DRIVER" as const,
    branchScope: ["22222222-2222-4222-8222-222222222222"],
    status: "ACTIVE" as const,
    rowVersion: 1,
    createdAt: "2026-10-01T00:00:00.000Z",
  },
];

vi.mock("../members/useMembers.js", () => ({
  useMembers: () => ({
    data: { pages: [{ items: members, nextCursor: null }] },
    isError: false,
    isPending: false,
  }),
}));

/** The forms own the commands (PersonLoginForms.test.tsx); this screen only opens them. */
vi.mock("../members/PersonLoginForms.js", async () => {
  const actual = await vi.importActual<typeof import("../members/PersonLoginForms.js")>(
    "../members/PersonLoginForms.js",
  );
  return {
    ...actual,
    LinkPersonLoginForm: ({ person, logins }: { person: { displayName: string; loginPrincipalId: string | null }; logins: unknown[] }) => (
      <div role="dialog" aria-label={person.loginPrincipalId === null ? "link-person-login" : "relink-person-login"}>
        {person.displayName} · {logins.length}
      </div>
    ),
    UnlinkPersonLoginForm: ({ person, loginLabel }: { person: { displayName: string }; loginLabel: string }) => (
      <div role="dialog" aria-label="unlink-person-login">
        {person.displayName} · {loginLabel}
      </div>
    ),
  };
});

const Queries = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

let listed = persons;
const refetch = vi.fn();

vi.mock("../activities/usePersons.js", () => ({
  usePersons: (params: UsePersonsParams) => {
    const previous = issuedQueries[issuedQueries.length - 1];
    if (previous === undefined || JSON.stringify(previous) !== JSON.stringify(params)) {
      issuedQueries.push(params);
    }
    return {
      data: { items: listed },
      isError: false,
      isPending: false,
      refetch,
    };
  },
}));

vi.mock("../reference/asset-registration.js", () => ({
  useAssetRegistrationReference: () => ({
    data: { assetClasses: [], branches: [
        { id: "22222222-2222-4222-8222-222222222222", code: "DLA", name: "Douala" },
        { id: "77777777-7777-4777-8777-777777777777", code: "YDE", name: "Yaoundé" },
      ] },
    isError: false,
    isPending: false,
  }),
}));

/** The dialog owns the commands (AddMemberDialog.test.tsx). */
vi.mock("../members/AddMemberDialog.js", () => ({
  AddMemberDialog: ({ person }: { person: { displayName: string; defaultRole: string; rowVersion: number } }) => (
    <div role="dialog" aria-label="add-member">
      {person.displayName} · {person.defaultRole} · {person.rowVersion}
    </div>
  ),
}));

/** The form owns the command (RegisterPersonForm.test.tsx); this screen only opens it. */
vi.mock("../members/RegisterPersonForm.js", () => ({
  RegisterPersonForm: ({ onDone }: { onDone: () => void }) => (
    <div role="dialog" aria-label="register-person">
      <button type="button" onClick={onDone}>
        confirm
      </button>
    </div>
  ),
}));

vi.mock("../members/EditPersonForm.js", () => ({
  EditPersonForm: ({ person, branches, homeName }: { person: { displayName: string }; branches: { code: string }[]; homeName: string }) => (
    <div role="dialog" aria-label="edit-person">
      {person.displayName} · {homeName} · {branches.map(({ code }) => code).join("+")}
    </div>
  ),
}));

const me = {
  principalId: "66666666-6666-4666-8666-666666666666",
  role: "ADMIN" as const,
  branchScope: "ALL" as const,
  enabledModules: ["CORE", "ACTIVITIES"] as const,
};

vi.mock("../auth/me.js", async () => {
  const actual = await vi.importActual<typeof import("../auth/me.js")>("../auth/me.js");
  return { ...actual, useMeContext: () => meValue };
});

let meValue: unknown = me;

const { PersonsScreen } = await import("./PersonsScreen.js");

describe("PersonsScreen", () => {
  beforeEach(() => {
    issuedQueries.length = 0;
    written.length = 0;
    refetch.mockClear();
    meValue = me;
    listed = persons;
  });
  afterEach(cleanup);

  it("lists people with their code and role, and a status on every line", async () => {
    render(<PersonsScreen />, { wrapper: Queries });

    expect(await screen.findByText("Amadou Bello")).toBeTruthy();
    const amadou = screen.getByText("Amadou Bello").closest("tr")!;
    expect(within(amadou).getByText("D-014")).toBeTruthy();
    expect(within(amadou).getByText("persons.roles.DRIVER")).toBeTruthy();
    // A person with neither code nor job still reads as a row.
    expect(screen.getByText("Estelle Ngo")).toBeTruthy();
    expect(within(screen.getByText("Estelle Ngo").closest("tr")!).getByText("persons.inactive")).toBeTruthy();
    expect(within(amadou).getByText("persons.active")).toBeTruthy();
    expect(within(amadou).getByText("Douala")).toBeTruthy();
  });

  it("offers a manager the import from the list's menu, also while the list is empty, and Finance not", async () => {
    listed = [];
    render(<PersonsScreen />, { wrapper: Queries });
    await userEvent.click(await screen.findByRole("button", { name: "dataTable.listActions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "imports.action" }));
    expect(navigate).toHaveBeenCalledWith({ to: "/more/import", search: { kind: "PEOPLE" } });

    cleanup();
    meValue = { ...me, role: "FINANCE" };
    render(<PersonsScreen />, { wrapper: Queries });
    expect(screen.queryByRole("button", { name: "dataTable.listActions" })).toBeNull();
  });

  it("asks the server to search rather than narrowing the loaded page", async () => {
    render(<PersonsScreen />, { wrapper: Queries });
    await screen.findByText("Amadou Bello");

    await userEvent.type(
      screen.getByRole("searchbox", { name: "persons.searchPlaceholder" }),
      "bello",
    );

    await waitFor(() => {
      expect(issuedQueries.some((query) => query.search === "bello")).toBe(true);
    });
  });

  it("opens the form from the header, then reloads the list", async () => {
    render(<PersonsScreen />, { wrapper: Queries });

    await userEvent.click(await screen.findByRole("button", { name: "commands.register-person.label" }));
    await userEvent.click(await screen.findByRole("button", { name: "confirm" }));
    expect(refetch).toHaveBeenCalled();
  });

  it("offers one start when nobody is recorded, and nothing to search", async () => {
    listed = [];
    render(<PersonsScreen />, { wrapper: Queries });

    expect(await screen.findByText("persons.emptyHint")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "commands.register-person.label" }));
    expect(await screen.findByRole("dialog", { name: "register-person" })).toBeTruthy();
  });

  it("says a search found nobody, without calling the list empty", async () => {
    render(<PersonsScreen />, { wrapper: Queries });
    await screen.findByText("Amadou Bello");
    listed = [];
    await userEvent.type(screen.getByRole("searchbox", { name: "persons.searchPlaceholder" }), "zzz");

    expect(await screen.findByText("persons.noMatch")).toBeTruthy();
    expect(screen.queryByText("persons.emptyHint")).toBeNull();
  });

  it.each(["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"])(
    "%s reads the list but is offered no way to add",
    async (role) => {
      meValue = { role, enabledModules: ["CORE", "ACTIVITIES"] };
      render(<PersonsScreen />, { wrapper: Queries });

      expect(await screen.findByText("Amadou Bello")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "commands.register-person.label" })).toBeNull();
    },
  );

  function rowMenuOrNull(name: string): HTMLElement | null {
    const row = screen.getByText(name).closest("tr");
    if (row === null) throw new Error(`No row for ${name}`);
    return within(row).queryByRole("button", { name: "dataTable.actions" });
  }

  it("offers the Administrateur to link a login to a person who has none (#569)", async () => {
    render(<PersonsScreen />, { wrapper: Queries });

    await screen.findByText("Amadou Bello");
    await userEvent.click(rowMenuOrNull("Amadou Bello")!);
    await userEvent.click(await screen.findByRole("menuitem", { name: "commands.link-person-login.label" }));

    const dialog = await screen.findByRole("dialog", { name: "link-person-login" });
    // Sali's login is held by Sali's person, so nothing is free for Amadou.
    expect(dialog.textContent).toBe("Amadou Bello · 0");
  });

  it("starts a person's own login from their line", async () => {
    render(<PersonsScreen />, { wrapper: Queries });
    await screen.findByText("Amadou Bello");
    await userEvent.click(rowMenuOrNull("Amadou Bello")!);
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["commands.update-person.label", "commands.add-member.person.label", "commands.link-person-login.label"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "commands.add-member.person.label" }));

    expect((await screen.findByRole("dialog", { name: "add-member" })).textContent).toBe("Amadou Bello · DRIVER · 1");
  });

  it("shows a linked person's login, and offers to change or unlink it", async () => {
    render(<PersonsScreen />, { wrapper: Queries });

    expect(await screen.findByText("persons.columns.login")).toBeTruthy();
    const row = screen.getByText("Sali Ngono").closest("tr")!;
    expect(within(row).getByText("sali")).toBeTruthy();

    await userEvent.click(rowMenuOrNull("Sali Ngono")!);
    expect(await screen.findByRole("menuitem", { name: "commands.link-person-login.relink.label" })).toBeTruthy();
    await userEvent.click(screen.getByRole("menuitem", { name: "commands.unlink-person-login.label" }));

    const dialog = await screen.findByRole("dialog", { name: "unlink-person-login" });
    expect(dialog.textContent).toBe("Sali Ngono · sali");
  });

  it("offers no login action on an inactive person", async () => {
    render(<PersonsScreen />, { wrapper: Queries });
    await screen.findByText("Estelle Ngo");

    await userEvent.click(rowMenuOrNull("Estelle Ngo")!);
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
      "commands.update-person.label",
    ]);
  });

  it.each(["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"])(
    "%s sees no login column and no login action",
    async (role) => {
      meValue = { ...me, role };
      render(<PersonsScreen />, { wrapper: Queries });
      await screen.findByText("Amadou Bello");

      expect(screen.queryByText("persons.columns.login")).toBeNull();
      expect(rowMenuOrNull("Amadou Bello")).toBeNull();
    },
  );

  it("asks the server for the people without a login", async () => {
    render(<PersonsScreen />, { wrapper: Queries });
    await screen.findByText("Amadou Bello");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await openSelect(user, await screen.findByRole("combobox", { name: "persons.columns.login" }));
    await user.click(await screen.findByRole("option", { name: "persons.noLogin" }));

    await waitFor(() => expect(issuedQueries.some((query) => query.hasLogin === false)).toBe(true));
  });

  it("reads a person in the side panel, then edits them with the branches this Administrator may give", async () => {
    meValue = { ...me, branchScope: ["22222222-2222-4222-8222-222222222222"] };
    render(<PersonsScreen />, { wrapper: Queries });
    await userEvent.click(await screen.findByRole("button", { name: "Amadou Bello" }));
    const panel = await screen.findByRole("dialog", { name: "Amadou Bello" });
    expect(within(panel).queryByRole("textbox")).toBeNull();
    await userEvent.click(within(panel).getByRole("button", { name: "commands.update-person.label" }));

    expect((await screen.findByRole("dialog", { name: "edit-person" })).textContent).toBe("Amadou Bello · Douala · DLA");
  });

  it("creates a person's login from the side panel, only when they have none", async () => {
    render(<PersonsScreen />, { wrapper: Queries });
    await userEvent.click(await screen.findByRole("button", { name: "Sali Ngono" }));
    const linked = await screen.findByRole("dialog", { name: "Sali Ngono" });
    expect(within(linked).queryByRole("button", { name: "commands.add-member.person.label" })).toBeNull();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(await screen.findByRole("button", { name: "Amadou Bello" }));
    const panel = await screen.findByRole("dialog", { name: "Amadou Bello" });
    await userEvent.click(within(panel).getByRole("button", { name: "commands.add-member.person.label" }));

    expect((await screen.findByRole("dialog", { name: "add-member" })).textContent).toBe("Amadou Bello · DRIVER · 1");
  });

  it("exports the columns on screen, and tells Finance nothing about logins", async () => {
    meValue = { ...me, role: "FINANCE" };
    render(<PersonsScreen />, { wrapper: Queries });
    await screen.findByText("Amadou Bello");
    await userEvent.click(screen.getByRole("button", { name: "dataTable.listActions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "dataTable.export" }));
    await waitFor(() => expect(written).toHaveLength(1));

    expect(written[0]![0]).not.toContain("persons.columns.login");
    expect(written[0]).toContainEqual(["Amadou Bello", "persons.roles.DRIVER", "Douala", "D-014", "persons.active"]);
    expect(JSON.stringify(written[0])).not.toContain("sali");
  });

  // With Trips off the shell never opens this screen: modules/manifests.test.tsx.
});
