// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BranchListItem, CommandSubmission } from "@routiq/contracts";
import "../i18n/index.js";
import { sessionStore } from "../auth/store.js";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import {
  branchActions,
  BranchActionDialog,
  type BranchDialogAction,
} from "./BranchActionDialog.js";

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

const branch: BranchListItem = {
  id: "11111111-1111-4111-8111-111111111111",
  code: "DLA",
  name: "Douala",
  timezone: "Africa/Douala",
  active: true,
  rowVersion: 4,
};

const committed: SubmitResult = {
  ok: true,
  outcome: {
    commandId: "c1",
    recordId: branch.id,
    rowVersion: 5,
    warnings: [],
    idempotentReplay: false,
  },
};

function fakeClient(
  result: SubmitResult,
): CommandClient & { seen: CommandSubmission<Record<string, unknown>>[] } {
  const seen: CommandSubmission<Record<string, unknown>>[] = [];
  return {
    seen,
    submit: async (submission) => {
      seen.push(submission as CommandSubmission<Record<string, unknown>>);
      return result;
    },
  };
}

function renderDialog(
  action: BranchDialogAction,
  client: CommandClient,
  target: BranchListItem = branch,
) {
  const onDismiss = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BranchActionDialog
        branch={target}
        action={action}
        client={client}
        onDismiss={onDismiss}
      />
    </QueryClientProvider>,
  );
  return { onDismiss };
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

describe("branchActions", () => {
  it("offers a deactivated branch the way back and nothing else", () => {
    expect(branchActions({ ...branch, active: false })).toEqual(["reactivate"]);
  });

  it("offers an active branch an edit and a deactivation", () => {
    expect(branchActions(branch)).toEqual(["edit", "deactivate"]);
  });
});

describe("BranchActionDialog", () => {
  it("names the branch before retiring it, then commits on confirm", async () => {
    const client = fakeClient(committed);
    const { onDismiss } = renderDialog("deactivate", client);

    expect(screen.getByText(/Douala/)).toBeTruthy();
    expect(client.seen).toHaveLength(0);

    await userEvent.click(screen.getByRole("button", { name: "Désactiver l'agence" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.name).toBe("set-branch-status");
    expect(client.seen[0]!.payload).toEqual({ branchId: branch.id, active: false });
    // An absolute state flip does not fight a concurrent rename over a version.
    expect(client.seen[0]!.envelope.expectedVersion).toBeUndefined();
    await waitFor(() => expect(onDismiss).toHaveBeenCalled());
    expectOneSuccessToast("Agence désactivée : Douala");
  });

  it("explains the last-branch refusal in place, and keeps the dialog open", async () => {
    const client = fakeClient({ ok: false, code: "LAST_BRANCH" });
    const { onDismiss } = renderDialog("deactivate", client);

    await userEvent.click(screen.getByRole("button", { name: "Désactiver l'agence" }));

    expect(
      await screen.findByText("Votre entreprise doit garder au moins une agence active."),
    ).toBeTruthy();
    expect(onDismiss).not.toHaveBeenCalled();
    expect(toast.add).not.toHaveBeenCalled();
  });

  it("reactivates an inactive branch", async () => {
    const client = fakeClient(committed);
    renderDialog("reactivate", client, { ...branch, active: false });

    await userEvent.click(screen.getByRole("button", { name: "Réactiver l'agence" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toEqual({ branchId: branch.id, active: true });
    await waitFor(() => expect(toast.add).toHaveBeenCalled());
    expectOneSuccessToast("Agence réactivée : Douala");
  });
});
