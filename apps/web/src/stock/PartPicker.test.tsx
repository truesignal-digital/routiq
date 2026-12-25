// @vitest-environment jsdom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InventoryListItem } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { fakeClient } from "../test/form-harness.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";

const identity = { username: "picker-test", workspaceSlug: "picker-test" };

const parts: InventoryListItem[] = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE", category: null, minimumQuantity: null, active: true, rowVersion: 1, onHand: [{ branchCode: "DLA", quantity: 9 }, { branchCode: "YDE", quantity: 2 }] },
  { id: "22222222-2222-4222-8222-222222222222", name: "Câble d'embrayage", unit: "PIECE", category: null, minimumQuantity: null, active: true, rowVersion: 1, onHand: [{ branchCode: "YDE", quantity: 1 }] },
];

/** Stands in for GET /v1/inventory-items: start of the name or of a word, no case or accents. */
function key(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}
const searches: string[] = [];
function serve(input: RequestInfo | URL) {
  const url = new URL(String(input), "http://localhost");
  const q = key(url.searchParams.get("q") ?? "");
  searches.push(q);
  const items = parts.filter((part) => key(part.name).split(/[\s'-]+/).some((word) => word.startsWith(q)) || key(part.name).startsWith(q));
  return Promise.resolve(new Response(JSON.stringify({ items, nextCursor: null }), { status: 200 }));
}

function Host({ canCreate, client, branchCode }: { canCreate: boolean; client?: ReturnType<typeof fakeClient>; branchCode?: string | undefined }) {
  const [value, setValue] = useState<PartChoice | null>(null);
  return (
    <>
      <PartPicker label="Item" value={value} onChange={setValue} canCreate={canCreate} client={client} branchCode={branchCode} />
      <output data-testid="chosen">{value === null ? "" : `${value.name} (${value.unit})`}</output>
    </>
  );
}

function open(canCreate: boolean, client = fakeClient(), branchCode?: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Host canCreate={canCreate} client={client} branchCode={branchCode} />
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), client };
}

describe("PartPicker (#753)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => {
    sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
    searches.length = 0;
    vi.stubGlobal("fetch", vi.fn(serve));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });

  it("finds an item by the start of its name as you type, and selects it", async () => {
    const { user } = open(true);
    await user.type(screen.getByLabelText("Item"), "fil");
    // Before the search answers, the list shows the first parts by name.
    await waitFor(() => expect(screen.queryByRole("option", { name: /Câble/ })).toBeNull());
    const option = screen.getByRole("option", { name: /Filtre à huile/ });
    await user.click(option);
    expect(screen.getByTestId("chosen").textContent).toBe("Filtre à huile (PIECE)");
  });

  it("says on each row what the store holds, before anything is chosen", async () => {
    const { user } = open(false, undefined, "DLA");
    await user.click(screen.getByLabelText("Item"));
    expect((await screen.findByRole("option", { name: /Filtre à huile/ })).textContent).toContain("9 pieces in stock");
    expect(screen.getByRole("option", { name: /Câble/ }).textContent).toContain("None in stock");
  });

  it("adds the stores together where the form is not about one branch", async () => {
    const { user } = open(false);
    await user.click(screen.getByLabelText("Item"));
    expect((await screen.findByRole("option", { name: /Filtre à huile/ })).textContent).toContain("11 pieces in stock");
    expect(screen.getByRole("option", { name: /Câble/ }).textContent).toContain("1 piece in stock");
  });

  it("never offers to create a name an item already has, whatever its case or accents", async () => {
    const { user } = open(true);
    await user.type(screen.getByLabelText("Item"), "FILTRE A HUILE");
    await waitFor(() => expect(searches.at(-1)).toBe("filtre a huile"));
    expect(await screen.findByRole("option", { name: /Filtre à huile/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Create item/ })).toBeNull();
  });

  it("finds a word inside the name, without accents", async () => {
    const { user } = open(true);
    await user.type(screen.getByLabelText("Item"), "embr");
    expect(await screen.findByRole("option", { name: /Câble d'embrayage/ })).toBeTruthy();
  });

  it("searches once the typing pauses, not on every key", async () => {
    const { user } = open(true);
    await user.type(screen.getByLabelText("Item"), "filtre");
    await waitFor(() => expect(searches.at(-1)).toBe("filtre"));
    expect(searches).not.toContain("f");
    expect(searches).not.toContain("fil");
  });

  it("offers to create a name no item has, and the new item comes back selected", async () => {
    const { user, client } = open(true);
    await user.type(screen.getByLabelText("Item"), "Courroie");
    const create = await screen.findByRole("option", { name: "Create item “Courroie”" });
    await user.click(create);

    const name = await screen.findByLabelText("Name");
    expect((name as HTMLInputElement).value).toBe("Courroie");
    await user.click(screen.getByRole("button", { name: "Create the item" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ name: "create-inventory-item", payload: { name: "Courroie", unit: "PIECE" } });
    await waitFor(() => expect(screen.getByTestId("chosen").textContent).toBe("Courroie (PIECE)"));
  });

  it("offers no create line to a role that cannot create items", async () => {
    const { user } = open(false);
    await user.type(screen.getByLabelText("Item"), "Courroie");
    expect(await screen.findByText("No item matches.")).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Create item/ })).toBeNull();
  });
});
