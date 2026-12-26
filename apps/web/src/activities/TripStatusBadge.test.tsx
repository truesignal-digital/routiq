// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import {
  LegLoadBadge,
  TripStatusBadge,
  tripIconTone,
  type TripStatusFacts,
} from "./TripStatusBadge.js";

const LAST_YEAR = "2025-07-20T06:00:00.000Z";
const FAR_AHEAD = "2099-01-01T06:00:00.000Z";
const open: TripStatusFacts = {
  status: "OPEN",
  completeness: null,
  completenessCodes: [],
  startedAt: LAST_YEAR,
  endedAt: null,
};
const startsLater: TripStatusFacts = { ...open, startedAt: FAR_AHEAD };
const toClose: TripStatusFacts = { ...open, endedAt: LAST_YEAR };
const planned: TripStatusFacts = { ...open, status: "PLANNED", startedAt: null };
const closed: TripStatusFacts = { ...toClose, status: "CLOSED", completeness: "COMPLETE" };
const closedWithGaps: TripStatusFacts = {
  ...closed,
  completeness: "COMPLETE_WITH_EXCEPTIONS",
  completenessCodes: ["ACTIVITY_MISSING_CREW", "ACTIVITY_NO_REVENUE"],
};

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

afterEach(cleanup);

describe("trip status badge", () => {
  // #177: a closed trip was grey in the list and green in the detail.
  const cases = [
    ["that left and is not back", open, "bg-info/10", "lucide-route", "In progress"],
    ["that leaves on a later day", startsLater, "bg-foreground/[0.05]", "lucide-calendar-clock", "Starts later"],
    ["that is back but not closed", toClose, "bg-warning/10", "lucide-route", "To close"],
    ["that is planned", planned, "bg-foreground/[0.05]", "lucide-calendar-clock", "Planned"],
    ["closed with gaps", closedWithGaps, "bg-warning/10", "lucide-triangle-alert", "Closed, 2 things missing"],
  ] as const;

  it.each(cases)("shows a trip %s with its one tone, glyph and label", (_, trip, tone, icon, label) => {
    const { container } = render(<TripStatusBadge trip={trip} />);
    const badge = container.firstElementChild;

    expect(badge?.className).toContain(tone);
    expect(badge?.querySelector(`.${icon}`)).toBeTruthy();
    expect(badge?.textContent).toBe(label);
  });

  it("says a complete closed trip as plainly as the others: icon, word and colour", () => {
    const { container } = render(<TripStatusBadge trip={closed} />);
    expect(container.textContent).toBe("Closed");
    expect(container.querySelector("[data-slot=badge] svg")).toBeTruthy();
  });

  it("speaks French by default", async () => {
    await i18n.changeLanguage("fr-CM");
    try {
      render(<TripStatusBadge trip={open} />);
      expect(screen.getByText("En cours")).toBeTruthy();
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("a cancelled trip never reads as closed", () => {
    render(<TripStatusBadge trip={{ ...open, status: "CANCELLED" }} />);
    expect(screen.getByText("Cancelled")).toBeTruthy();
  });

  it("marks a row icon only while the trip is out or waits to be closed", () => {
    expect(tripIconTone(open)).toBe("info");
    expect(tripIconTone(toClose)).toBe("warning");
    expect(tripIconTone(startsLater)).toBe("neutral");
    expect(tripIconTone(closed)).toBe("neutral");
  });
});

describe("leg load badge", () => {
  const cases = [
    ["LADEN", "bg-success/10", "Laden"],
    ["PARTIAL", "bg-info/10", "Partial"],
    ["EMPTY", "bg-foreground/[0.05]", "Empty"],
  ] as const;

  it.each(cases)("shows a %s leg with its tone", (state, tone, label) => {
    const { container } = render(<LegLoadBadge state={state} />);

    expect(container.firstElementChild?.className).toContain(tone);
    expect(container.firstElementChild?.textContent).toBe(label);
    expect(container.querySelector("svg")).toBeNull();
  });
});
