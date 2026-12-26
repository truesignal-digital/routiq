// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemberListItem } from "@routiq/contracts";
import type { UseMembersParams } from "../members/useMembers.js";
import { openSelect } from "../test-select.js";

/** One record per distinct query key — an unchanged key is a cache hit. */
const issuedQueries: UseMembersParams[] = [];
/** Whether the screen let the members read run, on its latest render. */
let membersEnabled: boolean | undefined;

vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  return { ...actual, Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) => <a href={to} {...rest}>{children}</a> };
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
      i18n: {
        language: "fr",
        resolvedLanguage: "fr",
        exists: () => true,
        t: (key: string) => key,
      },
    }),
    initReactI18next: { type: "3rdParty", init: () => {} },
  };
});

const members: MemberListItem[] = [
  {
    principalId: "11111111-1111-4111-8111-111111111111",
    displayName: "Amina Fotso",
    username: "amina",
    role: "DIRECTOR",
    branchScope: "ALL",
    status: "ACTIVE",
    rowVersion: 3,
    createdAt: "2026-06-01T08:00:00.000Z",
  },
  {
    principalId: "22222222-2222-4222-8222-222222222222",
    displayName: "Estelle Ngo",
    username: "estelle",
    role: "DRIVER",
    branchScope: ["branch-yde"],
    status: "DEACTIVATED",
    rowVersion: 5,
    createdAt: "2026-06-02T08:00:00.000Z",
  },
  {
    principalId: "33333333-3333-4333-8333-333333333333",
    displayName: "Brice Ekane",
    username: "brice",
    role: "FINANCE",
    branchScope: ["branch-dla"],
    status: "ACTIVE",
    rowVersion: 1,
    createdAt: "2026-06-03T08:00:00.000Z",
  },
  {
    principalId: "44444444-4444-4444-8444-444444444444",
    displayName: "Carine Mbida",
    username: "carine",
    role: "ADMIN",
    branchScope: ["branch-dla"],
    status: "ACTIVE",
    rowVersion: 1,
    createdAt: "2026-06-04T08:00:00.000Z",
  },
  {
    principalId: "55555555-5555-4555-8555-555555555555",
    displayName: "Didier Talla",
    username: "didier",
    role: "DRIVER",
    branchScope: ["branch-dla"],
    status: "ACTIVE",
    rowVersion: 1,
    createdAt: "2026-06-05T08:00:00.000Z",
  },
  {
    principalId: "66666666-6666-4666-8666-666666666666",
    displayName: "Eric Fouda",
    username: "eric",
    role: "TECHNICIAN",
    branchScope: ["branch-yde"],
    status: "ACTIVE",
    rowVersion: 1,
    createdAt: "2026-06-06T08:00:00.000Z",
  },
];

const refetch = vi.fn();
const fetchNextPage = vi.fn();

vi.mock("../members/useMembers.js", () => ({
  useMembers: (params: UseMembersParams, options?: { enabled?: boolean }) => {
    membersEnabled = options?.enabled;
    const previous = issuedQueries[issuedQueries.length - 1];
    if (previous === undefined || JSON.stringify(previous) !== JSON.stringify(params)) {
      issuedQueries.push(params);
    }
    return {
      data: { pages: [{ items: members, nextCursor: null }] },
      isError: false,
      isPending: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage,
      refetch,
    };
  },
}));

vi.mock("../reference/asset-registration.js", () => ({
  useAssetRegistrationReference: () => ({
    data: {
      assetClasses: [],
      branches: [
        { id: "branch-dla", code: "DLA", name: "Douala" },
        { id: "branch-yde", code: "YDE", name: "Yaoundé" },
      ],
    },
    isError: false,
    isPending: false,
  }),
}));

/** The dialogs own the commands; this screen only owns opening them. */
vi.mock("../members/AddMemberDialog.js", () => ({
  AddMemberDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="add-member" /> : null,
}));

vi.mock("../components/record-history-sheet.js", () => ({
  RecordHistorySheet: ({ entityType, entityId }: { entityType: string; entityId: string }) => (
    <div role="dialog" aria-label={`history-${entityType}`}>
      {entityId}
    </div>
  ),
}));

vi.mock("../members/MemberActionDialog.js", async () => {
  const actual =
    await vi.importActual<typeof import("../members/MemberActionDialog.js")>(
      "../members/MemberActionDialog.js",
    );
  return {
    ...actual,
    MemberActionDialog: ({ action, member }: { action: string; member: MemberListItem }) => (
      <div role="dialog" aria-label="member-action">
        <span>{action}</span>
        <span>{member.displayName}</span>
      </div>
    ),
  };
});

const director = {
  principalId: "11111111-1111-4111-8111-111111111111",
  role: "DIRECTOR" as const,
  branchScope: "ALL" as const,
  enabledModules: ["CORE"] as const,
};
/** An Administrateur of Douala, listed as Carine. */
const doualaAdmin = {
  principalId: "44444444-4444-4444-8444-444444444444",
  role: "ADMIN" as const,
  branchScope: ["branch-dla"],
  enabledModules: ["CORE"] as const,
};
let meValue: unknown = director;

vi.mock("../auth/me.js", async () => {
  const actual = await vi.importActual<typeof import("../auth/me.js")>("../auth/me.js");
  return { ...actual, useMeContext: () => meValue };
});

vi.mock("../members/EditMemberForm.js", () => ({
  EditMemberForm: ({ member }: { member: MemberListItem }) => (
    <div role="dialog" aria-label="edit-member">
      {member.displayName}
    </div>
  ),
}));

/** jsdom never matches a width query; the table needs a nudge to render desktop. */
function mockDesktop() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

const { UsersScreen } = await import("./UsersScreen.js");

/** The ⋯ menu on one member's row, or null when the row offers none. */
function rowMenu(name: string): HTMLElement {
  const row = screen.getByText(name).closest("tr");
  if (row === null) throw new Error(`No row for ${name}`);
  return within(row).getByRole("button", { name: "dataTable.actions" });
}

/** What a row's menu offers; the menu is closed again. */
async function offered(name: string): Promise<Array<string | null>> {
  await userEvent.click(rowMenu(name));
  const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
  return items;
}

describe("UsersScreen", () => {
  beforeEach(() => {
    issuedQueries.length = 0;
    written.length = 0;
    membersEnabled = undefined;
    vi.clearAllMocks();
    meValue = director;
    mockDesktop();
  });
  afterEach(cleanup);

  it("lists members with their login, role and branches, and a status on every line", async () => {
    render(<UsersScreen />);

    expect(await screen.findByText("Amina Fotso")).toBeTruthy();
    expect(screen.getByText("amina")).toBeTruthy();
    expect(screen.getByText("users.roles.DIRECTOR")).toBeTruthy();
    expect(screen.getAllByText("users.status.ACTIVE")).toHaveLength(5);
    // A scoped membership prints branch names, not the ids it stores.
    expect(screen.getAllByText("Yaoundé").length).toBeGreaterThan(0);
    expect(screen.getByText("users.status.DEACTIVATED")).toBeTruthy();
  });

  it.each(["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"])(
    "shows %s the reason rather than the workspace's usernames",
    async (role) => {
    meValue = { ...director, role, enabledModules: ["CORE", "ACTIVITIES"] };
    render(<UsersScreen />);

    expect(await screen.findByText("persons.title")).toBeTruthy();
    expect(screen.getByText("errors.ROLE_FORBIDDEN")).toBeTruthy();
    expect(screen.queryByText("Amina Fotso")).toBeNull();
    expect(screen.queryByText("amina")).toBeNull();
    expect(screen.queryByRole("button", { name: "commands.add-member.label" })).toBeNull();
    },
  );

  it.each(["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"])(
    "never asks the server for members as %s, who would be refused (#600)",
    async (role) => {
      meValue = { ...director, role, enabledModules: ["CORE", "ACTIVITIES"] };
      render(<UsersScreen />);

      expect(await screen.findByText("errors.ROLE_FORBIDDEN")).toBeTruthy();
      expect(membersEnabled).toBe(false);
    },
  );

  it("waits for the signed-in role before asking for members", () => {
    meValue = undefined;
    render(<UsersScreen />);
    expect(membersEnabled).toBe(false);
  });

  it.each([
    ["DIRECTOR", director],
    ["ADMIN", doualaAdmin],
  ])("asks the server for members as %s", async (_role, actor) => {
    meValue = actor;
    render(<UsersScreen />);

    expect(await screen.findByText("Amina Fotso")).toBeTruthy();
    expect(membersEnabled).toBe(true);
  });

  it("lists everyone, former users included, and lets the server narrow by status", async () => {
    render(<UsersScreen />);
    await screen.findByText("Amina Fotso");
    expect(issuedQueries[0]).toEqual({ includeDeactivated: true, sort: "displayName:asc" });

    const user = userEvent.setup();
    await openSelect(user, screen.getByRole("combobox", { name: "users.columns.status" }));
    await user.click(await screen.findByRole("option", { name: "users.status.DEACTIVATED" }));

    await waitFor(() =>
      expect(issuedQueries.at(-1)).toEqual({ status: "DEACTIVATED", sort: "displayName:asc" }),
    );
  });

  it("asks the server for one branch's users", async () => {
    render(<UsersScreen />);
    await screen.findByText("Amina Fotso");
    const user = userEvent.setup();
    await openSelect(user, screen.getByRole("combobox", { name: "users.filters.branch" }));
    await user.click(await screen.findByRole("option", { name: "Yaoundé" }));

    await waitFor(() => expect(issuedQueries.at(-1)).toMatchObject({ branchId: "branch-yde" }));
  });

  it("exports what the list shows, and no PIN or identifier", async () => {
    render(<UsersScreen />);
    await screen.findByText("Amina Fotso");
    await userEvent.click(screen.getByRole("button", { name: "dataTable.listActions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "dataTable.export" }));
    await waitFor(() => expect(written).toHaveLength(1));

    expect(written[0]![0]).toEqual([
      "users.columns.displayName",
      "users.columns.role",
      "users.columns.branchScope",
      "users.columns.username",
      "users.columns.status",
    ]);
    expect(written[0]).toContainEqual(["Estelle Ngo", "users.roles.DRIVER", "Yaoundé", "estelle", "users.status.DEACTIVATED"]);
    expect(written[0]).toHaveLength(members.length + 1);
  });

  it("reads a user in the side panel, and opens the form in a dialog", async () => {
    render(<UsersScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Didier Talla" }));

    const panel = await screen.findByRole("dialog", { name: "Didier Talla" });
    expect(within(panel).getByText("didier")).toBeTruthy();
    expect(within(panel).queryByRole("textbox")).toBeNull();
    await userEvent.click(within(panel).getByRole("button", { name: "commands.update-member-role.label" }));
    expect((await screen.findByRole("dialog", { name: "edit-member" })).textContent).toBe("Didier Talla");
  });

  it("says why a Director's own line cannot be changed here", async () => {
    render(<UsersScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Amina Fotso" }));

    const panel = await screen.findByRole("dialog", { name: "Amina Fotso" });
    expect(within(panel).getByText("users.panel.readOnly.director")).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "commands.update-member-role.label" })).toBeNull();
  });

  it("offers a deactivated member reactivation, and nothing that assumes a login", async () => {
    render(<UsersScreen />);
    await screen.findByText("Estelle Ngo");

    await userEvent.click(rowMenu("Estelle Ngo"));

    expect(await screen.findByRole("menuitem", { name: "commands.reactivate-member.label" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "commands.deactivate-member.label" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "commands.reset-member-pin.label" })).toBeNull();
  });

  it("opens the action dialog on the row the admin chose", async () => {
    render(<UsersScreen />);
    await screen.findByText("Amina Fotso");

    await userEvent.click(rowMenu("Brice Ekane"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "commands.reset-member-pin.label" }));

    const dialog = await screen.findByRole("dialog", { name: "member-action" });
    expect(dialog.textContent).toContain("pin");
    expect(dialog.textContent).toContain("Brice Ekane");
  });

  it("lets the Director manage every row but a Director's, their own included", async () => {
    render(<UsersScreen />);
    await screen.findByText("Amina Fotso");

    for (const name of ["Brice Ekane", "Carine Mbida", "Didier Talla", "Eric Fouda"]) {
      expect((await offered(name)).length).toBeGreaterThan(1);
    }
    // Direction is appointed by the vendor, never managed from Users (ADR-0009).
    expect(await offered("Amina Fotso")).toEqual(["history.action"]);
  });

  it("lets an Administrateur manage only the field roles of their own branches", async () => {
    meValue = doualaAdmin;
    render(<UsersScreen />);
    await screen.findByText("Amina Fotso");

    // Director, Finance, another Administrateur (themselves), and a technician
    // of Yaoundé are beyond them; the Douala driver is theirs.
    for (const name of ["Amina Fotso", "Brice Ekane", "Carine Mbida", "Eric Fouda", "Estelle Ngo"]) {
      expect(await offered(name)).toEqual(["history.action"]);
    }
    expect(await offered("Didier Talla")).toEqual([
      "commands.update-member-role.label",
      "commands.reset-member-pin.label",
      "commands.deactivate-member.label",
      "history.action",
    ]);
  });

  it("opens a person's history from their row", async () => {
    render(<UsersScreen />);
    await screen.findByText("Amina Fotso");
    await userEvent.click(rowMenu("Didier Talla"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "history.action" }));
    expect(await screen.findByRole("dialog", { name: "history-membership" })).toBeTruthy();
  });

  it("opens the add form from the header", async () => {
    render(<UsersScreen />);
    await screen.findByText("Amina Fotso");

    expect(screen.queryByRole("dialog", { name: "add-member" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "commands.add-member.label" }));
    expect(await screen.findByRole("dialog", { name: "add-member" })).toBeTruthy();
  });
});
