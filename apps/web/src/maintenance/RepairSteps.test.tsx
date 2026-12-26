// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MeCtx } from "../auth/me.js";
import { i18n } from "../i18n/index.js";
import { actor, issueRow, me, ME_ID, OTHER_ID, workOrderRow } from "../vehicle/test/fixtures.js";
import { problemFacts, workOrderFacts, type RepairFacts } from "./repair-progress.js";
import { initialsOf, RepairStepBadge } from "./RepairStatusBadge.js";
import { RepairSteps } from "./RepairSteps.js";

const show = (facts: RepairFacts, badge = false) =>
  render(<MeCtx.Provider value={me("TECHNICIAN")}>{badge ? <RepairStepBadge facts={facts} /> : <RepairSteps facts={facts} />}</MeCtx.Provider>);
const taken = (principalId: string, name: string | null) =>
  problemFacts(issueRow({ takenBy: actor(principalId, name), takenAt: "2026-09-22T09:00:00.000Z" }));

describe("the steps of a repair", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });
  afterAll(async () => {
    await i18n.changeLanguage("fr-CM");
  });
  afterEach(cleanup);

  it("names every step to a screen reader and marks the one it stands at", () => {
    show(taken(OTHER_ID, "Hervé Mbarga"));
    const steps = screen.getByRole("list", { name: "Where the repair stands" });
    expect(steps.querySelectorAll("li")).toHaveLength(5);
    expect(steps.querySelectorAll("[aria-current=step]")).toHaveLength(1);
    expect(steps.querySelector("[aria-current=step]")?.textContent).toContain("Hervé Mbarga is on it");
    expect(steps.querySelector("[aria-current=step] [data-state=now]")?.textContent).toBe("HM");
  });

  it("speaks to the person who is on it, and still says somebody is when the name is unknown", () => {
    const mine = show(taken(ME_ID, "Sali Ahmadou"), true);
    expect(mine.container.textContent).toContain("You're on it");
    mine.unmount();
    expect(show(taken(OTHER_ID, null), true).container.textContent).toMatch(/is on it/);
  });

  it("says how it ended instead of steps that will never come", () => {
    show(workOrderFacts(workOrderRow("CANCELLED")));
    expect(screen.getByText("Cancelled")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("shows a person and words for the second step while nobody is on it", () => {
    show(problemFacts(issueRow()));
    const second = screen.getByRole("list", { name: "Where the repair stands" }).querySelectorAll("li")[1]!;
    expect(second.textContent).toContain("Taken on");
    expect(second.textContent).not.toContain("?");
    expect(second.querySelector(".lucide-user-round")).toBeTruthy();
  });

  it("says when the repair under way began, never as if it were over", () => {
    show(workOrderFacts(workOrderRow("APPROVED")));
    const now = screen.getByRole("list", { name: "Where the repair stands" }).querySelector("[aria-current=step]")!;
    expect(now.querySelector("time")?.textContent).toMatch(/^Repair started .+/);
  });

  it("takes initials from the first and last word of a name", () => {
    expect(["Hervé Mbarga", "Émilienne", "Jean-Paul Etoga", "", null].map(initialsOf)).toEqual(["HM", "É", "JE", "", ""]);
  });
});
