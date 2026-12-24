// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandSubmission } from "@routiq/contracts";
import type { CommandClient, SubmitResult } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { DashboardEditor } from "./DashboardEditor.js";
import { DASHBOARD_WIDGETS, type DashboardRow } from "./widgets.js";

const FLEET: readonly DashboardRow[] = [
  { layout: "lead", widgets: [{ widget: "todo" }, { widget: "comingUp" }] },
  { layout: "full", widgets: [{ widget: "vehicles" }] },
];

const ok: SubmitResult = {
  ok: true,
  outcome: { commandId: "c1", status: "COMMITTED", recordId: "d1", rowVersion: 1, warnings: [] } as never,
};

function fakeClient(result: SubmitResult = ok) {
  const sent: CommandSubmission<unknown>[] = [];
  const client: CommandClient = {
    submit: (submission) => {
      sent.push(submission as CommandSubmission<unknown>);
      return Promise.resolve(result);
    },
  };
  return { client, sent };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("DashboardEditor (#770 slice 2)", () => {
  it("saves a copy of a ready-made dashboard as a new one of the viewer's own, over version 0", async () => {
    const { client, sent } = fakeClient();
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(
      <DashboardEditor
        rows={FLEET}
        name="My Fleet"
        available={DASHBOARD_WIDGETS}
        client={client}
        onSaved={onSaved}
        onRemoved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Take Coming up off the dashboard" }));
    await user.click(screen.getByRole("button", { name: "Add Month by month" }));
    await user.click(screen.getByRole("button", { name: "Save dashboard" }));

    expect(sent).toHaveLength(1);
    const [submission] = sent;
    expect(submission?.name).toBe("save-my-dashboard");
    expect(submission?.envelope.expectedVersion).toBe(0);
    const payload = submission?.payload as { dashboardId: string; name: string; rows: unknown };
    expect(payload.name).toBe("My Fleet");
    expect(payload.rows).toEqual([
      { layout: "full", widgets: ["todo"] },
      { layout: "full", widgets: ["vehicles"] },
      { layout: "full", widgets: ["months"] },
    ]);
    expect(onSaved).toHaveBeenCalledWith(payload.dashboardId);
  });

  it("changes one of the viewer's own over the version they read, and removes it after asking", async () => {
    const { client, sent } = fakeClient();
    const onRemoved = vi.fn();
    const user = userEvent.setup();
    const mine = { id: "0b7c1a52-3f0e-4c3a-9a51-6f5b1d1c2e3f", name: "Monday", version: 3 };
    render(
      <DashboardEditor
        mine={mine}
        rows={[{ layout: "lead", widgets: [{ widget: "todo" }, { widget: "comingUp" }] }]}
        name="unused"
        available={DASHBOARD_WIDGETS}
        client={client}
        onSaved={vi.fn()}
        onRemoved={onRemoved}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Name")).toHaveProperty("value", "Monday");
    await user.click(screen.getByRole("radio", { name: "Two halves" }));
    await user.click(screen.getByRole("button", { name: "Save dashboard" }));
    expect(sent[0]?.envelope.expectedVersion).toBe(3);
    expect((sent[0]?.payload as { dashboardId: string; rows: unknown }).dashboardId).toBe(mine.id);
    expect((sent[0]?.payload as { rows: unknown }).rows).toEqual([{ layout: "halves", widgets: ["todo", "comingUp"] }]);

    await user.click(screen.getByRole("button", { name: "Remove dashboard" }));
    const confirm = screen.getByRole("alert");
    expect(confirm.textContent).toContain("Monday");
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    expect(sent[1]?.name).toBe("remove-my-dashboard");
    expect(sent[1]?.envelope.expectedVersion).toBe(3);
    expect(onRemoved).toHaveBeenCalled();
  });

  it("moves a row with the keyboard", async () => {
    const { client, sent } = fakeClient();
    const user = userEvent.setup();
    render(
      <DashboardEditor
        rows={FLEET}
        name="Keys"
        available={DASHBOARD_WIDGETS}
        client={client}
        onSaved={vi.fn()}
        onRemoved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    screen.getByRole("button", { name: "Move row 2" }).focus();
    await user.keyboard("[Space]");
    await user.keyboard("[ArrowUp]");
    await user.keyboard("[Space]");
    await user.click(screen.getByRole("button", { name: "Save dashboard" }));
    expect((sent[0]?.payload as { rows: { widgets: string[] }[] }).rows.map((row) => row.widgets)).toEqual([
      ["vehicles"],
      ["todo", "comingUp"],
    ]);
  });

  it("puts the rows back when a drag is cancelled", async () => {
    const { client, sent } = fakeClient();
    const user = userEvent.setup();
    render(
      <DashboardEditor
        rows={FLEET}
        name="Keys"
        available={DASHBOARD_WIDGETS}
        client={client}
        onSaved={vi.fn()}
        onRemoved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    screen.getByRole("button", { name: "Move row 2" }).focus();
    await user.keyboard("[Space]");
    await user.keyboard("[ArrowUp]");
    await user.keyboard("[Escape]");
    await user.click(screen.getByRole("button", { name: "Save dashboard" }));
    expect((sent[0]?.payload as { rows: { widgets: string[] }[] }).rows.map((row) => row.widgets)).toEqual([
      ["todo", "comingUp"],
      ["vehicles"],
    ]);
  });

  it("will not save with no name or no widget", async () => {
    const { client } = fakeClient();
    const user = userEvent.setup();
    render(
      <DashboardEditor
        rows={[]}
        name="Empty"
        available={DASHBOARD_WIDGETS}
        client={client}
        onSaved={vi.fn()}
        onRemoved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Add To do" }));
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", false);
    await user.clear(screen.getByLabelText("Name"));
    expect(screen.getByRole("button", { name: "Save dashboard" })).toHaveProperty("disabled", true);
  });
});
