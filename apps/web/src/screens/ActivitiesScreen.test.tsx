// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseActivitiesParams } from "../activities/useActivities.js";
import { applyNavigate, resetSearch, useTestSearch } from "../test-router.js";

/** One record per distinct query key — an unchanged key is a cache hit. */
const issuedQueries: UseActivitiesParams[] = [];

function recordQuery(params: UseActivitiesParams): void {
  const previous = issuedQueries[issuedQueries.length - 1];
  if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(params)) return;
  issuedQueries.push(params);
}

vi.mock("react-i18next", async () => {
  const actual = await vi.importActual("react-i18next");
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, options?: Record<string, unknown>) =>
        key === "activities.state.closedWithGaps"
          ? `Closed, ${String(options?.["count"])} gaps`
          : key,
      i18n: { language: "en", resolvedLanguage: "en", exists: () => true, t: (k: string) => k },
    }),
    initReactI18next: { type: "3rdParty", init: () => {} },
  };
});

const navigate = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => (options: unknown) => {
    applyNavigate(options);
    return navigate(options);
  },
  useParams: () => ({}),
  useSearch: () => useTestSearch(),
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

let shownRows: readonly unknown[] = [];

const activityRows = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    activityNumber: "DLA-2026-00042",
    activityType: { code: "HAULAGE_JOB", labelFr: "Job de halage", labelEn: "Haulage job" },
    status: "CLOSED" as const,
    completeness: "COMPLETE_WITH_EXCEPTIONS" as const,
    completenessCodes: ["ACTIVITY_MISSING_END_READING" as const],
    startedAt: "2026-07-14T06:10:00.000Z",
    endedAt: "2026-07-15T09:00:00.000Z",
    customerName: "Brasseries du Cameroun",
    clientReference: "WB-4471",
    branchId: "22222222-2222-4222-8222-222222222222",
    primaryAssetId: "00000000-0000-4000-8000-000000000014",
    primaryAssetCode: "CMR-TR-014",
    legCount: 2,
    crewCount: 1,
  },
  {
    id: "33333333-3333-4333-8333-333333333333",
    activityNumber: "DLA-2026-00043",
    activityType: { code: "HAULAGE_JOB", labelFr: "Job de halage", labelEn: "Haulage job" },
    status: "OPEN" as const,
    completeness: null,
    completenessCodes: [],
    startedAt: "2026-07-16T06:00:00.000Z",
    endedAt: null,
    customerName: null,
    clientReference: null,
    branchId: "22222222-2222-4222-8222-222222222222",
    primaryAssetId: "00000000-0000-4000-8000-000000000009",
    primaryAssetCode: "CMR-TR-009",
    legCount: 0,
    crewCount: 0,
  },
];

vi.mock("../activities/useActivities.js", () => ({
  useActivitySummary: () => ({
    data: {
      week: { from: "2026-10-05", to: "2026-10-11" },
      thisWeek: 3,
      open: 2,
      incomplete: 1,
      weekKm: 224,
    },
    isPending: false,
    isError: false,
  }),
  useActivities: (params: UseActivitiesParams) => {
    recordQuery(params);
    return {
      data: { pages: [{ items: shownRows, nextCursor: null }] },
      isError: false,
      isPending: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    };
  },
}));

vi.mock("../reference/asset-registration.js", () => ({
  useAssetRegistrationReference: () => ({
    data: {
      assetClasses: [],
      branches: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          code: "DLA",
          name: "Douala",
        },
      ],
    },
  }),
}));

vi.mock("../assets/useAssetOptions.js", () => ({
  useAssetOptions: () => [
    {
      value: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      label: "CMR-TR-014",
    },
  ],
}));

const me = {
  role: "ADMIN" as const,
  enabledModules: ["CORE", "ACTIVITIES"] as const,
};

vi.mock("../auth/me.js", async () => {
  const actual = await vi.importActual<typeof import("../auth/me.js")>("../auth/me.js");
  return { ...actual, useMeContext: () => meValue };
});

let meValue: unknown = me;

const { ActivitiesScreen } = await import("./ActivitiesScreen.js");
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ActivitiesScreen />
    </QueryClientProvider>,
  );

describe("ActivitiesScreen", () => {
  beforeEach(() => {
    issuedQueries.length = 0;
    navigate.mockClear();
    meValue = me;
    shownRows = activityRows;
    resetSearch({});
  });
  afterEach(cleanup);

  it("lists jobs with their number and carrier", async () => {
    show();
    expect(await screen.findByText("DLA-2026-00042")).toBeTruthy();
    expect(screen.getByText("CMR-TR-014")).toBeTruthy();
    expect(screen.getByText("DLA-2026-00043")).toBeTruthy();
  });

  it("surfaces the exception count rather than hiding it behind the row", async () => {
    show();
    // §3.4 inv. 6 lets a job close with gaps; the list has to say so, or the
    // reader takes an incomplete record for a complete one.
    expect(await screen.findByText("Closed, 1 gaps")).toBeTruthy();
  });

  it("asks the server to filter rather than narrowing the loaded page", async () => {
    show();
    await screen.findByText("DLA-2026-00042");

    await userEvent.click(screen.getByRole("button", { name: "dataTable.filters" }));
    const status = await screen.findByRole("combobox", { name: /status/i });
    await userEvent.click(status);
    await userEvent.click(await screen.findByRole("option", { name: "activities.status.OPEN" }));

    // Filtering client-side would describe the page, not the fleet.
    await waitFor(() => {
      expect(issuedQueries.some((query) => query.status === "OPEN")).toBe(true);
    });
  });

  it("asks for a named missing fact or for anything missing through one filter", async () => {
    show();
    await screen.findByText("DLA-2026-00042");
    await userEvent.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await screen.findByRole("combobox", { name: "activities.filters.gaps" });
    const choose = async (option: string) => {
      await userEvent.click(screen.getByRole("combobox", { name: "activities.filters.gaps" }));
      await userEvent.click(await screen.findByRole("option", { name: `activities.filters.gapOptions.${option}` }));
    };

    await choose("km");
    await waitFor(() => expect(issuedQueries.at(-1)?.missing).toBe("km"));
    expect(issuedQueries.at(-1)?.completeness).toBeUndefined();

    await choose("COMPLETE_WITH_EXCEPTIONS");
    await waitFor(() => expect(issuedQueries.at(-1)?.completeness).toBe("COMPLETE_WITH_EXCEPTIONS"));
    expect(issuedQueries.at(-1)?.missing).toBeUndefined();
  });

  it("keeps an Overview link's filter: the closed trips with no km", async () => {
    resetSearch({ missing: "km" });
    show();
    await screen.findByText("DLA-2026-00042");
    expect(issuedQueries.at(-1)?.missing).toBe("km");
    expect(document.querySelector("[data-slot='filter-chip']")!.textContent).toBe(
      "dataTable.filterIs",
    );
  });

  it("shows the dates and the status, and keeps the other filters behind one button", async () => {
    show();
    await screen.findByText("DLA-2026-00042");
    expect(screen.getAllByRole("combobox").map((box) => box.getAttribute("aria-label"))).toEqual(["activities.filters.status"]);
    expect(screen.getByRole("button", { name: "activities.filters.from – activities.filters.to" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await screen.findByRole("combobox", { name: "activities.filters.gaps" });
    expect(screen.getAllByRole("combobox")).toHaveLength(3);
  });

  it("says nothing matches, not that there is no trip, when a filter empties the list", async () => {
    shownRows = [];
    resetSearch({ status: "CLOSED" });
    show();
    expect(await screen.findByText("dataTable.noMatch")).toBeTruthy();
    expect(screen.queryByText("activities.emptyHint")).toBeNull();
  });

  it("offers the first sheet from an empty list, only to those who may record one", async () => {
    shownRows = [];
    const { unmount } = show();
    expect(await screen.findByText("activities.emptyHint")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "commands.record-journey-sheet.label" }));
    expect(navigate).toHaveBeenLastCalledWith({ to: "/activities/record" });
    unmount();

    meValue = { ...me, role: "TECHNICIAN" };
    show();
    expect(await screen.findByText("activities.emptyHint")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "commands.record-journey-sheet.label" })).toBeNull();
  });

  it("offers a blank sheet to print only to those who may record one", async () => {
    const { unmount } = show();
    await userEvent.click(await screen.findByRole("button", { name: "dataTable.listActions" }));
    expect(await screen.findByRole("menuitem", { name: "common.printBlank" })).toBeTruthy();
    unmount();

    meValue = { ...me, role: "TECHNICIAN" };
    show();
    await userEvent.click(await screen.findByRole("button", { name: "dataTable.listActions" }));
    expect(await screen.findByRole("menuitemcheckbox", { name: "activities.columns.endedAt" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "common.printBlank" })).toBeNull();
  });

  it("owns no branch filter: the shell's switcher is the only branch state", async () => {
    show();
    await screen.findByText("DLA-2026-00042");

    // `useActivities` is a branch-scoped read, so the ambient agency reaches it
    // through the shared query layer; a toolbar copy could only contradict it.
    expect(
      screen.queryByRole("combobox", { name: "activities.filters.branch" }),
    ).toBeNull();
    expect(issuedQueries.at(-1)?.branchId).toBeUndefined();
  });

  it("sends asset filter to the server query", async () => {
    show();
    await screen.findByText("DLA-2026-00042");

    await userEvent.click(screen.getByRole("button", { name: "dataTable.filters" }));
    await userEvent.click(
      await screen.findByRole("combobox", { name: "activities.filters.asset" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "CMR-TR-014" }),
    );

    await waitFor(() => {
      expect(issuedQueries.at(-1)?.assetId).toBe(
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      );
    });
  });

  it("sends date range filters to the server query", async () => {
    show();
    await screen.findByText("DLA-2026-00042");

    await userEvent.click(
      screen.getByRole("button", {
        name: "activities.filters.from – activities.filters.to",
      }),
    );

    const current = new Date();
    const rangeFrom = new Date(current.getFullYear(), current.getMonth(), 1);
    const rangeTo = new Date(current.getFullYear(), current.getMonth(), 2);
    // The calendar reads each day out day first: "Thursday, 1 October 2026" (#712).
    const fullDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "full" });
    const isoDate = (date: Date) =>
      [
        String(date.getFullYear()).padStart(4, "0"),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0"),
      ].join("-");

    await userEvent.click(
      await screen.findByRole("button", { name: fullDate.format(rangeFrom) }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: fullDate.format(rangeTo) }),
    );

    await waitFor(() => {
      expect(issuedQueries.at(-1)).toMatchObject({
        from: isoDate(rangeFrom),
        to: isoDate(rangeTo),
      });
    });
  });

  it("hides the crew count at first, and toggles it and the end date from the columns menu", async () => {
    show();
    expect(
      await screen.findByRole("columnheader", { name: "activities.columns.endedAt" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("columnheader", { name: "activities.columns.crewCount" }),
    ).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "dataTable.listActions" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitemcheckbox", {
        name: "activities.columns.endedAt",
      }),
    );
    await userEvent.click(
      await screen.findByRole("menuitemcheckbox", {
        name: "activities.columns.crewCount",
      }),
    );

    expect(
      screen.queryByRole("columnheader", { name: "activities.columns.endedAt" }),
    ).toBeNull();
    expect(
      screen.getByRole("columnheader", { name: "activities.columns.crewCount" }),
    ).toBeTruthy();
  });

  it("sorts on the read's default order", () => {
    show();
    expect(issuedQueries[0]?.sort).toBe("startedAt:desc");
  });

  // With Trips off the shell never opens this screen: modules/manifests.test.tsx.
});
