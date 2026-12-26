// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/index.js";
import { ToDoList, type ToDoItem } from "./to-do-list.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));
afterEach(cleanup);

const item = (n: number): ToDoItem => ({
  key: String(n),
  title: `Thing ${n}`,
  action: { label: `Do ${n}`, to: `/do/${n}` },
});

describe("ToDoList", () => {
  it("keeps the first five rows, one button each", () => {
    render(<ToDoList items={[1, 2, 3, 4, 5, 6].map(item)} empty="Nothing" />);
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getByRole("link", { name: "Do 1" }).getAttribute("href")).toBe("/do/1");
    expect(screen.queryByText("Thing 6")).toBeNull();
  });

  it("lists every row when the To do tab lifts the limit", () => {
    render(<ToDoList items={[1, 2, 3, 4, 5, 6, 7].map(item)} empty="Nothing" limit={Number.POSITIVE_INFINITY} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(7);
  });

  it("lists the reader's own rows before the ones that wait for someone else, each under its heading", () => {
    const others = { forOthers: true };
    render(<ToDoList items={[{ ...item(1), ...others }, item(2), { ...item(3), ...others }]} empty="Nothing" />);
    expect(screen.getAllByRole("listitem").map((row) => row.querySelector("p")?.textContent)).toEqual(["Thing 2", "Thing 1", "Thing 3"]);
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["For you", "Waiting for others"]);
  });

  it("needs no heading when every row is of one kind", () => {
    render(<ToDoList items={[item(1), item(2)]} empty="Nothing" />);
    expect(screen.queryAllByRole("heading")).toHaveLength(0);
  });

  it("says when nothing waits instead of drawing an empty card", () => {
    render(<ToDoList items={[]} empty="Nothing waits for you." />);
    expect(screen.getByText("Nothing waits for you.")).toBeTruthy();
  });
});
