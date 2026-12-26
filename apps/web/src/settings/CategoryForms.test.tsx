// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { category } from "../test/company.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { CreateCategoryForm, RenameCategoryForm } from "./CategoryForms.js";

const tolls = category({
  kind: "EXPENSE_CATEGORY",
  code: "TOLLS",
  labelFr: "Péages",
  labelEn: "Tolls",
  profitabilityLayer: "DIRECT",
  rowVersion: 3,
});
const tanker = category({ kind: "ASSET_CLASS", code: "TANKER", labelFr: "Citerne", labelEn: "Tanker", active: false });
const ALL = [tolls, tanker];

describeCommandForm("CreateCategoryForm", {
  command: "create-category",
  render: ({ client, onDismiss }) => (
    <CreateCategoryForm
      categories={ALL}
      kinds={["ASSET_CLASS", "EXPENSE_CATEGORY"]}
      kind="EXPENSE_CATEGORY"
      client={client}
      onDismiss={onDismiss}
    />
  ),
  opened: () => {
    expect((screen.getByRole("radio", { name: "Expense category" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("Profitability layer")).toBeTruthy();
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("French name"), "Frais d'escorte");
    await user.click(screen.getByRole("radio", { name: "Direct" }));
  },
  payload: {
    id: expect.any(String),
    kind: "EXPENSE_CATEGORY",
    code: "FRAIS_D_ESCORTE",
    labelFr: "Frais d'escorte",
    labelEn: "Frais d'escorte",
    profitabilityLayer: "DIRECT",
  },
});

describeCommandForm("RenameCategoryForm", {
  command: "relabel-category",
  render: ({ client, onDismiss }) => (
    <RenameCategoryForm category={tolls} categories={ALL} client={client} onDismiss={onDismiss} />
  ),
  opened: () => expect((screen.getByLabelText("French name") as HTMLInputElement).value).toBe("Péages"),
  empty: (user) => user.clear(screen.getByLabelText("French name")),
  fill: (user) => user.type(screen.getByLabelText("French name"), " et ponts"),
  payload: { categoryId: tolls.id, labelFr: "Péages et ponts", labelEn: "Tolls" },
});

describe("a category's name (#356)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it("refuses a second category of the same name in a list, whatever its accents or case", async () => {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CreateCategoryForm categories={ALL} kinds={["ASSET_CLASS"]} kind="ASSET_CLASS" client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    await userEvent.type(screen.getByLabelText("French name"), "CITERNE");
    await userEvent.click(screen.getByRole("button", { name: "Create category" }));
    expect((await screen.findAllByText("This list already has a category with that name.")).length).toBeGreaterThan(0);
    expect(client.seen).toEqual([]);
  });
});
