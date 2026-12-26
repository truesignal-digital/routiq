// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BranchListItem } from "@routiq/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm, fakeClient } from "../test/form-harness.js";
import { EditBranchForm } from "./EditBranchForm.js";

const douala: BranchListItem = {
  id: "11111111-1111-4111-8111-111111111111",
  code: "DLA",
  name: "Douala",
  timezone: "Africa/Douala",
  active: true,
  rowVersion: 4,
};

describeCommandForm("EditBranchForm", {
  command: "rename-branch",
  version: 2,
  render: ({ client, onDismiss }) => <EditBranchForm branch={douala} client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Douala");
    expect(screen.getByText("DLA")).toBeTruthy();
    expect(screen.getByText("The code appears in record numbers and cannot change.")).toBeTruthy();
    expect(screen.queryByLabelText("Code")).toBeNull();
  },
  empty: async (user) => {
    await user.clear(screen.getByLabelText("Name"));
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("Name"), " Port");
  },
  payload: { branchId: douala.id, name: "Douala Port" },
  refusal: "ROLE_FORBIDDEN",
});

describe("EditBranchForm", () => {
  beforeEach(() => i18n.changeLanguage("en"));
  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("fr-CM");
  });

  function open(result: SubmitResult = committed()) {
    const client = fakeClient(result);
    const onDismiss = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditBranchForm branch={douala} client={client} onDismiss={onDismiss} />
      </QueryClientProvider>,
    );
    return { client, onDismiss, user: userEvent.setup() };
  }
  const save = () => screen.getByRole("button", { name: "Save branch" }) as HTMLButtonElement;
  const describedBy = (field: HTMLElement) =>
    (field.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");

  it("has nothing to save until something changes", () => {
    open();
    expect(save().disabled).toBe(true);
  });

  it("corrects at the version on screen", async () => {
    const { client, user } = open();
    await user.type(screen.getByLabelText("Name"), " Port");
    await user.click(save());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.envelope.expectedVersion).toBe(4);
  });

  it("does not send a blank name", async () => {
    const { client, user } = open();
    const name = screen.getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "   ");
    await user.click(save());
    await waitFor(() => expect(name.getAttribute("aria-invalid")).toBe("true"));
    expect(client.seen).toHaveLength(0);
  });

  it("answers a taken name on the name field", async () => {
    const { onDismiss, user } = open({ ok: false, code: "DUPLICATE_BRANCH_NAME" });
    const name = screen.getByLabelText("Name");
    await user.type(name, " 2");
    await user.click(save());
    await waitFor(() => expect(name.getAttribute("aria-invalid")).toBe("true"));
    expect(describedBy(name)).toContain(i18n.t("errors.DUPLICATE_BRANCH_NAME"));
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
