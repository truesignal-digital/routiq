// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";

const navigate = vi.fn();
const routeSearch = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useSearch: () => routeSearch.current,
}));

vi.mock("../finance/WaitingApprovals.js", () => ({
  WaitingApprovals: ({ branch, onBranchChange }: { branch?: string; onBranchChange: (branch: string) => void }) => (
    <button data-testid="queue" data-branch={branch} onClick={() => onBranchChange("all")} />
  ),
}));

const { FinanceApproveScreen } = await import("./FinanceApproveScreen.js");

function renderAs(role: Role) {
  const me: MeContext = {
    workspaceId: "00000000-0000-4000-8000-000000000001",
    principalId: "00000000-0000-4000-8000-000000000002",
    principalType: "HUMAN",
    membershipId: "00000000-0000-4000-8000-000000000003",
    displayName: "Sali Ahmadou",
    workspaceName: "Transports Ngwa",
    role,
    branchScope: "ALL",
    enabledModules: ["CORE", "FINANCE"],
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
  };
  return render(
    <MeCtx.Provider value={me}>
      <FinanceApproveScreen />
    </MeCtx.Provider>,
  );
}

beforeEach(() => {
  navigate.mockClear();
  routeSearch.current = {};
});

afterEach(cleanup);

describe("Money › To approve (#664)", () => {
  it("is the approver's queue, preset to the shell's branch", () => {
    renderAs("FINANCE");
    expect(screen.getByTestId("queue").dataset["branch"]).toBeUndefined();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("writes the chosen branch in the address, so a reload or a sent link keeps it", () => {
    renderAs("FINANCE");
    screen.getByTestId("queue").click();
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: ".", replace: true, search: { branch: "all" } }),
    );
  });

  it("opens widened when a link already named the other branches", () => {
    routeSearch.current = { branch: "all" };
    renderAs("DIRECTOR");
    expect(screen.getByTestId("queue").dataset["branch"]).toBe("all");
  });

  it("sends anyone who decides nothing to Entries", () => {
    renderAs("CASHIER");
    expect(screen.queryByTestId("queue")).toBeNull();
    expect(navigate).toHaveBeenCalledWith({ to: "/finance/entries", replace: true });
  });
});
