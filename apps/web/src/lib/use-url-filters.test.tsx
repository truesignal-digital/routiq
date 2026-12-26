// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useUrlFilters } from "./use-url-filters.js";

const router = vi.hoisted(() => ({ search: {} as Record<string, unknown>, navigate: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  useSearch: () => router.search,
  useNavigate: () => router.navigate,
}));

const KEYS = ["q", "status"] as const;

beforeEach(() => {
  router.search = {};
  router.navigate.mockClear();
});

it("reads its own filters from the address and leaves the rest alone", () => {
  router.search = { status: "OPEN", panel: "item:1", q: 4 };
  const { result } = renderHook(() => useUrlFilters(KEYS));
  expect(result.current[0]).toEqual({ status: "OPEN" });
});

it("writes a choice, drops an emptied one, and keeps what others put in the address", () => {
  const { result } = renderHook(() => useUrlFilters(KEYS));
  result.current[1]({ q: "filtre", status: "" });
  const { search, replace } = router.navigate.mock.lastCall?.[0] as { search: (previous: object) => object; replace: boolean };
  expect(search({ status: "OPEN", panel: "item:1" })).toEqual({ q: "filtre", status: undefined, panel: "item:1" });
  expect(replace).toBe(true);
});
