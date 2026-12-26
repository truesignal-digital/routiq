// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddMemberPayload, CommandSubmission } from "@routiq/contracts";
import "../i18n/index.js";
import { sessionStore } from "../auth/store.js";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { openSelect } from "../test-select.js";
import type { MemberActor } from "./permissions.js";
import { AddMemberDialog } from "./AddMemberDialog.js";
import type { LoginPerson } from "./login-person.js";

const toast = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock("@/components/ui/toast.js", () => ({ toast }));

/** Success is one toast, and nothing in the dialog repeats it. */
function expectOneSuccessToast(title: string, description?: string) {
  expect(toast.add).toHaveBeenCalledTimes(1);
  expect(toast.add).toHaveBeenCalledWith({
    type: "success",
    title,
    ...(description === undefined ? {} : { description }),
  });
  expect(screen.queryByRole("status")).toBeNull();
}

const sessionIdentity = { username: "amina", workspaceSlug: "sotrafret" };

const branches = [
  { id: "branch-dla", name: "Douala" },
  { id: "branch-yde", name: "Yaoundé" },
];

const director: MemberActor = {
  principalId: "99999999-9999-4999-8999-999999999999",
  role: "DIRECTOR",
  branchScope: "ALL",
};
const doualaAdmin: MemberActor = {
  principalId: "88888888-8888-4888-8888-888888888888",
  role: "ADMIN",
  branchScope: ["branch-dla"],
};

const committed: SubmitResult = {
  ok: true,
  outcome: {
    commandId: "c1",
    recordId: "r1",
    rowVersion: 1,
    warnings: [],
    idempotentReplay: false,
  },
};

function fakeClient(
  result: SubmitResult,
): CommandClient & { seen: CommandSubmission<AddMemberPayload>[] } {
  const seen: CommandSubmission<AddMemberPayload>[] = [];
  return {
    seen,
    submit: async (submission) => {
      seen.push(submission as CommandSubmission<AddMemberPayload>);
      return result;
    },
  };
}

function renderDialog(client: CommandClient, onAdded = vi.fn(), actor: MemberActor = director, person?: LoginPerson) {
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddMemberDialog
        open
        onOpenChange={onOpenChange}
        branches={branches}
        actor={actor}
        person={person}
        onAdded={onAdded}
        client={client}
      />
    </QueryClientProvider>,
  );
  return { onOpenChange, onAdded };
}

/** Fills every required field; the caller overrides what its case is about. */
async function fillForm(overrides: Partial<Record<string, string>> = {}) {
  const user = userEvent.setup();
  await userEvent.type(
    screen.getByLabelText("Nom complet"),
    overrides["displayName"] ?? "Estelle Ngo",
  );
  await userEvent.type(
    screen.getByLabelText("Identifiant de connexion"),
    overrides["username"] ?? "estelle",
  );
  await openSelect(user, screen.getByRole("combobox", { name: "Rôle" }));
  await user.click(await screen.findByRole("option", { name: overrides["role"] ?? "Chauffeur" }));
  await userEvent.type(screen.getByLabelText("Code PIN"), overrides["pin"] ?? "4821");
  await userEvent.type(
    screen.getByLabelText("Confirmer le code PIN"),
    overrides["confirmPin"] ?? overrides["pin"] ?? "4821",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStore.save({
    ...sessionIdentity,
    token: "token",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
});

afterEach(() => {
  sessionStore.logout(sessionIdentity);
  cleanup();
});

describe("AddMemberDialog", () => {
  it("hires a member with a client-minted id and the scope the admin chose", async () => {
    const client = fakeClient(committed);
    const { onAdded, onOpenChange } = renderDialog(client);

    await fillForm();
    await userEvent.click(screen.getByRole("button", { name: "Ajouter l'utilisateur" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    const submission = client.seen[0]!;
    expect(submission.name).toBe("add-member");
    expect(submission.version).toBe(2);
    expect(submission.payload).toMatchObject({
      displayName: "Estelle Ngo",
      username: "estelle",
      role: "DRIVER",
      branchScope: "ALL",
      pin: "4821",
    });
    expect(submission.payload.principalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(onAdded).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expectOneSuccessToast("Utilisateur ajouté : Estelle Ngo");
  });

  it("narrows the new member to the branches picked, by id", async () => {
    const client = fakeClient(committed);
    renderDialog(client);

    await fillForm();
    await userEvent.click(screen.getByRole("checkbox", { name: "Toutes les agences" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Douala" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Yaoundé" }));
    await userEvent.click(screen.getByRole("button", { name: "Ajouter l'utilisateur" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload.branchScope).toEqual(["branch-dla", "branch-yde"]);
  });

  it("never picks a branch by itself, and holds submit until one is chosen (#722)", async () => {
    const client = fakeClient(committed);
    renderDialog(client);

    await fillForm();
    await userEvent.click(screen.getByRole("checkbox", { name: "Toutes les agences" }));

    expect(screen.getByRole("checkbox", { name: "Douala" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("checkbox", { name: "Yaoundé" }).getAttribute("aria-checked")).toBe("false");
    expect(await screen.findByText("Choisissez au moins une agence.")).toBeTruthy();
    const submit = screen.getByRole("button", { name: "Ajouter l'utilisateur" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(submit);
    expect(client.seen).toHaveLength(0);
  });

  it("answers a taken username on the username field, not as a toast", async () => {
    const client = fakeClient({ ok: false, code: "USERNAME_TAKEN" });
    const { onOpenChange } = renderDialog(client);

    await fillForm();
    await userEvent.click(screen.getByRole("button", { name: "Ajouter l'utilisateur" }));

    expect(
      await screen.findByText("Quelqu'un dans votre entreprise a déjà cet identifiant."),
    ).toBeTruthy();
    // The form stays open on the field that has to change.
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(toast.add).not.toHaveBeenCalled();
  });

  it("refuses two PINs that disagree before anything is sent", async () => {
    const client = fakeClient(committed);
    renderDialog(client);

    await fillForm({ pin: "4821", confirmPin: "4822" });
    await userEvent.click(screen.getByRole("button", { name: "Ajouter l'utilisateur" }));

    expect(await screen.findByText("Les deux codes ne correspondent pas.")).toBeTruthy();
    expect(client.seen).toHaveLength(0);
  });

  it("keeps the PIN masked, and out of the document once it is sent", async () => {
    const client = fakeClient(committed);
    renderDialog(client);

    await fillForm();
    expect(screen.getByLabelText("Code PIN").getAttribute("type")).toBe("password");

    await userEvent.click(screen.getByRole("button", { name: "Ajouter l'utilisateur" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));

    // Not in a field, not in a confirmation, not anywhere: the PIN leaves this
    // dialog only inside the command.
    expect(document.body.innerHTML).not.toContain("4821");
    expect(JSON.stringify(toast.add.mock.calls)).not.toContain("4821");
  });

  it("offers the Director every role but Direction", async () => {
    renderDialog(fakeClient(committed));
    await openSelect(userEvent.setup(), screen.getByRole("combobox", { name: "Rôle" }));
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "Administrateur",
      "Finance",
      "Caissier / Caissière",
      "Technicien",
      "Chauffeur",
    ]);
  });

  it("offers an Administrateur the three field roles, in their own branches only", async () => {
    const client = fakeClient(committed);
    renderDialog(client, vi.fn(), doualaAdmin);
    await openSelect(userEvent.setup(), screen.getByRole("combobox", { name: "Rôle" }));
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "Chauffeur",
      "Technicien",
      "Caissier / Caissière",
    ]);
    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("checkbox", { name: "Toutes les agences" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Yaoundé" })).toBeNull();

    await fillForm({ role: "Caissier / Caissière" });
    await userEvent.click(screen.getByRole("button", { name: "Ajouter l'utilisateur" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({ role: "CASHIER", branchScope: ["branch-dla"] });
  });

  it("says how long the PIN is, and sends a driver already in People back to their line", async () => {
    renderDialog(fakeClient(committed));
    expect(screen.getByText("Au moins 4 chiffres. La personne choisit le sien à sa première connexion.")).toBeTruthy();
    expect(screen.queryByText(/Déjà dans l'onglet Équipe/)).toBeNull();
    const user = userEvent.setup();
    await openSelect(user, screen.getByRole("combobox", { name: "Rôle" }));
    await user.click(await screen.findByRole("option", { name: "Chauffeur" }));
    expect(screen.getByText(/Déjà dans l'onglet Équipe/)).toBeTruthy();
  });

  describe("for a person already in People", () => {
    const paul: LoginPerson = { id: "person-1", displayName: "Paul Eto", defaultRole: "DRIVER", branchId: "branch-yde", rowVersion: 3 };

    async function createLogin() {
      await userEvent.type(screen.getByLabelText("Identifiant de connexion"), "paul");
      await userEvent.type(screen.getByLabelText("Code PIN"), "4821");
      await userEvent.type(screen.getByLabelText("Confirmer le code PIN"), "4821");
      await userEvent.click(screen.getByRole("button", { name: "Créer l'identifiant" }));
    }

    it("starts from what is known of them, and links the new login to them", async () => {
      const client = fakeClient(committed);
      const { onOpenChange } = renderDialog(client, vi.fn(), director, paul);

      expect(screen.getByRole("dialog", { name: "Créer son identifiant" })).toBeTruthy();
      expect((screen.getByLabelText("Nom complet") as HTMLInputElement).value).toBe("Paul Eto");
      expect(screen.getByRole("combobox", { name: "Rôle" }).textContent).toContain("Chauffeur");
      expect(screen.queryByText(/Déjà dans l'onglet Équipe/)).toBeNull();
      await createLogin();

      await waitFor(() => expect(client.seen).toHaveLength(2));
      expect(client.seen[0]!.payload).toMatchObject({ displayName: "Paul Eto", role: "DRIVER", branchScope: ["branch-yde"] });
      expect(client.seen[1]).toMatchObject({
        name: "link-person-login",
        version: 1,
        envelope: { expectedVersion: 3 },
        payload: { personId: "person-1", principalId: client.seen[0]!.payload.principalId },
      });
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      expectOneSuccessToast("Paul Eto peut maintenant se connecter avec « paul »");
    });

    it("says the login works but is not linked when only the link is refused", async () => {
      const client: CommandClient = {
        submit: async ({ name }) => (name === "add-member" ? committed : { ok: false, code: "VERSION_CONFLICT" }),
      };
      const { onOpenChange } = renderDialog(client, vi.fn(), director, paul);
      await createLogin();

      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      expectOneSuccessToast(
        "Paul Eto peut maintenant se connecter avec « paul »",
        "L'identifiant fonctionne, mais il n'est pas encore lié à Paul Eto. Sur sa ligne, choisissez « Lier un identifiant existant ».",
      );
    });

    it("leaves the role open when the actor may not give the one that fits", () => {
      renderDialog(fakeClient(committed), vi.fn(), doualaAdmin, { ...paul, defaultRole: "ASSISTANT" as never, branchId: "branch-yde" });
      expect(screen.getByRole("combobox", { name: "Rôle" }).textContent).toContain("Choisir un rôle");
      expect(screen.queryByRole("checkbox", { name: "Yaoundé" })).toBeNull();
    });
  });
});
