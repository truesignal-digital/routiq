// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { RegisterPersonForm } from "./RegisterPersonForm.js";

const DOUALA = { id: "b-dla", code: "DLA", name: "Douala" };
const YAOUNDE = { id: "b-yde", code: "YDE", name: "Yaoundé" };
let branches = [DOUALA];

vi.mock("../reference/asset-registration.js", () => ({
  useAssetRegistrationReference: () => ({ data: { assetClasses: [], branches }, isError: false, isPending: false }),
}));

beforeEach(() => {
  branches = [DOUALA];
});

describeCommandForm("RegisterPersonForm", {
  command: "register-person",
  render: ({ client, onDismiss }) => <RegisterPersonForm client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect((screen.getByLabelText("Full name") as HTMLInputElement).value).toBe("");
    // One branch is not a question.
    expect(screen.queryByText("Branch")).toBeNull();
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("Full name"), "Amadou Bello");
    await user.type(screen.getByLabelText("Phone"), "699 11 22 33");
  },
  payload: {
    personId: expect.any(String),
    displayName: "Amadou Bello",
    phone: "699 11 22 33",
    branchCode: "DLA",
  },
  refusal: "MODULE_DISABLED",
});

describe("RegisterPersonForm", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it("asks the branch of someone who holds several, and leaves blanks out", async () => {
    branches = [DOUALA, YAOUNDE];
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RegisterPersonForm client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Full name"), "Estelle Ngo");
    await user.click(screen.getByRole("radio", { name: "Yaoundé" }));
    await user.click(screen.getByRole("button", { name: "Register person" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toEqual({
      personId: expect.any(String),
      displayName: "Estelle Ngo",
      branchCode: "YDE",
    });
  });
});
