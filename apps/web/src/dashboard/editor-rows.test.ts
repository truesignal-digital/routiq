import { describe, expect, it } from "vitest";
import {
  addWidget,
  editorRows,
  moveRow,
  moveWidget,
  removeWidget,
  rowsToSave,
  setPair,
  type EditorRow,
} from "./editor-rows.js";
import type { DashboardRow } from "./widgets.js";

const COMPANY: readonly DashboardRow[] = [
  { layout: "full", widgets: [{ widget: "summary" }] },
  { layout: "lead", widgets: [{ widget: "why" }, { widget: "todo" }] },
  { layout: "full", widgets: [{ widget: "vehicles" }] },
  { layout: "thirds", widgets: [{ widget: "months" }, { widget: "branches" }, { widget: "comingUp" }] },
];
const company = () => editorRows(COMPANY);
const shape = (rows: readonly EditorRow[]) => rowsToSave(rows).map((row) => [row.layout, ...row.widgets]);

describe("the dashboard editor's rows (#770 slice 2)", () => {
  it("starts from a dashboard and saves it back unchanged", () => {
    expect(shape(company())).toEqual([
      ["full", "summary"],
      ["lead", "why", "todo"],
      ["full", "vehicles"],
      ["thirds", "months", "branches", "comingUp"],
    ]);
  });

  it("moves a widget within its row, and its row's layout follows the count when it moves to another", () => {
    const rows = company();
    const [, lead, , thirds] = rows;
    const swapped = moveWidget(rows, "todo", lead!.id, 0);
    expect(shape(swapped)[1]).toEqual(["lead", "todo", "why"]);
    const across = moveWidget(rows, "comingUp", lead!.id);
    // A row holds three: the lead row takes it and becomes thirds; the thirds row becomes a pair.
    expect(shape(across)[1]).toEqual(["thirds", "why", "todo", "comingUp"]);
    expect(shape(across)[3]).toEqual(["lead", "months", "branches"]);
    expect(thirds!.widgets).toHaveLength(3);
  });

  it("refuses a fourth widget in a row", () => {
    const rows = company();
    const thirds = rows[3]!;
    expect(shape(moveWidget(rows, "summary", thirds.id))).toEqual(shape(rows));
  });

  it("drops a row a move leaves empty when saving", () => {
    const rows = company();
    const moved = moveWidget(rows, "summary", rows[2]!.id);
    expect(shape(moved)).toEqual([
      ["lead", "why", "todo"],
      ["lead", "vehicles", "summary"],
      ["thirds", "months", "branches", "comingUp"],
    ]);
  });

  it("reorders rows, takes a widget off and puts it back on a row of its own", () => {
    const rows = company();
    expect(shape(moveRow(rows, rows[3]!.id, 0))[0]).toEqual(["thirds", "months", "branches", "comingUp"]);
    const without = removeWidget(rows, "summary");
    expect(shape(without)).toHaveLength(3);
    expect(shape(addWidget(without, "summary")).at(-1)).toEqual(["full", "summary"]);
    expect(addWidget(rows, "summary")).toHaveLength(4);
  });

  it("lets a pair choose a lead and a side, or two halves", () => {
    const rows = company();
    expect(shape(setPair(rows, rows[1]!.id, "halves"))[1]).toEqual(["halves", "why", "todo"]);
  });
});
