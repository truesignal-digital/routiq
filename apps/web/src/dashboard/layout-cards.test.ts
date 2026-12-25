import { describe, expect, it } from "vitest";
import { ROLES, type DashboardCard, type ModuleCode } from "@routiq/contracts";
import { testOverview } from "../finance/dashboard/test-overview.js";
import { landing, nextSlot, staysPut } from "./card-slots.js";
import { layoutAfter, listsOf, offeredCards, placeIn, standardLayout, withCard, withoutCard, type DashboardLayout } from "./layout-cards.js";

const ALL: ModuleCode[] = ["CORE", "ASSETS", "ACTIVITIES", "FINANCE"];
const EVERY: DashboardCard[] = ["result", "todo", "spending", "trucks", "months", "latest", "why", "branches", "comingUp", "fleet"];
const LAYOUT: DashboardLayout = [
  { card: "result", side: "LEFT" },
  { card: "todo", side: "RIGHT" },
  { card: "spending", side: "LEFT" },
  { card: "trucks", side: "RIGHT" },
];
const cards = (layout: DashboardLayout) => layout.map(({ card, side }) => `${card} ${side}`);

describe("the cards a person may have", () => {
  const overview = testOverview();

  it("offers every card to the three roles that read the company's money, and none to the others", () => {
    for (const role of ROLES) {
      const offered = offeredCards({ role, enabledModules: ALL, overview });
      expect(offered, role).toEqual(["DIRECTOR", "ADMIN", "FINANCE"].includes(role) ? EVERY : []);
    }
  });

  it("offers nothing without Money, and no vehicle card without Vehicles", () => {
    expect(offeredCards({ role: "DIRECTOR", enabledModules: ["CORE", "ASSETS"], overview })).toEqual([]);
    const offered = offeredCards({ role: "DIRECTOR", enabledModules: ["CORE", "FINANCE"], overview });
    expect(offered).not.toContain("trucks");
    expect(offered).not.toContain("fleet");
    expect(offered).not.toContain("branches");
    expect(offered).toContain("result");
  });

  it("leaves out what the server withheld, and branches where there is one", () => {
    const one = overview.branches?.slice(0, 1) ?? [];
    expect(offeredCards({ role: "ADMIN", enabledModules: ALL, overview: { ...overview, topVehicles: null } })).not.toContain("trucks");
    expect(offeredCards({ role: "ADMIN", enabledModules: ALL, overview: { ...overview, branches: null } })).not.toContain("branches");
    expect(offeredCards({ role: "ADMIN", enabledModules: ALL, overview: { ...overview, branches: one } })).not.toContain("branches");
  });

  it("leaves branches out where only one of them has vehicles", () => {
    const branches = (overview.branches ?? []).map((branch, index) => (index === 0 ? branch : { ...branch, vehicleCount: 0 }));
    expect(branches.length).toBeGreaterThan(1);
    expect(offeredCards({ role: "DIRECTOR", enabledModules: ALL, overview: { ...overview, branches } })).not.toContain("branches");
  });

  it("opens a director on the whole company, an administrator on the same without the branches, and Finance on what waits", () => {
    const administrator = ["result", "todo", "fleet", "spending", "trucks", "months"];
    expect(standardLayout("DIRECTOR").map(({ card }) => card)).toEqual([...administrator, "branches"]);
    expect(standardLayout("ADMIN").map(({ card }) => card)).toEqual(administrator);
    expect(standardLayout("FINANCE")[0]?.card).toBe("todo");
  });
});

describe("moving a card", () => {
  it("changes that card's place alone, on the side it lands", () => {
    const lists = placeIn(listsOf(LAYOUT, EVERY, true), "result", 1, 1);
    expect(cards(layoutAfter(LAYOUT, "result", lists))).toEqual(["todo RIGHT", "result RIGHT", "spending LEFT", "trucks RIGHT"]);
  });

  it("leaves a computer's sides alone when it is done on a phone", () => {
    const lists = placeIn(listsOf(LAYOUT, EVERY, false), "trucks", 0, 0);
    expect(cards(layoutAfter(LAYOUT, "trucks", lists))).toEqual(["trucks RIGHT", "result LEFT", "todo RIGHT", "spending LEFT"]);
  });

  it("keeps the cards this person is not shown", () => {
    const shown = EVERY.filter((card) => card !== "todo");
    const lists = placeIn(listsOf(LAYOUT, shown, false), "spending", 0, 0);
    expect(cards(layoutAfter(LAYOUT, "spending", lists))).toEqual(["spending LEFT", "result LEFT", "todo RIGHT", "trucks RIGHT"]);
  });

  it("goes to a column with nothing in it", () => {
    const left: DashboardLayout = [{ card: "result", side: "LEFT" }, { card: "todo", side: "LEFT" }];
    expect(cards(layoutAfter(left, "todo", placeIn(listsOf(left, EVERY, true), "todo", 1, 0)))).toEqual(["result LEFT", "todo RIGHT"]);
  });

  it("adds a card last on the shorter side, once, and takes one off", () => {
    expect(cards(withCard(withoutCard(LAYOUT, "todo"), "fleet", EVERY)).at(-1)).toBe("fleet RIGHT");
    expect(cards(withCard(LAYOUT, "result", EVERY)).filter((card) => card.startsWith("result"))).toHaveLength(1);
    expect(cards(withoutCard(LAYOUT, "todo"))).toEqual(["result LEFT", "spending LEFT", "trucks RIGHT"]);
  });
});

describe("the places a held card can land", () => {
  const lists = listsOf(LAYOUT, EVERY, true);

  it("treats the place before the card and the one after as staying put", () => {
    expect(staysPut(lists, "result", { list: 0, index: 0 })).toBe(true);
    expect(staysPut(lists, "result", { list: 0, index: 1 })).toBe(true);
    expect(staysPut(lists, "result", { list: 0, index: 2 })).toBe(false);
    expect(landing(lists, "result", { list: 0, index: 2 })).toEqual({ list: 0, index: 1 });
  });

  it("moves one real place for each arrow key, and stops at the edges", () => {
    expect(nextSlot(lists, "result", { list: 0, index: 0 }, "ArrowDown")).toEqual({ list: 0, index: 2 });
    expect(nextSlot(lists, "result", { list: 0, index: 2 }, "ArrowDown")).toBeUndefined();
    expect(nextSlot(lists, "result", { list: 0, index: 2 }, "ArrowUp")).toEqual({ list: 0, index: 0 });
    expect(nextSlot(lists, "result", { list: 0, index: 0 }, "ArrowRight")).toEqual({ list: 1, index: 0 });
    expect(nextSlot(lists, "result", { list: 0, index: 0 }, "ArrowLeft")).toBeUndefined();
    expect(nextSlot(listsOf(LAYOUT, EVERY, false), "result", { list: 0, index: 0 }, "ArrowRight")).toBeUndefined();
  });
});
