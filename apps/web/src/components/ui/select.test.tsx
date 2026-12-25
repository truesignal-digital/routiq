// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { openSelect } from "../../test-select.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select.js";

afterEach(cleanup);

// Aligned over its trigger, a list reopened with a value chosen widened a phone's page to four screens.
it("opens under its trigger, never over it", async () => {
  render(
    <Select defaultValue="b" items={[{ value: "a", label: "Brakes" }, { value: "b", label: "Engine" }]}>
      <SelectTrigger aria-label="Kind">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="a">Brakes</SelectItem>
        <SelectItem value="b">Engine</SelectItem>
      </SelectContent>
    </Select>,
  );
  await openSelect(userEvent.setup(), screen.getByRole("combobox", { name: "Kind" }));
  const list = document.querySelector("[data-slot=select-content]");
  expect(list?.getAttribute("data-align-trigger")).toBe("false");
});
