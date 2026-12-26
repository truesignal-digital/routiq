// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionStore } from "../auth/store.js";
import { MoneyCard } from "../finance/dashboard/money-page.js";
import { CardRoom } from "./card-room.js";
import { recallHeight, rememberHeight } from "./page-memory.js";

vi.mock("../shell/branch-context.js", () => ({ useAmbientBranchId: () => undefined }));

const identity = { username: "emilienne", workspaceSlug: "transports-ngwa" };
const OWNER = "transports-ngwa:emilienne";
const place = { screen: "wide", range: "month@all", card: "months" } as const;

const page = (ready: boolean, range?: string) => (
  <CardRoom card="months" range={range}>
    <MoneyCard slot="months" title="Months" ready={ready}>
      12 months
    </MoneyCard>
  </CardRoom>
);
const height = () => document.querySelector<HTMLElement>("[data-slot='months']")?.style.minHeight;

let resized: (() => void)[] = [];
beforeEach(() => {
  resized = [];
  localStorage.removeItem("routiq.dashboard.v1");
  sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  sessionStore.logout(identity);
  vi.unstubAllGlobals();
});

it("keeps the height a card had last time, before and after it is read", () => {
  rememberHeight(OWNER, place, 340);
  const { rerender } = render(page(false));
  expect(height()).toBe("340px");
  rerender(page(true));
  expect(height()).toBe("340px");
});

it("starts from another period's height, and gives no room back while the page is open", () => {
  rememberHeight(OWNER, place, 340);
  const { rerender } = render(page(false, "12-months"));
  expect(height()).toBe("340px");
  rerender(page(true, "12-months"));
  expect(height()).toBe("340px");
});

it("takes a card's usual height where the device never showed it, or last showed it nearly empty", () => {
  render(page(false));
  expect(height()).toBe("325px");
  cleanup();
  rememberHeight(OWNER, place, 98);
  render(page(false, "12-months"));
  expect(height()).toBe("325px");
});

it("measures a card once it is read, not while it waits", () => {
  const { rerender } = render(page(false));
  expect(resized).toHaveLength(0);
  rerender(page(true));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 251.2 } as DOMRect);
  resized.at(-1)?.();
  expect(recallHeight(OWNER, place)).toBe(252);
  vi.restoreAllMocks();
});

const drawnFrom = (top: number, bottom: number) =>
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ top, bottom } as DOMRect);
const content = () => document.querySelector("[data-slot='months'] [data-slot='card-content']");

it("spreads a short card over its room while something under it is on the screen", () => {
  rememberHeight(OWNER, place, 340);
  drawnFrom(100, 220);
  render(page(true));
  expect(height()).toBe("340px");
  expect(content()?.className).toContain("justify-center");
  vi.restoreAllMocks();
});

it("gives the room of a short card back when all that is under it is below the screen", () => {
  rememberHeight(OWNER, place, 340);
  drawnFrom(window.innerHeight - 50, window.innerHeight + 70);
  const { rerender } = render(page(true));
  expect(height()).toBe("");
  expect(content()?.className).not.toContain("justify-center");
  rerender(page(false));
  expect(height()).toBe("340px");
  vi.restoreAllMocks();
});

it("leaves a card that fills its room as it is", () => {
  rememberHeight(OWNER, place, 340);
  drawnFrom(100, 440);
  render(page(true));
  expect(height()).toBe("340px");
  expect(content()?.className).not.toContain("justify-center");
  vi.restoreAllMocks();
});
