// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModulePage } from "./module-page.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);

const tabs = [
  { key: "overview", label: "Overview", to: "/x" },
  { key: "list", label: "List", to: "/x/list" },
  { key: "queue", label: "Queue", to: "/x/queue", count: 3, countLabel: "3 waiting" },
] as const;

describe("ModulePage (#664)", () => {
  it("draws the header once, then the tabs as links, the active one selected", () => {
    render(
      <ModulePage title="Money" tabs={tabs} active="list" tabsLabel="Sections">
        <p>Body</p>
      </ModulePage>,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Money");
    const triggers = screen.getAllByRole("tab");
    expect(triggers.map((tab) => tab.getAttribute("href"))).toEqual(["/x", "/x/list", "/x/queue"]);
    expect(triggers.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(triggers[2]?.textContent).toBe("Queue3 3 waiting");
    expect(screen.getByText("Body")).toBeTruthy();
  });

  it("draws no bar for a single tab and no count at zero", () => {
    const { rerender } = render(
      <ModulePage title="Money" tabs={[tabs[1]]} active="list" tabsLabel="Sections">
        <p>Body</p>
      </ModulePage>,
    );
    expect(screen.queryByRole("navigation", { name: "Sections" })).toBeNull();

    rerender(
      <ModulePage title="Money" tabs={[tabs[0], { ...tabs[2], count: 0 }]} active="overview" tabsLabel="Sections">
        <p>Body</p>
      </ModulePage>,
    );
    expect(document.querySelector('[data-slot="module-page-tab-count"]')).toBeNull();
  });

  it("brings the open tab into view when it sits past the edge of the bar", () => {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return (this.getAttribute("aria-selected") === "true" ? { left: 500, width: 100 } : { left: 0, width: 360 }) as DOMRect;
    });
    render(
      <ModulePage title="Stock" tabs={tabs} active="queue" tabsLabel="Sections">
        <p>Body</p>
      </ModulePage>,
    );
    expect(screen.getByRole("navigation", { name: "Sections" }).scrollLeft).toBe(370);
    rect.mockRestore();
  });

  it("brings the open tab back when a count or the font widens the bar after the first scroll", () => {
    const observers: Array<{ resized: () => void; observed: Element[] }> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observed: Element[] = [];
        constructor(resized: () => void) {
          observers.push({ resized, observed: this.observed });
        }
        observe = (element: Element) => this.observed.push(element);
        unobserve = () => {};
        disconnect = () => {};
      },
    );
    let left = 130;
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return (this.getAttribute("aria-selected") === "true" ? { left, width: 100 } : { left: 0, width: 360 }) as DOMRect;
    });
    render(
      <ModulePage title="Stock" tabs={tabs} active="queue" tabsLabel="Sections">
        <p>Body</p>
      </ModulePage>,
    );
    const bar = screen.getByRole("navigation", { name: "Sections" });
    expect(bar.scrollLeft).toBe(0);
    const sizes = observers.find(({ observed }) => observed.includes(bar));
    expect(sizes?.observed).toEqual([bar, ...screen.getAllByRole("tab")]);
    left = 300;
    sizes?.resized();
    expect(bar.scrollLeft).toBe(170);
    rect.mockRestore();
    vi.unstubAllGlobals();
  });
});
