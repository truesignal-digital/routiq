"""Reads a ROUTIQ money export (.xlsx) with the standard library only and checks it.

Run with an isolated interpreter, since the file is untrusted input:
  python3 -I tools/verify/xlsx-check.py FILE --lang en|fr
      [--entries-rows N] [--books-rows N] [--expense N] [--revenue N]

Prints one JSON report and exits 1 when a check fails. Formulas carry no cached
value in these files (Excel recalculates on open), so the Check sheet's C and D
columns are recomputed here from the Entries and Books sheets the way their
SUMIFS formulas read them.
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

WORDS = {
    "en": {"sheets": ["Entries", "Books", "Check"], "expense": "Expense", "revenue": "Revenue", "yes": "yes"},
    "fr": {"sheets": ["Écritures", "Grand livre", "Contrôle"], "expense": "Dépense", "revenue": "Recette", "yes": "oui"},
}
# Column letters as apps/api/src/reads/entries-export/workbook.ts lays them out.
ENTRIES = {"date": "A", "number": "B", "type": "G", "amount": "H", "currency": "I", "inTotals": "J", "status": "K"}
BOOKS = {"date": "A", "number": "B", "type": "G", "amount": "H", "currency": "I", "status": "J", "countsInTotals": "N"}
BUILTIN_DATE_FORMATS = set(range(14, 23)) | set(range(45, 48))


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


def rows_of(cells):
    by_row = {}
    for ref, cell in cells.items():
        col, row = split_ref(ref)
        by_row.setdefault(row, {})[col] = cell
    return [by_row[r] for r in sorted(by_row)]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("file")
    parser.add_argument("--lang", choices=["en", "fr"], required=True)
    parser.add_argument("--entries-rows", type=int)
    parser.add_argument("--books-rows", type=int)
    parser.add_argument("--expense", type=int)
    parser.add_argument("--revenue", type=int)
    args = parser.parse_args()
    words = WORDS[args.lang]
    book = read_workbook(args.file)
    failures = []

    def expect(ok, message):
        if not ok:
            failures.append(message)

    expect(book["order"] == words["sheets"], "sheets are %s, expected %s" % (book["order"], words["sheets"]))
    expect(book["calcPr"] is not None and 'fullCalcOnLoad="1"' in book["calcPr"], "workbook calcPr is %s" % book["calcPr"])
    entries_name, books_name, check_name = (book["order"] + [None, None, None])[:3]
    entry_rows = rows_of(book["sheets"].get(entries_name, {}))[1:]
    book_rows = rows_of(book["sheets"].get(books_name, {}))[1:]
    check = book["sheets"].get(check_name, {})

    def money_cells(rows, sheet, columns, keys):
        for i, row in enumerate(rows, start=2):
            for key in keys:
                cell = row.get(columns[key])
                if cell is None or cell["value"] in (None, ""):
                    continue
                v = cell["value"]
                expect(cell["t"] == "n" and isinstance(v, float) and v == int(v), "%s!%s%d is %r (t=%s), not a whole number" % (sheet, columns[key], i, v, cell["t"]))
                expect(cell["format"] == "#,##0", "%s!%s%d format %r, expected #,##0" % (sheet, columns[key], i, cell["format"]))
            currency = row.get(columns["currency"])
            expect(currency is not None and currency["value"] == "XAF", "%s!%s%d currency is %r" % (sheet, columns["currency"], i, currency and currency["value"]))
            when = row.get(columns["date"])
            expect(when is not None and when["t"] == "n" and when["date"], "%s!%s%d is not a date cell: %r" % (sheet, columns["date"], i, when))

    money_cells(entry_rows, entries_name, ENTRIES, ["amount", "inTotals"])
    money_cells(book_rows, books_name, BOOKS, ["amount"])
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
            c = cell("%s%d" % (col, row))
            expect(c["formula"] is not None, "Check %s%d has no formula" % (col, row))
            expect(not c["cached"], "Check %s%d carries a cached value %r" % (col, row, c["value"]))
        expect(computed["C_" + key] == routiq[key], "Check C%d recomputed %s != B%d %s" % (row, computed["C_" + key], row, routiq[key]))
        expect(computed["D_" + key] == routiq[key], "Check D%d recomputed %s != B%d %s" % (row, computed["D_" + key], row, routiq[key]))
    b15 = cell("B15")
    expect(b15["formula"] is not None and not b15["cached"], "Check B15 is %r" % b15)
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
        "lang": args.lang,
        "sheets": book["order"],
        "calcPr": book["calcPr"],
        "entriesRows": len(entry_rows),
        "booksRows": len(book_rows),
        "entries": [{col: c["value"] for col, c in sorted(r.items())} for r in entry_rows],
        "check": {
            ref: {"value": cell(ref)["value"], "formula": cell(ref)["formula"], "cached": cell(ref)["cached"]}
            for ref in ["B8", "B11", "B12", "B13", "C11", "D11", "E11", "C12", "D12", "E12", "C13", "D13", "E13", "B15"]
        },
        "recomputed": computed,
        "failures": failures,
    }
    print(json.dumps(report, ensure_ascii=False, indent=1))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
