"""Reads a ROUTIQ money export (.xlsx) with the standard library only and checks it.

Run with an isolated interpreter, since the file is untrusted input:
  python3 -I tools/verify/xlsx-check.py FILE --expect LAYOUT_JSON
      [--entries-rows N] [--books-rows N] [--expense N] [--revenue N]

LAYOUT_JSON holds the export's words for the file's language
(tools/verify/xlsx.ts reads them from apps/api/src/reads/entries-export):
{"sheets": [...], "headers": {sheet: {"row": n, "cells": [...]}},
 "words": {"expense", "revenue", "yes", "no"}}.
The Check sheet's formulas are written here from the column letters below and
those words, so a wrong formula in the builder fails.

Prints one JSON report and exits 1 when a check fails. Formulas carry no cached
value in these files (Excel recalculates on open), so the Check sheet's C and D
columns are recomputed here from the Entries and Books sheets the way their
SUMIFS formulas read them. A sheet with no data rows fails unless the caller
passes 0 for its row count.
"""

import argparse
import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
REL_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
PKG_REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"

# Column letters as apps/api/src/reads/entries-export/workbook.ts lays them out.
ENTRIES = {"date": "A", "number": "B", "type": "H", "amount": "I", "currency": "J", "inTotals": "K", "status": "L"}
BOOKS = {"date": "A", "number": "B", "type": "H", "amount": "I", "currency": "J", "status": "K", "countsInTotals": "O"}
BUILTIN_DATE_FORMATS = set(range(14, 23)) | set(range(45, 48))


def letter(index):
    out = ""
    n = index + 1
    while n > 0:
        n, rest = divmod(n - 1, 26)
        out = chr(65 + rest) + out
    return out


def split_ref(ref):
    match = re.match(r"([A-Z]+)(\d+)$", ref)
    return match.group(1), int(match.group(2))


def text_of(node):
    return "".join(t.text or "" for t in node.iter("{%s}t" % NS["m"]))


def read_workbook(path):
    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        workbook_xml = archive.read("xl/workbook.xml").decode("utf-8")
        workbook = ET.fromstring(workbook_xml)
        rels = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        targets = {rel.get("Id"): rel.get("Target") for rel in rels.iter(PKG_REL)}
        shared = []
        if "xl/sharedStrings.xml" in names:
            for si in ET.fromstring(archive.read("xl/sharedStrings.xml")).findall("m:si", NS):
                shared.append(text_of(si))
        styles = ET.fromstring(archive.read("xl/styles.xml"))
        custom = {int(f.get("numFmtId")): f.get("formatCode") for f in styles.iter("{%s}numFmt" % NS["m"])}
        xfs = [int(xf.get("numFmtId", "0")) for xf in styles.find("m:cellXfs", NS).findall("m:xf", NS)]
        sheets = {}
        order = []
        for sheet in workbook.find("m:sheets", NS).findall("m:sheet", NS):
            name = sheet.get("name")
            target = targets[sheet.get(REL_NS)].lstrip("/")
            target = target if target.startswith("xl/") else "xl/" + target
            order.append(name)
            sheets[name] = read_sheet(ET.fromstring(archive.read(target)), shared, custom, xfs)
    calc = re.search(r"<calcPr[^>]*>", workbook_xml)
    return {"order": order, "sheets": sheets, "calcPr": calc.group(0) if calc else None}


def read_sheet(root, shared, custom, xfs):
    cells = {}
    for c in root.iter("{%s}c" % NS["m"]):
        ref = c.get("r")
        kind = c.get("t", "n")
        formula = c.find("m:f", NS)
        raw = c.find("m:v", NS)
        style = int(c.get("s", "0"))
        fmt_id = xfs[style] if style < len(xfs) else 0
        fmt = custom.get(fmt_id)
        value = None
        if kind == "s" and raw is not None:
            value = shared[int(raw.text)]
        elif kind == "inlineStr":
            node = c.find("m:is", NS)
            value = text_of(node) if node is not None else ""
        elif kind == "str" and raw is not None:
            value = raw.text
        elif kind == "b" and raw is not None:
            value = raw.text == "1"
        elif raw is not None and raw.text is not None:
            value = float(raw.text)
        is_date = fmt_id in BUILTIN_DATE_FORMATS or (fmt is not None and re.search(r"[dmy]", re.sub(r"\[[^\]]*\]|\"[^\"]*\"", "", fmt)) is not None)
        cells[ref] = {
            "t": kind,
            "value": value,
            "formula": formula.text if formula is not None else None,
            "cached": raw is not None and raw.text not in (None, ""),
            "format": fmt if fmt is not None else fmt_id,
            "date": is_date,
        }
    return cells


def quoted_sheet(name):
    return "'%s'" % name.replace("'", "''")


def quoted_text(value):
    return '"%s"' % value.replace('"', '""')


def check_formulas(entries_sheet, books_sheet, words):
    """The Check sheet's formulas, written from ENTRIES/BOOKS and the sheet words, not read from the export's builder."""
    e, b = quoted_sheet(entries_sheet), quoted_sheet(books_sheet)
    yes, no = quoted_text(words["yes"]), quoted_text(words["no"])

    def rng(sheet, column):
        return "%s!$%s:$%s" % (sheet, column, column)

    formulas = {}
    for row, direction in ((11, "expense"), (12, "revenue")):
        word = quoted_text(words[direction])
        formulas["C%d" % row] = "SUMIFS(%s,%s,%s,%s,$B$8)" % (rng(e, ENTRIES["inTotals"]), rng(e, ENTRIES["type"]), word, rng(e, ENTRIES["currency"]))
        formulas["D%d" % row] = "SUMIFS(%s,%s,%s,%s,$B$8,%s,%s)" % (
            rng(b, BOOKS["amount"]), rng(b, BOOKS["type"]), word, rng(b, BOOKS["currency"]), rng(b, BOOKS["countsInTotals"]), yes,
        )
    formulas["C13"] = "C12-C11"
    formulas["D13"] = "D12-D11"
    for row in (11, 12, 13):
        formulas["E%d" % row] = "IF(AND(B{r}=C{r},B{r}=D{r}),{y},{n})".format(r=row, y=yes, n=no)
    formulas["B15"] = "IF(AND(E11={y},E12={y},E13={y}),{y},{n})".format(y=yes, n=no)
    return formulas


def rows_of(cells):
    by_row = {}
    for ref, cell in cells.items():
        col, row = split_ref(ref)
        by_row.setdefault(row, {})[col] = cell
    return [by_row[r] for r in sorted(by_row)]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("file")
    parser.add_argument("--expect", required=True)
    parser.add_argument("--entries-rows", type=int)
    parser.add_argument("--books-rows", type=int)
    parser.add_argument("--expense", type=int)
    parser.add_argument("--revenue", type=int)
    args = parser.parse_args()
    layout = json.loads(args.expect)
    words = layout["words"]
    book = read_workbook(args.file)
    failures = []

    def expect(ok, message):
        if not ok:
            failures.append(message)

    expect(book["order"] == layout["sheets"], "sheets are %s, expected %s" % (book["order"], layout["sheets"]))
    expect(book["calcPr"] is not None and 'fullCalcOnLoad="1"' in book["calcPr"], "workbook calcPr is %s" % book["calcPr"])
    entries_name, books_name, check_name = (book["order"] + [None, None, None])[:3]
    for sheet, header in layout["headers"].items():
        cells = book["sheets"].get(sheet, {})
        got = [(cells.get("%s%d" % (letter(i), header["row"])) or {}).get("value") or "" for i in range(len(header["cells"]))]
        expect(got == header["cells"], "%s row %d header is %s, expected %s" % (sheet, header["row"], got, header["cells"]))
    formulas = check_formulas(layout["sheets"][0], layout["sheets"][1], words)
    entry_rows = rows_of(book["sheets"].get(entries_name, {}))[1:]
    book_rows = rows_of(book["sheets"].get(books_name, {}))[1:]
    check = book["sheets"].get(check_name, {})

    def money_cells(rows, sheet, columns, required, optional):
        for i, row in enumerate(rows, start=2):
            for key in required + optional:
                cell = row.get(columns[key])
                if cell is None or cell["value"] in (None, ""):
                    expect(key in optional, "%s!%s%d (%s) is blank" % (sheet, columns[key], i, key))
                    continue
                v = cell["value"]
                expect(cell["t"] == "n" and isinstance(v, float) and v == int(v), "%s!%s%d is %r (t=%s), not a whole number" % (sheet, columns[key], i, v, cell["t"]))
                expect(cell["format"] == "#,##0", "%s!%s%d format %r, expected #,##0" % (sheet, columns[key], i, cell["format"]))
            currency = row.get(columns["currency"])
            expect(currency is not None and currency["value"] == "XAF", "%s!%s%d currency is %r" % (sheet, columns["currency"], i, currency and currency["value"]))
            when = row.get(columns["date"])
            expect(when is not None and when["t"] == "n" and when["date"], "%s!%s%d is not a date cell: %r" % (sheet, columns["date"], i, when))

    money_cells(entry_rows, entries_name, ENTRIES, ["amount"], ["inTotals"])
    money_cells(book_rows, books_name, BOOKS, ["amount"], [])
    expect(len(entry_rows) > 0 or args.entries_rows == 0, "%s has no data rows and the caller did not expect an empty list" % entries_name)
    expect(len(book_rows) > 0 or args.books_rows == 0, "%s has no data rows and the caller did not expect an empty list" % books_name)
    if args.entries_rows is not None:
        expect(len(entry_rows) == args.entries_rows, "%s has %d data rows, the screen %d" % (entries_name, len(entry_rows), args.entries_rows))
    if args.books_rows is not None:
        expect(len(book_rows) == args.books_rows, "%s has %d data rows, the API %d" % (books_name, len(book_rows), args.books_rows))

    def num(row, col):
        cell = row.get(col)
        return int(cell["value"]) if cell is not None and isinstance(cell["value"], float) else 0

    def val(row, col):
        cell = row.get(col)
        return cell["value"] if cell is not None else None

    books_amount = {val(r, BOOKS["number"]): num(r, BOOKS["amount"]) for r in book_rows}
    for i, row in enumerate(entry_rows, start=2):
        number = val(row, ENTRIES["number"])
        expect(
            books_amount.get(number) == num(row, ENTRIES["amount"]),
            "%s!%s%d is %s, the %s row for %s says %s" % (entries_name, ENTRIES["amount"], i, num(row, ENTRIES["amount"]), books_name, number, books_amount.get(number)),
        )

    computed = {}
    for direction in ("expense", "revenue"):
        word = words[direction]
        computed["C_" + direction] = sum(num(r, ENTRIES["inTotals"]) for r in entry_rows if val(r, ENTRIES["type"]) == word and val(r, ENTRIES["currency"]) == "XAF")
        computed["D_" + direction] = sum(
            num(r, BOOKS["amount"]) for r in book_rows
            if val(r, BOOKS["type"]) == word and val(r, BOOKS["currency"]) == "XAF" and val(r, BOOKS["countsInTotals"]) == words["yes"]
        )
    computed["C_net"] = computed["C_revenue"] - computed["C_expense"]
    computed["D_net"] = computed["D_revenue"] - computed["D_expense"]

    def cell(ref):
        return check.get(ref, {"t": None, "value": None, "formula": None, "cached": False})

    expect(cell("B8")["value"] == "XAF", "Check B8 is %r" % cell("B8")["value"])
    routiq = {}
    for row, key in ((11, "expense"), (12, "revenue"), (13, "net")):
        b = cell("B%d" % row)
        expect(b["t"] == "n" and isinstance(b["value"], float) and b["value"] == int(b["value"]), "Check B%d is %r" % (row, b["value"]))
        routiq[key] = int(b["value"]) if isinstance(b["value"], float) else None
        for col in "CDE":
            ref = "%s%d" % (col, row)
            c = cell(ref)
            expect(c["formula"] == formulas[ref], "Check %s formula is %r, expected %r" % (ref, c["formula"], formulas[ref]))
            expect(not c["cached"], "Check %s carries a cached value %r" % (ref, c["value"]))
        expect(computed["C_" + key] == routiq[key], "Check C%d recomputed %s != B%d %s" % (row, computed["C_" + key], row, routiq[key]))
        expect(computed["D_" + key] == routiq[key], "Check D%d recomputed %s != B%d %s" % (row, computed["D_" + key], row, routiq[key]))
    b15 = cell("B15")
    expect(b15["formula"] == formulas["B15"], "Check B15 formula is %r, expected %r" % (b15["formula"], formulas["B15"]))
    expect(not b15["cached"], "Check B15 carries a cached value %r" % b15["value"])
    if None not in (routiq["expense"], routiq["revenue"], routiq["net"]):
        expect(routiq["net"] == routiq["revenue"] - routiq["expense"], "Check B13 is not B12 - B11")
    for flag, key in ((args.expense, "expense"), (args.revenue, "revenue")):
        if flag is not None:
            expect(routiq[key] == flag, "Check B%d is %s, the screen says %d" % (11 if key == "expense" else 12, routiq[key], flag))
            if flag % 100 == 0 and flag != 0:
                amounts = [num(r, ENTRIES["amount"]) for r in entry_rows]
                expect(flag // 100 not in [abs(a) for a in amounts if a], "an Entries amount equals the %s total / 100" % key)

    report = {
        "file": args.file,
        "sheets": book["order"],
        "calcPr": book["calcPr"],
        "entriesRows": len(entry_rows),
        "booksRows": len(book_rows),
        "entries": [{col: c["value"] for col, c in sorted(r.items())} for r in entry_rows],
        "check": {
            ref: {"value": cell(ref)["value"], "formula": cell(ref)["formula"], "cached": cell(ref)["cached"]}
            for ref in ["B4", "B5", "B8", "B11", "B12", "B13", "C11", "D11", "E11", "C12", "D12", "E12", "C13", "D13", "E13", "B15"]
        },
        "recomputed": computed,
        "failures": failures,
    }
    print(json.dumps(report, ensure_ascii=False, indent=1))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
