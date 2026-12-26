// @vitest-environment jsdom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@routiq/contracts";
import { MeCtx } from "@/auth/me.js";
import { sessionStore } from "@/auth/store.js";
import { i18n } from "@/i18n/index.js";
import type { WhoPaidDraft } from "./who-paid.js";
import { WhoPaidQuestion } from "./WhoPaidQuestion.js";

const session = { username: "herve", workspaceSlug: "ngwa" };
const PERSON_ID = "11111111-1111-4111-8111-111111111111";
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");

let asked: string[];
beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));
beforeEach(() => {
  asked = [];
  sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    if (url.startsWith("/v1/finance/settlement-people")) {
      return Response.json({
        me: { personId: null, name: "Boris" },
        people: [{ personId: PERSON_ID, name: "Hervé" }],
      });
    }
    return Response.json({ items: [], nextCursor: null });
  });
});
afterEach(() => {
  cleanup();
  sessionStore.logout(session);
  vi.unstubAllGlobals();
});

function ask({ role = "TECHNICIAN", costMinor = 35_000, onStore }: { role?: Role; costMinor?: number; onStore?: () => void } = {}) {
  const answers: WhoPaidDraft[] = [];
  function Host() {
    const [value, setValue] = useState<WhoPaidDraft>({});
    answers.push(value);
    return <WhoPaidQuestion value={value} onChange={setValue} costMinor={costMinor} onStore={onStore} />;
  }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={{ role, enabledModules: ["CORE", "FINANCE"] } as never}>
        <Host />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), last: () => answers.at(-1) };
}

const line = () => plain(screen.getByRole("status").textContent);

describe("WhoPaidQuestion (#891)", () => {
  it("offers three answers with an icon and words each, none chosen", () => {
    ask();
    const tiles = within(screen.getByRole("group", { name: /Who paid/ })).getAllByRole("radio");
    expect(tiles.map((tile) => tile.closest("label")?.textContent)).toEqual([
      "The cash deskI was given cash",
      "MeI want it back",
      "Not paid yetThe garage waits",
    ]);
    for (const tile of tiles) {
      expect((tile as HTMLInputElement).checked).toBe(false);
      expect(tile.closest("label")?.querySelector("svg")).not.toBeNull();
    }
    expect(line()).toBe("");
  });

  it("asks for the cash given, empty, and says what it leaves", async () => {
    const { user } = ask();
    await user.click(screen.getByRole("radio", { name: /^The cash desk/ }));
    const cash = screen.getByLabelText("How much cash were you given?") as HTMLInputElement;
    expect(cash.value).toBe("");
    expect(line()).toBe("");
    await user.type(cash, "35000");
    expect(line()).toBe("Nothing to give back");
    await user.clear(cash);
    await user.type(cash, "40000");
    expect(line()).toMatch(/^Give back 5.000 FCFA$/);
    await user.clear(cash);
    await user.type(cash, "30000");
    expect(line()).toMatch(/^You are owed 5.000 FCFA$/);
  });

  it("tells a technician they are owed the cost, and asks nothing else", async () => {
    const { user, last } = ask();
    await user.click(screen.getByRole("radio", { name: /^Me/ }));
    expect(line()).toMatch(/^You are owed 35.000 FCFA$/);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(asked).toEqual([]);
    expect(last()).toEqual({ answer: "PERSON" });
  });

  it("lets the management say whose money it was", async () => {
    const { user, last } = ask({ role: "ADMIN" });
    await user.click(screen.getByRole("radio", { name: /^Me/ }));
    const picker = await screen.findByRole("combobox", { name: "Whose money was it?" });
    expect(picker.textContent).toContain("Me (Boris)");
    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: "Hervé" }));
    await waitFor(() => expect(last()).toMatchObject({ answer: "PERSON", personId: PERSON_ID }));
    expect(line()).toMatch(/^Hervé is owed 35.000 FCFA$/);
  });

  it("asks which garage waits, and says it may stay empty", async () => {
    const { user } = ask();
    await user.click(screen.getByRole("radio", { name: /^Not paid yet/ }));
    expect(screen.getByRole("combobox", { name: "Who waits to be paid?" })).toBeTruthy();
    expect(screen.getByText("A garage or a shop. You can leave it empty.")).toBeTruthy();
  });

  it("leaves for the store without choosing an answer, and only where there is one", async () => {
    ask();
    expect(screen.queryByRole("button", { name: /^Our store/ })).toBeNull();
    cleanup();
    const onStore = vi.fn();
    const { user, last } = ask({ onStore });
    await user.click(screen.getByRole("button", { name: /^Our store/ }));
    expect(onStore).toHaveBeenCalledOnce();
    expect(last()).toEqual({});
  });
});
