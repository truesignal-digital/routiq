// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import {
  CommandForm,
  FormDialog,
  FormDialogHeader,
  FormHostStep,
  FormOwnTitle,
  formDialogClassName,
  PinnedField,
  ReasonField,
  type CommandFormProps,
  type CommandSurface,
} from "./command-form.js";

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

afterEach(cleanup);

type Overrides = Partial<Omit<CommandFormProps, "surface" | "title">>;

function base(overrides: Overrides) {
  return {
    description: "Declare what was done.",
    command: "complete-work-order" as const,
    ready: true,
    submitting: false,
    onSubmit: vi.fn(),
    onDismiss: vi.fn(),
    ...overrides,
  };
}

const field = (
  <label>
    Summary
    <input name="summary" />
  </label>
);

/** A form its host holds: the host owns the dialog, the form fills it. */
function inPanel(children: ReactNode) {
  return render(<FormDialog onClose={vi.fn()}>{children}</FormDialog>);
}

describe("CommandForm in its host's dialog", () => {
  it("names the dialog after the form and leads back to the record", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    inPanel(
      <CommandForm
        surface="panel"
        title="Finish the repair"
        back={{ label: "WO-00ab12 · Brake pads", onBack }}
        {...base({})}
      >
        {field}
      </CommandForm>,
    );

    const panel = screen.getByRole("dialog", { name: "Finish the repair" });
    expect(within(panel).getByText("Declare what was done.")).toBeTruthy();
    await user.click(
      within(panel).getByRole("button", { name: "Back to WO-00ab12 · Brake pads" }),
    );
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("leads back to the step it was chosen from on every size, asking first once something is typed", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    inPanel(
      <FormHostStep back={{ label: "Action", onBack }}>
        <CommandForm surface="panel" title="Finish the repair" {...base({})}>
          {field}
        </CommandForm>
      </FormHostStep>,
    );

    const back = screen.getByRole("button", { name: "Back to Action" });
    expect(back.classList.contains("md:hidden")).toBe(false);
    await user.type(screen.getByRole("textbox", { name: "Summary" }), "Pads");
    await user.click(back);
    expect(onBack).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("is named in the words the member chose, and by its own title once it moves to a second step", () => {
    inPanel(
      <FormHostStep title="A vehicle has a problem">
        <CommandForm surface="panel" title="Report a problem" {...base({})}>
          {field}
        </CommandForm>
        <FormOwnTitle>
          <CommandForm surface="panel" title="Plan the repair" {...base({})}>
            {field}
          </CommandForm>
        </FormOwnTitle>
      </FormHostStep>,
    );

    expect(screen.getByText("A vehicle has a problem")).toBeTruthy();
    expect(screen.queryByText("Report a problem")).toBeNull();
    expect(screen.getByText("Plan the repair")).toBeTruthy();
  });

  it("drops that way back once saved, and in a form opened over it", () => {
    const host = (children: ReactNode) => (
      <FormHostStep back={{ label: "Action", onBack: vi.fn() }}>{children}</FormHostStep>
    );
    inPanel(
      host(
        <CommandForm surface="panel" title="Finish the repair" {...base({ done: { title: "Saved", body: "Done." } })}>
          {field}
        </CommandForm>,
      ),
    );
    expect(screen.queryByRole("button", { name: "Back to Action" })).toBeNull();
    cleanup();

    render(
      host(
        <FormDialog onClose={vi.fn()}>
          <FormDialogHeader title="New item" />
        </FormDialog>,
      ),
    );
    expect(screen.getByRole("dialog", { name: "New item" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to Action" })).toBeNull();
  });

  it("submits from the sticky footer, and only once the form is ready", async () => {
    const user = userEvent.setup();
    const props = base({ ready: false });
    const { rerender } = inPanel(
      <CommandForm surface="panel" title="Finish the repair" {...props}>
        {field}
      </CommandForm>,
    );

    const submit = screen.getByRole("button", { name: "Finish the repair" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("Summary"), "Pads{Enter}");
    expect(props.onSubmit).not.toHaveBeenCalled();

    rerender(
      <FormDialog onClose={vi.fn()}>
        <CommandForm surface="panel" title="Finish the repair" {...props} ready>
          {field}
        </CommandForm>
      </FormDialog>,
    );
    await user.click(screen.getByRole("button", { name: "Finish the repair" }));
    expect(props.onSubmit).toHaveBeenCalledOnce();
  });

  it("keeps an ordinary failure above the untouched fields", () => {
    inPanel(
      <CommandForm
        surface="panel"
        title="Finish the repair"
        {...base({ error: "PERIOD_LOCKED" })}
      >
        {field}
      </CommandForm>,
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByLabelText("Summary")).toBeTruthy();
  });
});

describe("CommandForm outcomes that replace the form", () => {
  it("VERSION_CONFLICT offers a refresh in place of the fields", async () => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    render(
      <CommandForm
        surface="dialog"
        title="Reject the work order"
        {...base({ error: "VERSION_CONFLICT", onReload })}
      >
        {field}
      </CommandForm>,
    );

    expect(screen.getByRole("alert").textContent).toContain("Modified elsewhere");
    expect(screen.queryByLabelText("Summary")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(onReload).toHaveBeenCalledOnce();
  });

  it("APPROVAL_REQUIRED informs rather than alarms, and closes", async () => {
    const user = userEvent.setup();
    const props = base({ error: "APPROVAL_REQUIRED" });
    render(
      <CommandForm surface="dialog" title="Transfer" {...props}>
        {field}
      </CommandForm>,
    );

    expect(screen.getByRole("status").textContent).toContain("Approval required");
    expect(screen.queryByRole("alert")).toBeNull();
    // The dialog's own corner ✕ is also "Close"; this is the footer's.
    const close = screen
      .getAllByRole("button", { name: "Close" })
      .find((button) => button.getAttribute("data-slot") !== "sheet-close");
    await user.click(close!);
    expect(props.onDismiss).toHaveBeenCalled();
  });

  it("uses the host's wording when it names the record", () => {
    render(
      <CommandForm
        surface="dialog"
        title="Assign"
        {...base({
          error: "VERSION_CONFLICT",
          conflict: { title: "Asset changed", body: "Refresh the asset." },
        })}
      >
        {field}
      </CommandForm>,
    );

    expect(screen.getByText("Asset changed")).toBeTruthy();
  });

  it("shows an informative code as a note, not an alert", () => {
    render(
      <CommandForm
        surface="page"
        {...base({
          error: "DOCUMENT_ALREADY_SUPERSEDED",
          informativeCodes: ["DOCUMENT_ALREADY_SUPERSEDED"],
        })}
      >
        {field}
      </CommandForm>,
    );

    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("CommandForm in the flow of a page", () => {
  it("renders inline, without an overlay or a cancel it has nowhere to go back to", () => {
    const { container } = render(
      <CommandForm surface="page" hideCancel {...base({})}>
        {field}
      </CommandForm>,
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector("form")).not.toBeNull();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Finish the repair",
    ]);
  });
});

const SURFACES: readonly CommandSurface[] = ["dialog", "panel", "page"];

function onSurface(surface: CommandSurface, props: Overrides) {
  const form =
    surface === "page" ? (
      <CommandForm surface="page" {...base(props)}>
        {field}
      </CommandForm>
    ) : (
      <CommandForm surface={surface} title="Cancel the repair" {...base(props)}>
        {field}
      </CommandForm>
    );
  return surface === "panel" ? inPanel(form) : render(form);
}

/** The footer's buttons, in order, without the overlay's own corner close. */
function footerButtons(): HTMLElement[] {
  const submit = screen
    .getAllByRole("button")
    .find((button) => button.getAttribute("type") === "submit");
  const footer = submit?.parentElement;
  if (footer == null) throw new Error("no footer");
  return within(footer).getAllByRole("button");
}

describe.each(SURFACES)("CommandForm footer on a %s", (surface) => {
  it("puts submit last, after the way out", () => {
    onSurface(surface, {});
    const buttons = footerButtons();
    expect(buttons.map((button) => button.textContent)).toEqual(["Cancel", "Finish the repair"]);
    expect(buttons.at(-1)?.getAttribute("type")).toBe("submit");
  });

  it("renders a destructive command in the destructive variant, with a dismiss that is not its verb", () => {
    onSurface(surface, { command: "cancel-work-order", tone: "destructive" });
    const [dismiss, submit] = footerButtons();
    expect(submit?.textContent).toBe("Cancel the repair");
    expect(submit?.className).toContain("text-destructive");
    expect(dismiss?.textContent).toBe("Keep the repair");
  });

  it("keeps the default variant otherwise", () => {
    onSurface(surface, {});
    expect(footerButtons().at(-1)?.className).not.toContain("text-destructive");
  });
});

describe("CommandForm in a dialog taller than the window (#470)", () => {
  it("caps the dialog at the window and scrolls only the fields, between a fixed title and footer", () => {
    onSurface("dialog", {});
    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("max-h-[calc(100dvh-2rem)]");

    const body = dialog.querySelector<HTMLElement>("[data-slot='command-form-body']");
    expect(body).not.toBeNull();
    expect(body?.className).toContain("overflow-y-auto");
    expect(body?.contains(screen.getByRole("textbox", { name: "Summary" }))).toBe(true);
    expect(body?.contains(screen.getByRole("heading", { name: "Cancel the repair" }))).toBe(false);
    expect(body?.contains(footerButtons().at(-1) ?? null)).toBe(false);
  });
});

describe("the form dialog's frame", () => {
  it.each(["decision", "record", "line-items"] as const)(
    "never scrolls as a whole on %s, so the title, the close and the footer stay in view (#470, #780)",
    (width) => {
      expect(formDialogClassName(width).split(" ")).toContain("overflow-hidden");
      expect(formDialogClassName(width).split(" ")).not.toContain("overflow-y-auto");
    },
  );

  it("asks before it drops what was typed, and closes at once when nothing was", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    onSurface("dialog", { onDismiss });
    await user.type(screen.getByRole("textbox", { name: "Summary" }), "Pads");
    await user.keyboard("{Escape}");
    expect(onDismiss).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDismiss).toHaveBeenCalledOnce();
    cleanup();

    const untouched = vi.fn();
    onSurface("dialog", { onDismiss: untouched });
    await user.keyboard("{Escape}");
    expect(untouched).toHaveBeenCalledOnce();
  });
});

describe("the discard question", () => {
  it("counts a value picked in a list or a calendar, which fires no input event", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    onSurface("dialog", { onDismiss, changed: true });
    await user.keyboard("{Escape}");
    expect(onDismiss).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

describe("CommandForm labels", () => {
  it("reads a command's intent words, falling back to the command's", () => {
    render(
      <CommandForm
        surface="page"
        {...base({ command: { command: "record-expense", intent: "fuel" }, submitting: true })}
      >
        {field}
      </CommandForm>,
    );
    // Submitting has no fuel-specific wording: the command's is used.
    expect(screen.getByRole("button", { name: "Recording…" })).toBeTruthy();
  });
});

describe("ReasonField", () => {
  it("is marked required and capped at 500 characters", () => {
    render(<ReasonField id="r" label="Reason" value="" onChange={() => undefined} />);
    const input = screen.getByRole("textbox", { name: /Reason/ });
    expect(input.getAttribute("aria-required")).toBe("true");
    expect(input.getAttribute("maxlength")).toBe("500");
    expect(screen.getByText("*")).toBeTruthy();
  });
});

describe("PinnedField", () => {
  it("shows the fixed value where a picker would be", () => {
    render(<PinnedField label="Vehicle">DLA-T-001 · Actros</PinnedField>);
    expect(screen.getByText("Vehicle")).toBeTruthy();
    expect(screen.getByText("DLA-T-001 · Actros")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
