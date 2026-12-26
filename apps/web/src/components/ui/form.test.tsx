// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useForm } from "react-hook-form";
import { Form, FormField, FormItem, FormLabel } from "./form.js";

afterEach(cleanup);

function OneField() {
  const form = useForm({ defaultValues: { arrival: "" } });
  return (
    <Form {...form}>
      <FormField control={form.control} name="arrival" render={() => <FormItem><FormLabel>Arrival</FormLabel></FormItem>} />
    </Form>
  );
}

// Beside a taller field, a stretched grid would push the label down out of line with its neighbour's.
it("keeps a field's label at the top of its cell", () => {
  render(<OneField />);
  expect(document.querySelector("[data-slot=form-item]")!.classList).toContain("content-start");
});
