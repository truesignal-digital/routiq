// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { i18n } from "../i18n/index.js";
import { TransferFromAction } from "./TransferFromAction.js";

const read = vi.hoisted(() => ({ current: {} as object }));
vi.mock("./useTransferOrders.js", () => ({ useTransferOrders: () => read.current }));
vi.mock("./TransferOrderForm.js", () => ({
  TransferOrderForm: ({ branches }: { branches: { name: string }[] }) => (
    <p>Form for {branches.map((branch) => branch.name).join(", ")}</p>
  ),
}));
vi.mock("@/components/ui/sheet", async (original) => ({
  ...(await original<object>()),
  SheetTitle: ({ children }: { children: string }) => <h2>{children}</h2>,
}));

const refetch = vi.fn();
const listed = (...names: string[]) => ({
  data: { pages: [{ items: [], nextCursor: null, companyBranches: names.map((name) => ({ name })) }] },
});

function show() {
  render(
    <I18nextProvider i18n={i18n}>
      <TransferFromAction surface="panel" onDone={vi.fn()} onDismiss={vi.fn()} />
    </I18nextProvider>,
  );
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});
beforeEach(() => refetch.mockClear());
afterEach(cleanup);

it("asks for the transfer once the company's branches are read", () => {
  read.current = listed("Douala", "Yaoundé");
  show();
  expect(screen.getByText("Form for Douala, Yaoundé")).toBeTruthy();
});

it("says a company with one branch has nowhere to send items", () => {
  read.current = listed("Douala");
  show();
  expect(screen.getByText("A transfer needs two branches, and your company has one.")).toBeTruthy();
});

it("says so when the branches do not arrive, and asks again on Retry", async () => {
  read.current = { isError: true, refetch };
  show();
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(refetch).toHaveBeenCalledOnce();
});
