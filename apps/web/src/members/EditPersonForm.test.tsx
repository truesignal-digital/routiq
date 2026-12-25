// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PersonListItem } from "@routiq/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm, fakeClient } from "../test/form-harness.js";
import { openSelect } from "../test-select.js";
import { EditPersonForm, type PersonBranch } from "./EditPersonForm.js";
import type { MemberActor } from "./permissions.js";

const douala = { id: "a1111111-1111-4111-8111-111111111111", code: "DLA", name: "Douala" };
const yaounde = { id: "b2222222-2222-4222-8222-222222222222", code: "YDE", name: "Yaoundé" };

const herve: PersonListItem = {
  id: "11111111-1111-4111-8111-111111111111",
  displayName: "Hervé Mbarga",
  personCode: "D-014",
  phone: "677 00 11 22",
  defaultRole: "DRIVER",
  branchId: douala.id,
  active: true,
  loginPrincipalId: null,
  rowVersion: 3,
};

describeCommandForm("EditPersonForm", {
  command: "update-person",
  render: ({ client, onDismiss }) => (
    <EditPersonForm person={herve} branches={[douala, yaounde]} homeName="Douala" client={client} onDismiss={onDismiss} />
  ),
  opened: () => {
    expect((screen.getByLabelText("Staff number") as HTMLInputElement).value).toBe("D-014");
    expect(screen.getByText("Driver · Douala")).toBeTruthy();
  },
  empty: async (user) => {
    await user.clear(screen.getByLabelText("Full name"));
  },
  fill: async (user) => {
    await user.clear(screen.getByLabelText("Phone"));
    await user.clear(screen.getByLabelText("Staff number"));
    await user.type(screen.getByLabelText("Staff number"), "D-015");
  },
  payload: { personId: herve.id, phone: null, personCode: "D-015" },
  refusal: "BRANCH_OUT_OF_SCOPE",
});

describe("EditPersonForm", () => {
  beforeEach(() => i18n.changeLanguage("en"));
  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("fr-CM");
  });

  function open(
    person: PersonListItem = herve,
    {
      branches = [douala, yaounde],
      homeName = "Douala",
      actor,
      result,
    }: { branches?: PersonBranch[]; homeName?: string; actor?: MemberActor; result?: SubmitResult } = {},
  ) {
    const client = fakeClient(result ?? committed());
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditPersonForm person={person} branches={branches} homeName={homeName} actor={actor} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    return { client, user: userEvent.setup() };
  }
  const changes = () => within(document.querySelector<HTMLElement>("[data-slot=what-changes]")!);
  const save = () => screen.getByRole("button", { name: "Save person" }) as HTMLButtonElement;

  /** Few options draw as segments, more as a select. */
  async function pick(user: ReturnType<typeof userEvent.setup>, field: string, option: string) {
    const select = screen.queryByRole("combobox", { name: field });
    if (select === null) return user.click(screen.getByRole("radio", { name: option }));
    await openSelect(user, select);
    return user.click(await screen.findByRole("option", { name: option }));
  }

  it("says the move before it is saved, and sends the branch by its code", async () => {
    const { client, user } = open();
    await pick(user, "Branch", "Yaoundé");
    expect(changes().getByText("Hervé Mbarga moves from Douala to Yaoundé.")).toBeTruthy();

    await user.click(save());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      name: "update-person",
      payload: { personId: herve.id, branchCode: "YDE" },
      envelope: { expectedVersion: 3 },
    });
  });

  it("warns that a login this member cannot see stays open, only when there is one", async () => {
    const { client, user } = open({ ...herve, loginPrincipalId: "99999999-9999-4999-8999-999999999999" });
    await pick(user, "Status", "Inactive");
    expect(changes().getByText("Hervé Mbarga will no longer be offered in forms.")).toBeTruthy();
    expect(changes().getByText("Their login stays open: you cannot switch it off yourself.")).toBeTruthy();
    await user.click(save());
    await waitFor(() => expect(client.seen[0]!.payload).toEqual({ personId: herve.id, active: false }));

    cleanup();
    const second = open();
    await pick(second.user, "Status", "Inactive");
    expect(changes().queryByText(/login/)).toBeNull();
  });

  it("answers a staff number already in use on its own field", async () => {
    const { user } = open(herve, { result: { ok: false, code: "PERSON_CODE_TAKEN" } });
    await user.clear(screen.getByLabelText("Staff number"));
    await user.type(screen.getByLabelText("Staff number"), "D-021");
    await user.click(save());
    await waitFor(() => expect(screen.getByLabelText("Staff number").getAttribute("aria-invalid")).toBe("true"));
  });

  it("keeps their closed branch as it is until another is chosen", async () => {
    const { client, user } = open({ ...herve, branchId: "c3333333-3333-4333-8333-333333333333" }, { homeName: "Closed branch" });
    await user.type(screen.getByLabelText("Full name"), " Junior");
    await user.click(save());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toEqual({ personId: herve.id, displayName: "Hervé Mbarga Junior" });
  });

  it("asks for no branch when the company has one", () => {
    open(herve, { branches: [douala] });
    expect(screen.queryByText("Branch")).toBeNull();
  });

  describe("their app access", () => {
    const loginId = "99999999-9999-4999-8999-999999999999";
    const login = {
      displayName: "Hervé Mbarga",
      username: "herve",
      role: "DRIVER" as const,
      branchScope: [douala.id] as "ALL" | string[],
      active: true,
      rowVersion: 7,
    };
    const actorId = "88888888-8888-4888-8888-888888888888";
    const director: MemberActor = { principalId: actorId, role: "DIRECTOR", branchScope: "ALL" };
    const withLogin = (changed: Partial<typeof login> = {}) => ({ ...herve, loginPrincipalId: loginId, login: { ...login, ...changed } });
    const offer = () => screen.queryByRole("checkbox", { name: /^Also change their app access/ });

    it("goes along, ticked, in the same command at both versions", async () => {
      const { client, user } = open(withLogin(), { actor: director });
      expect(offer()).toBeNull();
      await pick(user, "Branch", "Yaoundé");
      expect(screen.getByRole("checkbox", { name: "Also change their app access: Yaoundé" }).getAttribute("aria-checked")).toBe("true");
      expect(changes().getByText("Their app access moves from Douala to Yaoundé.")).toBeTruthy();
      expect(changes().getByText("Takes effect on their next action.")).toBeTruthy();
      await user.click(save());
      await waitFor(() => expect(client.seen).toHaveLength(1));
      expect(client.seen[0]).toMatchObject({
        payload: {
          personId: herve.id,
          branchCode: "YDE",
          login: { principalId: loginId, branchScope: [yaounde.id], expectedVersion: 7 },
        },
        envelope: { expectedVersion: 3 },
      });
    });

    it("takes the corrected name with it", async () => {
      const { client, user } = open(withLogin(), { actor: director });
      await user.type(screen.getByLabelText("Full name"), " Junior");
      await user.click(save());
      await waitFor(() => expect(client.seen).toHaveLength(1));
      expect(client.seen[0]!.payload).toEqual({
        personId: herve.id,
        displayName: "Hervé Mbarga Junior",
        login: { principalId: loginId, displayName: "Hervé Mbarga Junior", expectedVersion: 7 },
      });
    });

    it("is switched off when they leave, without moving anywhere", async () => {
      const { client, user } = open(withLogin(), { actor: director });
      await pick(user, "Branch", "Yaoundé");
      await pick(user, "Status", "Inactive");
      expect(offer()).toBeNull();
      expect(changes().getByText("Their login is switched off. They can no longer sign in.")).toBeTruthy();
      await user.click(save());
      await waitFor(() => expect(client.seen).toHaveLength(1));
      expect(client.seen[0]!.payload).toEqual({
        personId: herve.id,
        branchCode: "YDE",
        active: false,
        login: { principalId: loginId, active: false, expectedVersion: 7 },
      });
    });

    it("stays off when they come back, and says so", async () => {
      const { client, user } = open({ ...withLogin({ active: false }), active: false }, { actor: director });
      await pick(user, "Status", "Active");
      expect(changes().getByText("Their login stays off. Switch it back on under App access.")).toBeTruthy();
      await user.click(save());
      await waitFor(() => expect(client.seen[0]!.payload).toEqual({ personId: herve.id, active: true }));
    });

    it("keeps its name and stays open when this member may not change it, and says so", async () => {
      const { client, user } = open(withLogin(), { actor: { ...director, principalId: loginId } });
      await user.type(screen.getByLabelText("Full name"), " Junior");
      await pick(user, "Status", "Inactive");
      expect(changes().getByText(/^Their login keeps the old name: you cannot change it yourself\. Their login stays open/)).toBeTruthy();
      await user.click(save());
      await waitFor(() => expect(client.seen).toHaveLength(1));
      expect(client.seen[0]!.payload).not.toHaveProperty("login");
    });

    it("stays when unticked", async () => {
      const { client, user } = open(withLogin(), { actor: director });
      await pick(user, "Branch", "Yaoundé");
      await user.click(offer()!);
      await user.click(save());
      await waitFor(() => expect(client.seen).toHaveLength(1));
      expect(client.seen[0]!.payload).toEqual({ personId: herve.id, branchCode: "YDE" });
    });

    it("keeps the other branches the login has", async () => {
      const kribi = { id: "d4444444-4444-4444-8444-444444444444", code: "KRI", name: "Kribi" };
      const { user } = open(withLogin({ branchScope: [douala.id, kribi.id] }), {
        actor: director,
        branches: [douala, yaounde, kribi],
      });
      await pick(user, "Branch", "Yaoundé");
      expect(screen.getByRole("checkbox", { name: "Also change their app access: Kribi and Yaoundé" })).toBeTruthy();
    });

    it.each<[string, PersonListItem, MemberActor]>([
      ["the login has every branch", withLogin({ branchScope: "ALL" }), director],
      ["the login already covers the new branch", withLogin({ branchScope: [douala.id, yaounde.id] }), director],
      ["the login is deactivated", withLogin({ active: false }), director],
      ["they have no login", { ...herve, login: null }, director],
      ["the login is the person acting", withLogin(), { ...director, principalId: loginId }],
      ["the login has a role this member may not change", withLogin({ role: "ADMIN" as never }), { ...director, role: "ADMIN", branchScope: [douala.id, yaounde.id] }],
      ["the login reaches a branch an Administrator does not run", withLogin({ branchScope: [douala.id] }), { ...director, role: "ADMIN", branchScope: [yaounde.id] }],
    ])("is not offered when %s", async (_case, person, actor) => {
      const { user } = open(person, { actor });
      await pick(user, "Branch", "Yaoundé");
      expect(changes().getByText("Hervé Mbarga moves from Douala to Yaoundé.")).toBeTruthy();
      expect(offer()).toBeNull();
    });
  });
});
