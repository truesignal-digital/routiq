// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Role } from "@routiq/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MeCtx, type MeContext } from "../../auth/me.js";
import { i18n } from "../../i18n/index.js";
import { fakeClient } from "../../test/form-harness.js";
import { useCommandForm } from "../use-command-form.js";
import { DateField, DateTimeField } from "./date-fields.js";
import {
  ChoiceField,
  FileField,
  MoneyField,
  NoteField,
  QuantityField,
  ReadingField,
  TextField,
} from "./fields.js";
import { FormGroup, FormLayout, FormOptional, FormPair, type FormLayoutKind } from "./form-layout.js";
import { PersonField, VehicleField } from "./search-field.js";

vi.mock("../../activities/usePersons.js", () => ({
  usePersons: () => ({ data: { items: [{ id: "p1", displayName: "Sali Ahmadou", defaultRole: null }] } }),
}));
const actros = { value: "00000000-0000-4000-8000-0000000000a1", label: "VH003 · Mercedes Actros", detail: "LT 482 AB", mine: true };
const atego = { value: "00000000-0000-4000-8000-0000000000a2", label: "VH004 · Mercedes Atego", detail: undefined, mine: false };
const fleet = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock("../../assets/useAssetOptions.js", () => ({ useAssetOptions: () => fleet.options }));
beforeEach(() => {
  fleet.options = [actros, atego];
});

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});
afterEach(cleanup);

function Kit({
  kind = "quick-entry",
  schema,
  defaults = {},
  pinned,
  children,
}: {
  kind?: FormLayoutKind;
  schema: z.ZodType<unknown, Record<string, unknown>>;
  defaults?: Record<string, unknown>;
  pinned?: ReactNode;
  children: ReactNode;
}) {
  const state = useCommandForm(schema, "add-note", 1, {
    defaults: () => defaults,
    success: { namespace: "vehicle", message: "noteAdded" },
    onDismiss: () => undefined,
    client: fakeClient(),
  });
  return (
    <FormLayout kind={kind} form={state} title="Log fuel" description="What it does." hint="Goes to approval." pinned={pinned}>
      {children}
    </FormLayout>
  );
}

function renderKit(props: Parameters<typeof Kit>[0]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Kit {...props} />
    </QueryClientProvider>,
  );
}

const submit = () => screen.getByRole("button", { name: "Add the note" });
const classOf = (element: Element | null | undefined) => element?.getAttribute("class") ?? "";
const texts = (count: number) => Array.from({ length: count }, (_, index) => `f${index}`);
const textSchema = (names: string[]) => z.object(Object.fromEntries(names.map((name) => [name, z.string().optional()])));

describe("FormLayout before it closes", () => {
  it("asks about a value picked in a list, which no key typed", async () => {
    const user = userEvent.setup();
    const options = ["a", "b", "c", "d", "e"].map((value) => ({ value, label: value.toUpperCase() }));
    renderKit({
      schema: z.object({ v: z.string().optional() }),
      children: <ChoiceField name="v" label="Reason" options={options} />,
    });
    await user.click(screen.getByRole("combobox", { name: "Reason" }));
    await user.click(await screen.findByRole("option", { name: "C" }));
    await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("button", { name: "Discard" })).toBeTruthy();
  });
});

describe("FormLayout measures", () => {
  const groups = (
    <>
      <FormGroup title="What">
        <TextField name="a" label="A" />
        <TextField name="b" label="B" />
      </FormGroup>
      <FormGroup title="When">
        <TextField name="c" label="C" />
        <TextField name="d" label="D" />
      </FormGroup>
    </>
  );
  const schema = textSchema(["a", "b", "c", "d"]);

  it.each(["quick-entry", "record", "line-items"] as const)(
    "%s: a dialog with the 16/18 header, 18 px title, 16/24 px gaps and the 64 px footer below the scrolling fields",
    (kind) => {
      renderKit({ kind, schema, children: groups });
      const panel = screen.getByRole("dialog", { name: "Log fuel" });
      expect(panel.dataset.side).toBe("center");
      expect(classOf(panel)).toContain(kind === "line-items" ? "max-w-[640px]" : "max-w-[480px]");
      const title = within(panel).getByText("Log fuel");
      expect(classOf(title)).toContain("text-lg");
      expect(classOf(title.parentElement)).toContain("py-4");
      expect(classOf(title.parentElement)).toContain("pl-[18px]");
      expect(classOf(panel.querySelector("[data-slot=form-layout]"))).toContain("gap-6");
      expect(classOf(panel.querySelector("[data-slot=form-group] > div"))).toContain("gap-4");
      const footer = panel.querySelector("[data-slot=form-footer]");
      expect(classOf(footer)).toContain("min-h-16");
      const fields = panel.querySelector("[data-slot=command-form-body]");
      expect(classOf(fields)).toContain("overflow-y-auto");
      expect(fields?.contains(footer)).toBe(false);
      expect(footer?.firstElementChild?.textContent).toBe("Goes to approval.");
      const buttons = within(footer as HTMLElement).getAllByRole("button");
      expect(buttons.map((button) => button.textContent)).toEqual(["Cancel", "Add the note"]);
    },
  );

  it("decision: a 440 px dialog whose buttons stack on a phone, the verb last", () => {
    renderKit({ kind: "decision", schema: textSchema(["reason"]), children: <NoteField name="reason" label="Reason" /> });
    const dialog = screen.getByRole("dialog", { name: "Log fuel" });
    expect(classOf(dialog)).toContain("max-w-[440px]");
    const footer = dialog.querySelector("[data-slot=form-footer]");
    expect(classOf(footer)).toContain("min-h-16");
    const row = within(footer as HTMLElement).getByRole("button", { name: "Add the note" }).parentElement;
    expect(classOf(row)).toContain("grid");
    expect(classOf(row)).toContain("sm:flex");
    expect(classOf(row)).not.toContain("flex-col");
    expect(row?.lastElementChild?.textContent).toBe("Add the note");
  });

  it("long capture: a 760 px page column, each group a card with two columns, a sticky footer", () => {
    renderKit({ kind: "long-capture", schema, children: groups });
    const form = document.querySelector("form");
    expect(classOf(form)).toContain("max-w-[760px]");
    const group = document.querySelector("[data-slot=form-group]");
    expect(classOf(group)).toContain("rounded-xl");
    expect(classOf(group?.querySelector("div"))).toContain("md:grid-cols-2");
    expect(classOf(document.querySelector("[data-slot=form-footer]"))).toContain("sticky");
  });

  it("edit in place: the card's fields in two columns, the footer inside the card", () => {
    renderKit({ kind: "edit-in-place", schema, children: groups });
    const form = document.querySelector("form");
    expect(classOf(form)).toContain("rounded-xl");
    expect(classOf(document.querySelector("[data-slot=form-group] > div"))).toContain("sm:grid-cols-2");
    expect(form?.contains(document.querySelector("[data-slot=form-footer]"))).toBe(true);
  });

  it("hides group headings in a form of three fields or fewer", () => {
    renderKit({
      schema: textSchema(["a", "b"]),
      children: (
        <FormGroup title="What">
          <TextField name="a" label="A" />
          <TextField name="b" label="B" />
        </FormGroup>
      ),
    });
    expect(screen.queryByRole("heading", { name: "What" })).toBeNull();
  });

  it("shows group headings once a form has more than three fields", () => {
    renderKit({ schema, children: groups });
    expect(screen.getByRole("heading", { name: "What" })).toBeTruthy();
  });

  it("puts the pinned context above the fields", () => {
    renderKit({ schema: textSchema(["a"]), pinned: <p>VH003</p>, children: <TextField name="a" label="A" /> });
    const pinned = screen.getByText("VH003");
    expect(pinned.compareDocumentPosition(screen.getByLabelText("A")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("FormLayout limits (dev)", () => {
  // React reports the thrown render error too; the assertion is the throw.
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

  it("refuses a Quick entry of more than six fields", () => {
    const spy = quiet();
    const names = texts(7);
    expect(() =>
      renderKit({ schema: textSchema(names), children: names.map((name) => <TextField key={name} name={name} label={name} />) }),
    ).toThrow(/at most 6 fields/);
    spy.mockRestore();
  });

  it("accepts a Quick entry of six fields", () => {
    const names = texts(6);
    renderKit({ schema: textSchema(names), children: names.map((name) => <TextField key={name} name={name} label={name} />) });
    expect(screen.getAllByRole("textbox")).toHaveLength(6);
  });

  it("refuses a Record of more than fourteen fields", () => {
    const spy = quiet();
    const names = texts(15);
    expect(() =>
      renderKit({
        kind: "record",
        schema: textSchema(names),
        children: names.map((name) => <TextField key={name} name={name} label={name} />),
      }),
    ).toThrow(/at most 14 fields/);
    spy.mockRestore();
  });

  it("refuses a Record of more than four groups", () => {
    const spy = quiet();
    const names = texts(5);
    expect(() =>
      renderKit({
        kind: "record",
        schema: textSchema(names),
        children: names.map((name) => (
          <FormGroup key={name} title={name}>
            <TextField name={name} label={name} />
          </FormGroup>
        )),
      }),
    ).toThrow(/at most 4 groups/);
    spy.mockRestore();
  });

  it("refuses a Decision with more than one field", () => {
    const spy = quiet();
    expect(() =>
      renderKit({
        kind: "decision",
        schema: textSchema(["a", "b"]),
        children: (
          <>
            <TextField name="a" label="A" />
            <TextField name="b" label="B" />
          </>
        ),
      }),
    ).toThrow(/at most 1 fields/);
    spy.mockRestore();
  });

  it("refuses a FormPair that is not on the list", () => {
    const spy = quiet();
    expect(() =>
      renderKit({
        schema: z.object({ amount: z.number(), note: z.string() }),
        children: (
          <FormPair pair="amount-date">
            <MoneyField name="amount" label="Amount" />
            <TextField name="note" label="Note" />
          </FormPair>
        ),
      }),
    ).toThrow(/FormPair "amount-date" does not fit \[money, text\]/);
    spy.mockRestore();
  });

  it("puts an allowed pair side by side", () => {
    renderKit({
      schema: z.object({ amount: z.number(), on: z.iso.date() }),
      children: (
        <FormPair pair="amount-date">
          <MoneyField name="amount" label="Amount" />
          <DateField name="on" label="Date" />
        </FormPair>
      ),
    });
    expect(classOf(document.querySelector("[data-slot=form-pair]"))).toContain("min-[400px]:grid-cols-2");
  });
});

describe("FormOptional", () => {
  it("folds the optional fields with their filled count and opens itself on an error", async () => {
    const user = userEvent.setup();
    renderKit({
      schema: z.object({ station: z.string().max(3).optional(), note: z.string().optional() }),
      defaults: { note: "Kept" },
      children: (
        <FormOptional>
          <TextField name="station" label="Station" />
          <NoteField name="note" label="Note" />
        </FormOptional>
      ),
    });
    const fold = screen.getByRole("button", { name: /More details \(optional\)/ });
    // A filled field opens the fold from the start.
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(fold.textContent).toContain("Station, Note");
    expect(fold.textContent).toContain("1 filled in");
    await user.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByLabelText("Station").closest("[hidden]")).toBeTruthy();

    await user.click(fold);
    await user.type(screen.getByLabelText("Station"), "Too long");
    await user.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    await user.click(submit());
    await waitFor(() => expect(fold.getAttribute("aria-expanded")).toBe("true"));
    expect(fold.textContent).toContain("2 filled in");
  });
});

describe("FormLayout focus", () => {
  it("focuses the first empty required field on open", async () => {
    renderKit({
      schema: z.object({ station: z.string().optional(), amount: z.number().positive(), note: z.string().min(1) }),
      defaults: { note: "Filled" },
      children: (
        <>
          <TextField name="station" label="Station" />
          <NoteField name="note" label="Note" />
          <MoneyField name="amount" label="Amount" />
        </>
      ),
    });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Amount")));
  });

  const renderStationAmount = () =>
    renderKit({
      kind: "edit-in-place",
      schema: z.object({ station: z.string().optional(), amount: z.number().positive() }),
      children: (
        <>
          <TextField name="station" label="Station" />
          <MoneyField name="amount" label="Amount" />
        </>
      ),
    });

  const pickListeners = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls
      .flatMap(([type, , options]) =>
        (type === "pointerdown" || type === "keydown") && typeof options === "object" && options !== null && "signal" in options
          ? [`${type}:${(options as { signal: AbortSignal }).signal.aborted ? "off" : "on"}`]
          : [],
      )
      .sort();

  it("leaves focus in the field the person picked before the open focus lands", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      renderStationAmount();
      const station = screen.getByLabelText("Station");
      fireEvent.pointerDown(station);
      station.focus();
      act(() => vi.advanceTimersByTime(100));
      expect(document.activeElement).toBe(station);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops listening and never focuses when the form closes before the open focus lands", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const listen = vi.spyOn(document, "addEventListener");
    try {
      const { unmount } = renderStationAmount();
      const focus = vi.spyOn(screen.getByLabelText("Amount"), "focus");
      act(() => vi.advanceTimersByTime(20));
      expect(pickListeners(listen)).toEqual(["keydown:on", "pointerdown:on"]);
      unmount();
      act(() => vi.advanceTimersByTime(100));
      expect(focus).not.toHaveBeenCalled();
      expect(pickListeners(listen)).toEqual(["keydown:off", "pointerdown:off"]);
    } finally {
      listen.mockRestore();
      vi.useRealTimers();
    }
  });

  it("stops listening once the open focus lands, so a later pick keeps its field", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const listen = vi.spyOn(document, "addEventListener");
    try {
      renderStationAmount();
      expect(pickListeners(listen)).toEqual(["keydown:on", "pointerdown:on"]);
      act(() => vi.advanceTimersByTime(100));
      expect(document.activeElement).toBe(screen.getByLabelText("Amount"));
      expect(pickListeners(listen)).toEqual(["keydown:off", "pointerdown:off"]);
      const station = screen.getByLabelText("Station");
      fireEvent.pointerDown(station);
      station.focus();
      act(() => vi.advanceTimersByTime(100));
      expect(document.activeElement).toBe(station);
    } finally {
      listen.mockRestore();
      vi.useRealTimers();
    }
  });

  it("focuses in the open timer itself, so nothing queued after it overrides a pick", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      renderStationAmount();
      act(() => vi.advanceTimersByTime(50));
      expect(document.activeElement).toBe(screen.getByLabelText("Amount"));
      const station = screen.getByLabelText("Station");
      fireEvent.pointerDown(station);
      station.focus();
      act(() => vi.advanceTimersByTime(10));
      expect(document.activeElement).toBe(station);
    } finally {
      vi.useRealTimers();
    }
  });

  it("focuses the visible field, not a hidden input that shares its name", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      renderKit({
        kind: "edit-in-place",
        schema: z.object({ amount: z.number().positive() }),
        children: (
          <>
            <input type="hidden" name="amount" data-testid="hidden-amount" />
            <MoneyField name="amount" label="Amount" />
          </>
        ),
      });
      const hidden = screen.getByTestId("hidden-amount");
      const hiddenFocus = vi.spyOn(hidden, "focus");
      act(() => vi.advanceTimersByTime(100));
      expect(hiddenFocus).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(screen.getByLabelText("Amount"));
    } finally {
      vi.useRealTimers();
    }
  });
});

interface FieldCase {
  name: string;
  required: z.ZodType;
  optional: z.ZodType;
  element: ReactNode;
  /** The element that must be 44 px tall. */
  control: () => HTMLElement;
  /** The class that makes it so. */
  height?: RegExp;
}

const OPTIONS_2 = [
  { value: "DIESEL", label: "Diesel" },
  { value: "PETROL", label: "Petrol" },
];
const OPTIONS_5 = ["CASH", "MOMO", "OM", "BANK", "OTHER"].map((value) => ({ value, label: value }));
const OPTIONS_13 = Array.from({ length: 13 }, (_, index) => ({ value: `c${index}`, label: `Category ${index}` }));
const byLabel = () => screen.getByLabelText("Field");
const H44 = /\b(h-11|min-h-11)\b/;

const FIELDS: FieldCase[] = [
  { name: "TextField", required: z.string().min(1), optional: z.string().optional(), element: <TextField name="v" label="Field" help="Help" />, control: byLabel },
  { name: "NoteField", required: z.string().min(1), optional: z.string().optional(), element: <NoteField name="v" label="Field" help="Help" />, control: byLabel, height: /\bmin-h-16\b/ },
  { name: "MoneyField", required: z.number().positive(), optional: z.number().optional(), element: <MoneyField name="v" label="Field" help="Help" />, control: byLabel },
  { name: "DateField", required: z.iso.date(), optional: z.iso.date().optional(), element: <DateField name="v" label="Field" help="Help" />, control: byLabel },
  { name: "DateTimeField", required: z.iso.datetime({ local: true }), optional: z.iso.datetime({ local: true }).optional(), element: <DateTimeField name="v" label="Field" help="Help" />, control: byLabel },
  {
    name: "ChoiceField (segmented)",
    required: z.enum(["DIESEL", "PETROL"]),
    optional: z.enum(["DIESEL", "PETROL"]).optional(),
    element: <ChoiceField name="v" label="Field" help="Help" options={OPTIONS_2} />,
    control: () => screen.getByText("Diesel").closest("label") as HTMLElement,
  },
  {
    name: "ChoiceField (select)",
    required: z.enum(["CASH", "MOMO", "OM", "BANK", "OTHER"]),
    optional: z.string().optional(),
    element: <ChoiceField name="v" label="Field" help="Help" options={OPTIONS_5} />,
    control: byLabel,
  },
  {
    name: "ChoiceField (search)",
    required: z.string().min(1),
    optional: z.string().optional(),
    element: <ChoiceField name="v" label="Field" help="Help" options={OPTIONS_13} />,
    control: byLabel,
  },
  {
    name: "PersonField",
    required: z.uuid(),
    optional: z.uuid().optional(),
    element: <PersonField name="v" label="Field" help="Help" branchCode="DLA" />,
    control: byLabel,
  },
  {
    name: "VehicleField",
    required: z.uuid(),
    optional: z.uuid().optional(),
    element: <VehicleField name="v" label="Field" help="Help" />,
    control: byLabel,
  },
  {
    name: "FileField",
    required: z.array(z.uuid()).min(1),
    optional: z.array(z.uuid()),
    element: <FileField name="v" label="Field" help="Help" camera />,
    control: () => screen.getByRole("button", { name: "Take a photo" }),
    height: /\bmin-h-28\b/,
  },
  { name: "ReadingField", required: z.number().int(), optional: z.number().int().optional(), element: <ReadingField name="v" label="Field" readingType="ODOMETER" help="Help" />, control: byLabel },
  { name: "QuantityField", required: z.number().int(), optional: z.number().int().optional(), element: <QuantityField name="v" label="Field" unit="L" help="Help" />, control: byLabel },
  { name: "QuantityField with tenths", required: z.number(), optional: z.number().optional(), element: <QuantityField name="v" label="Field" unit="L" help="Help" tenths />, control: byLabel },
];

describe("VehicleField", () => {
  const picker = () => screen.getByRole("combobox", { name: /^Truck/ });
  function openAs(role: Role, vehicle: z.ZodType, defaults = {}) {
    renderKit({
      schema: z.object({ v: vehicle }) as never,
      defaults,
      children: (
        <MeCtx.Provider value={{ role } as MeContext}>
          <VehicleField name="v" label="Truck" />
        </MeCtx.Provider>
      ),
    });
  }

  it("starts a driver on the truck assigned to them, and lets them pick another", async () => {
    openAs("DRIVER", z.uuid());
    await waitFor(() => expect(picker().textContent).toContain("VH003"));
    const user = userEvent.setup();
    await user.click(picker());
    await user.click(await screen.findByRole("option", { name: /VH004/ }));
    await waitFor(() => expect(picker().textContent).toContain("VH004"));
  });

  it.each([
    ["another role", "TECHNICIAN", z.uuid(), {}, "Type to search"],
    ["a field that may stay empty", "DRIVER", z.uuid().optional(), {}, "Type to search"],
    ["a truck already chosen", "DRIVER", z.uuid(), { v: atego.value }, "VH004"],
  ] as const)("guesses nothing for %s", async (_case, role, vehicle, defaults, shown) => {
    openAs(role, vehicle, defaults);
    await act(async () => {});
    expect(picker().textContent).toContain(shown);
    expect(picker().textContent).not.toContain("VH003");
  });

  it("guesses nothing between two trucks of the same driver", async () => {
    fleet.options = [actros, { ...atego, mine: true }];
    openAs("DRIVER", z.uuid());
    await act(async () => {});
    expect(picker().textContent).not.toMatch(/VH00/);
  });

  it("lists the number plate, and finds a truck by it", async () => {
    openAs("ADMIN", z.uuid());
    const user = userEvent.setup();
    await user.click(picker());
    expect((await screen.findByRole("option", { name: /VH003/ })).textContent).toContain("LT 482 AB");
    await user.type(screen.getByRole("searchbox"), "482");
    await waitFor(() => expect(screen.queryByRole("option", { name: /VH004/ })).toBeNull());
    expect(screen.getByRole("option", { name: /VH003/ })).toBeTruthy();
  });
});

describe.each(FIELDS)("$name", ({ required, optional, element, control, height }) => {
  it("is at least 44 px tall", () => {
    renderKit({ schema: z.object({ v: optional }), children: element });
    expect(classOf(control())).toMatch(height ?? H44);
  });

  it("shows the red asterisk when the schema requires it, and only then", () => {
    renderKit({ schema: z.object({ v: required }), children: element });
    const marker = document.querySelector("[data-slot=kit-required]");
    expect(marker?.textContent).toBe("*");
    expect(classOf(marker)).toContain("text-destructive");
    cleanup();
    renderKit({ schema: z.object({ v: optional }), children: element });
    expect(document.querySelector("[data-slot=kit-required]")).toBeNull();
  });

  it("puts the error under the help, keeping the help", async () => {
    const user = userEvent.setup();
    renderKit({ schema: z.object({ v: required }), children: element });
    await user.click(submit());
    const error = await waitFor(() => {
      const found = document.querySelector("[data-slot=kit-error]");
      expect(found).toBeTruthy();
      return found as Element;
    });
    const help = document.querySelector("[data-slot=kit-help]") as Element;
    expect(help.textContent).toBe("Help");
    expect(help.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(classOf(error)).toContain("text-xs");
  });
});

describe("ReadingField", () => {
  it("shows the unit and the last reading", () => {
    renderKit({
      schema: z.object({ v: z.number().optional() }),
      children: <ReadingField name="v" label="Reading" readingType="ODOMETER" last={231_940} />,
    });
    expect(screen.getByText("km")).toBeTruthy();
    expect(screen.getByText("Last reading: 231 940 km")).toBeTruthy();
  });
});

describe("DateField", () => {
  it("fills today from its chip", async () => {
    const user = userEvent.setup();
    renderKit({ schema: z.object({ v: z.iso.date().optional() }), children: <DateField name="v" label="Date" /> });
    await user.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("button", { name: "Today" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).not.toBe("");
  });
});

describe("PersonField", () => {
  it("finds a person by typing part of the name, and offers to register a new one", async () => {
    const user = userEvent.setup();
    renderKit({
      schema: z.object({ v: z.string().optional() }),
      children: <PersonField name="v" label="Driver" branchCode="DLA" />,
    });
    await user.click(screen.getByLabelText("Driver"));
    expect(screen.getByRole("button", { name: "Add a person" })).toBeTruthy();
    await user.type(screen.getByRole("searchbox"), "zz");
    expect(screen.getByText("Nothing matches")).toBeTruthy();
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "sali");
    await user.click(screen.getByRole("option", { name: "Sali Ahmadou" }));
    expect(screen.getByLabelText("Driver").textContent).toContain("Sali Ahmadou");
  });
});

describe("ChoiceField", () => {
  it("picks one of a few options from the segmented row", async () => {
    const user = userEvent.setup();
    renderKit({
      schema: z.object({ v: z.enum(["DIESEL", "PETROL"]) }),
      children: <ChoiceField name="v" label="Fuel" options={OPTIONS_2} />,
    });
    await user.click(screen.getByText("Petrol"));
    expect((screen.getByRole("radio", { name: "Petrol" }) as HTMLInputElement).checked).toBe(true);
  });

  it("reads as text once its only option is chosen, and stays a choice while it is not", () => {
    const only = [{ value: "DIESEL", label: "Diesel" }];
    const { unmount } = renderKit({
      schema: z.object({ v: z.string().optional() }),
      defaults: { v: "DIESEL" },
      children: <ChoiceField name="v" label="Fuel" options={only} />,
    });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByRole("group", { name: "Fuel" }).textContent).toContain("Diesel");
    unmount();

    renderKit({
      schema: z.object({ v: z.string().optional() }),
      children: <ChoiceField name="v" label="Fuel" options={only} />,
    });
    expect(screen.getByRole("radio", { name: "Diesel" })).toBeTruthy();
  });
});

describe("a file that did not upload", () => {
  it("says so beside the submit, which stays usable, until the file is removed", async () => {
    const user = userEvent.setup();
    renderKit({
      schema: z.object({ v: z.array(z.string()).optional() }),
      children: <FileField name="v" label="Receipt" />,
    });
    expect(screen.queryByText("A file was not added. You can save without it.")).toBeNull();

    // Nobody is signed in here, so the server is never asked and the upload fails.
    await user.upload(
      screen.getByLabelText("Add a photo or a file"),
      new File(["receipt"], "receipt.pdf", { type: "application/pdf" }),
    );
    const footer = document.querySelector<HTMLElement>('[data-slot="form-footer"]');
    expect(await within(footer as HTMLElement).findByText("A file was not added. You can save without it.")).toBeTruthy();
    expect((submit() as HTMLButtonElement).disabled).toBe(false);

    await user.click(screen.getByRole("button", { name: "Remove receipt.pdf" }));
    expect(screen.queryByText("A file was not added. You can save without it.")).toBeNull();
  });
});

it("keeps each label at the top of its cell when the field beside it is taller", () => {
  renderKit({
    schema: z.object({ v: z.iso.date().optional() }),
    children: <DateField name="v" label="Date" />,
  });
  expect(classOf(document.querySelector("[data-slot=form-item]") as Element)).toContain("content-start");
});
