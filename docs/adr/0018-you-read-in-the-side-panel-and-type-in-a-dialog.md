# You read in the side panel and type in a dialog

Every form opens in a dialog: centred on a computer, a sheet from the bottom on
a phone. The side panel only shows a record. Long captures (record a trip,
register a truck) stay full pages. (Owner decision 2026-12-24.) This replaces
the surface rule of 2026-10-05, where recording or editing opened the side
panel and only a decision opened a dialog.

Why:

- **The side panel gave nothing back for its place at the edge.** Measured at
  1280 × 800, the expense form covers 34.4% of the screen as a panel and 34.0%
  as a dialog, and both grey out the page behind. A short form in the panel
  also leaves an empty column between the last field and the button.
- **One rule a new user can learn.** Reading a record and filling a form looked
  the same, a white column on the right. Now the shape says which it is.
- **The record stays readable while you type.** The old panel swapped the
  record for the form. A form opened from a record now opens over it: at 1280 px
  the dialog sits beside the record, so the amount or the problem you are
  answering is still on screen.
- **Forms opened from Action have no record behind them**, so an edge panel
  would be attached to nothing.

Rules:

- `FormLayout` decides the surface from the form's kind; a form never picks one.
  Widths: decision 440 px, quick entry and record 480 px, line items 640 px.
- The header and the buttons stay in place and only the fields scroll. On a
  phone the sheet is as tall as its fields, up to 92% of the screen.
- One form at a time. A form that needs a missing person or supplier creates it
  inline or in one dialog over it, never a third layer.
- Closing any form with something typed asks first, decisions included.
- The phone's Back button closes the window on top, one at a time, and asks the
  same question. It never leaves the page while a window is open.
- More than 4 groups or 14 fields is still a full page.

Alternatives:

- **Keep the panel for long forms and use dialogs for short ones.** "Short" is a
  judgment call, so the same form drifted between surfaces before (`choices.html`
  D3 records it). A single rule cannot drift.
- **Open the form inside the record panel.** It hides the record being answered,
  and it needs a second code path for forms with no record.

Consequences:

- `FormDialog` and `RecordSheet` in `components/command-form.tsx` are the only
  two surfaces besides a page. The form keeps its typed values when a phone
  turns, because both shapes are one popup.
- Guard H18 is rewritten, not dropped. It used to keep every form but a listed
  decision out of a dialog, which is the rule this ADR replaces. It now fails
  any file that draws its own side panel and puts a form in it. No baseline goes
  up. This is the only guard rule this change touches.
- The consistency pages drawn before this date show forms in a right panel. The
  fields, order and buttons they show still hold; the surface is this ADR's.
