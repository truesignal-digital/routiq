// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("./FinanceDashboard.js", () => ({ MoneyOverviewBlocks: () => <div data-slot="money-overview" /> }));

const { FinanceOverviewScreen } = await import("./FinanceOverviewScreen.js");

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
    enabledModules: ["CORE", "ASSETS", "ACTIVITIES", "FINANCE"],
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
  };
  render(
    <MeCtx.Provider value={me}>
      <FinanceOverviewScreen />
    </MeCtx.Provider>,
  );
}

const page = () => document.querySelector("[data-slot='money-overview']");

beforeEach(() => navigate.mockClear());
afterEach(cleanup);

describe("Money overview by role", () => {
  it.each(["DIRECTOR", "ADMIN", "FINANCE", "CASHIER"] as const)("opens for %s", (role) => {
    renderAs(role);
    expect(page()).not.toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("sends a driver, who cannot read it, to their entries", () => {
    renderAs("DRIVER");
    expect(page()).toBeNull();
    expect(navigate).toHaveBeenCalledWith({ to: "/finance/entries", replace: true });
  });
});
