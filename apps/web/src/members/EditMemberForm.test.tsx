// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MemberListItem } from "@routiq/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm, fakeClient } from "../test/form-harness.js";
import { openSelect } from "../test-select.js";
import { EditMemberForm } from "./EditMemberForm.js";
import type { MemberActor } from "./permissions.js";

const DOUALA = "a1111111-1111-4111-8111-111111111111";
const YAOUNDE = "b2222222-2222-4222-8222-222222222222";
const CLOSED = "c3333333-3333-4333-8333-333333333333";

const branches = [
  { id: DOUALA, name: "Douala" },
  { id: YAOUNDE, name: "Yaoundé" },
];
const director: MemberActor = {
  principalId: "99999999-9999-4999-8999-999999999999",
  role: "DIRECTOR",
  branchScope: "ALL",
};
const doualaAdmin: MemberActor = {
  principalId: "88888888-8888-4888-8888-888888888888",
  role: "ADMIN",
  branchScope: [DOUALA],
};
const herve: MemberListItem = {
  principalId: "11111111-1111-4111-8111-111111111111",
  displayName: "Hervé Mbarga",
  username: "herve",
  role: "DRIVER",
  branchScope: [DOUALA],
  status: "ACTIVE",
  rowVersion: 7,
  createdAt: "2026-07-01T08:00:00.000Z",
};

describeCommandForm("EditMemberForm", {
  command: "update-member-role",
  version: 3,
  render: ({ client, onDismiss }) => (
    <EditMemberForm member={herve} branches={branches} actor={director} client={client} onDismiss={onDismiss} />
  ),
  opened: () => {
    expect((screen.getByLabelText("Full name") as HTMLInputElement).value).toBe("Hervé Mbarga");
    expect(screen.getByText("Driver · Douala")).toBeTruthy();
    expect(screen.getByText("Nothing changed yet.")).toBeTruthy();
  },
  empty: async (user) => {
    await user.clear(screen.getByLabelText("Full name"));
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("Full name"), " Junior");
    await user.click(screen.getByRole("checkbox", { name: "Douala" }));
    await user.click(screen.getByRole("checkbox", { name: "Yaoundé" }));
  },
  payload: { principalId: herve.principalId, displayName: "Hervé Mbarga Junior", branchScope: [YAOUNDE] },
  refusal: "MEMBER_BRANCH_OUT_OF_SCOPE",
});

describe("EditMemberForm", () => {
  beforeEach(() => i18n.changeLanguage("en"));
  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("fr-CM");
  });

  function open(member: MemberListItem = herve, actor: MemberActor = director, offered: typeof branches | undefined = branches) {
    const client = fakeClient(committed());
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditMemberForm member={member} branches={offered} actor={actor} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    return { client, user: userEvent.setup() };
  }
  const changes = () => within(document.querySelector<HTMLElement>("[data-slot=what-changes]")!);
  const save = () => screen.getByRole("button", { name: "Save user" }) as HTMLButtonElement;
  const box = (name: string) => screen.getByRole("checkbox", { name });

  it("says where they move from and to, and when, before anything is saved", async () => {
    const { client, user } = open();
    await user.click(box("Douala"));
    await user.click(box("Yaoundé"));

    expect(changes().getByText("Hervé Mbarga moves from Douala to Yaoundé.")).toBeTruthy();
    expect(changes().getByText("Takes effect on their next action.")).toBeTruthy();
    expect(client.seen).toHaveLength(0);

    await user.click(save());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      payload: { principalId: herve.principalId, branchScope: [YAOUNDE] },
      envelope: { expectedVersion: 7 },
    });
  });

  it("says the same move in French", async () => {
    await i18n.changeLanguage("fr-CM");
    const { user } = open();
    await user.click(box("Douala"));
    await user.click(box("Yaoundé"));
    expect(changes().getByText("Hervé Mbarga passe de Douala à Yaoundé.")).toBeTruthy();
  });

  it("names before and after when the change is not one branch for another", async () => {
    const { user } = open();
    await user.click(box("Yaoundé"));
    expect(changes().getByText("Hervé Mbarga will have access to Douala and Yaoundé instead of Douala.")).toBeTruthy();
  });

  it("says a new role and a new name, and sends only the two", async () => {
    const { client, user } = open();
    await openSelect(user, screen.getByRole("combobox", { name: "Role" }));
    await user.click(await screen.findByRole("option", { name: "Technician" }));
    await user.clear(screen.getByLabelText("Full name"));
    await user.type(screen.getByLabelText("Full name"), "Hervé Essomba");

    expect(changes().getByText("Hervé Mbarga changes from Driver to Technician.")).toBeTruthy();
    expect(changes().getByText("Hervé Mbarga will be called Hervé Essomba, on older records too.")).toBeTruthy();
    await user.click(save());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toEqual({
      principalId: herve.principalId,
      displayName: "Hervé Essomba",
      role: "TECHNICIAN",
    });
  });

  it("never widens to every branch when the last one is unticked, and cannot be saved so (#722)", async () => {
    const { client, user } = open();
    await user.click(box("Douala"));

    expect(box("All branches").getAttribute("aria-checked")).toBe("false");
    expect(box("Douala").getAttribute("aria-checked")).toBe("false");
    expect(await screen.findByText("Choose at least one branch.")).toBeTruthy();
    expect(save().disabled).toBe(true);
    expect(client.seen).toHaveLength(0);
  });

  it("leaves no branch ticked when All branches is unticked (#722)", async () => {
    const { user } = open({ ...herve, branchScope: "ALL" });
    await user.click(box("All branches"));

    for (const name of ["All branches", "Douala", "Yaoundé"]) {
      expect(box(name).getAttribute("aria-checked")).toBe("false");
    }
    expect(save().disabled).toBe(true);
  });

  it("keeps a closed branch they still hold in sight, so it is dropped on purpose or not at all", () => {
    open({ ...herve, branchScope: [DOUALA, CLOSED] });
    expect(box("Closed branch").getAttribute("aria-checked")).toBe("true");
  });

  it("holds the save until the branches are known", () => {
    open(herve, director, undefined);
    expect(save().disabled).toBe(true);
  });

  async function rolesOffered(actor: MemberActor) {
    const { user } = open(herve, actor);
    const select = screen.queryByRole("combobox", { name: "Role" });
    if (select === null) return screen.getAllByRole("radio").map((radio) => radio.closest("label")?.textContent);
    await openSelect(user, select);
    return (await screen.findAllByRole("option")).map((option) => option.textContent);
  }

  it("offers a Director every role but Director", async () => {
    expect(await rolesOffered(director)).toEqual(["Administrator", "Finance", "Cashier", "Technician", "Driver"]);
  });

  it("offers an Administrator the field roles and their own branches only", async () => {
    expect(await rolesOffered(doualaAdmin)).toEqual(["Driver", "Technician", "Cashier"]);
    cleanup();
    open(herve, doualaAdmin);
    expect(box("Douala")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Yaoundé" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "All branches" })).toBeNull();
  });
});
