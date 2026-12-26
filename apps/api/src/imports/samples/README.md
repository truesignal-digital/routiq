# Import test files

Thirteen invented files. Every company, person, phone number, plate and amount is made up. They imitate the layout habits we expect in small transport companies; they are not copies of a real customer's file.

`expected.json` holds the same expected numbers for a test to read. Files 01 to 11 are written by `../import-tools/generate.py <folder>` with a fixed random seed. `../import-tools/verify.py <folder>` opens each file from disk, recounts it with its own cleaning rules and compares with `expected.json`. Last run on 2026-12-25: 11 files opened, all checks matched. Files 12 and 13 are written by hand, and `documents.test.ts` holds what is expected of them. `expenses.test.ts` reads files 06, 07 and 08, and `fuel.test.ts` the fuel sheet of 08.

## Rules the expected numbers assume

1. Title rows, group headings, subtotals, totals, footnotes and blank rows are never records.
2. A hidden row is counted, and the person is told it was hidden. A hidden sheet is left out unless the person ticks it.
3. An exact repeat counts once. A repeat with a difference is a question for the person, never a silent choice.
4. Plates are compared with every space, hyphen and dot removed, in capitals.
5. A value that cannot be read is a question. It never becomes 0 or an empty cell in silence.
6. Amounts are whole FCFA. "1.250.000", "1 250 000 FCFA" and "1,250,000.00" are all 1250000.
7. A printed total is a check, never a record. If it differs from our sum, say so.

## Files

### 01-vehicules-flotte.xlsx (sheet Flotte; sheet Légende is not data)
- Traps: two merged title rows; two header rows, the real one on row 5; a "N°" column; plates in six styles plus `LT.318.EF`; make and model in one column; "2 x 300" and "400 L" tanks; "115 350 km" with ordinary and non-breaking spaces; years as text; dates as Excel dates and as text; prices as numbers and as "18 500 000 FCFA"; two blank rows; hidden row 19; TOTAL row; footnote; branch names with different capitals and accents.
- Correct result: 23 data rows, 22 vehicles, 1 repeat (line 23 is vehicle 3 again). Purchase prices total 724 625 000.
- The file's own TOTAL says 482 375 000. It is wrong: a spreadsheet sum skips prices typed as text, and it counts the repeated vehicle.

### 02-vehicules-export-excel.csv
- Traps: Windows-1252 text; semicolons; first line `sep=;`; two-digit years; non-breaking spaces; a note containing a semicolon and a line break; doubled quotes; two rows of only semicolons; an empty last column; driver names in both orders.
- Correct result: 18 vehicles; 16 rows ready, 2 to fix (odometer "HS", date 31/02/20). Purchase total 351 450 000. The 17 known odometers add up to 2 867 610 km.

### 03-stock-magasins.xlsx (sheets Magasin Douala, Magasin Yaoundé)
- Traps: category cells merged downwards; header on row 4 in one sheet and row 2 in the other; Qté and Unité swapped between sheets; formulas with saved results, some `#VALUE!`; subtotals per category; hidden row; "3 pcs"; same parts in capitals or without accents in the second store.
- Correct result: 19 stock lines, 11 different items (6 of them would be created twice if names were compared exactly; the Réf. column joins them). 15 lines ready: quantity 164, value 4 872 900. 4 lines to fix: 4,5 kg of Graisse (stock takes whole numbers), -2 Flexible de frein, no price on Garnitures de frein, "?" pneus.

### 04-fournisseurs-texte-unicode.csv
- Traps: Excel's "Unicode text", so UTF-16 with tabs; name and phone in one column; two phones in one cell; four phone styles; a name containing a comma; no phone; an empty activity.
- Correct result: 15 rows, 12 suppliers, 3 repeats. Two repeats are plain. One, Garage du Perroquet, has a different phone and must be asked. 1 supplier has no phone, 1 has two.

### 05-personnel.xlsx
- Traps: dates counted from 1904 (old Mac Excel), wrong by about four years if ignored; the branch is a merged heading row, not a column; surname first or last; phones as numbers; free-text jobs ("chauffeur PL", "Motor-boy"); one struck-out person marked "(parti)"; salaries; a footer count.
- Correct result: 18 people: Douala 8, Yaoundé 6, Bafoussam 4. 9 drivers, 8 with a licence expiry date. 1 person has left. The earliest hire date is 2014-01-01. Salaries must not be imported without asking.

### 06-depenses-2025.xlsx (12 month sheets and Récap)
- Traps: one sheet per month; in Août the columns are in another order and one has another name; in Fév and Juil 10 rows leave the date empty because it is the same as above; text dates in Mars, Sept and Nov; amounts like "1.345.500" and "179 000 F"; a refund of -45 000 in Oct; the year 2052 in Avril; rows without a vehicle; June's total typed by hand; Récap repeats the months.
- Correct result: 215 rows, net 22 217 000: 214 expenses for 22 262 000 and 1 refund of 45 000. 1 row to fix (the date).
- By month (rows, total): Janv 17, 3 247 000; Fév 18, 2 482 000; Mars 19, 2 039 500; Avril 20, 2 452 000; Mai 16, 2 434 000; Juin 17, 975 000; Juil 18, 1 410 500; Août 19, 1 214 500; Sept 20, 1 506 000; Oct 16, 1 573 500; Nov 17, 1 739 000; Déc 18, 1 144 000.
- The file's year total says 18 685 500. June's typed total says 1 025 000, which is 50 000 too much.
- 57 expenses are above 100 000 and 7 of those are above 1 000 000, so they meet ROUTIQ's approval limits.

### 07-depenses-logiciel-anglais.csv
- Traps: month first (01/13/2026); 20 of the 60 dates could be read either way, and only the whole column settles it; "35,000", "254000", "60,500.00" and dotted millions; separate Debit and Credit columns; two transaction numbers repeated; English headers; UTF-8 without a marker.
- Correct result: 62 rows, 60 transactions from 2026-01-01 to 2026-10-25. 57 debits for 12 796 500, 3 credits for 684 500, net 12 112 000.

### 08-tout-ensemble.xlsx
- Traps: one sheet per subject, plus a readme sheet and a hidden sheet "Ancien 2019"; sheets refer to each other by plate and by name in different styles; vehicle LT 999 ZZ (2 rows) is in no list; station "Sation Comète" (20 of the 40 fuel rows) is a typing mistake; **the fuel is written twice**, in detail in Carburant and as 10 monthly lines in Dépenses.
- Correct result: 10 vehicles, 12 drivers, 8 suppliers, 11 parts (quantity 75, value 2 727 500), 40 fuel fills (6 900 litres, 5 865 000) and 50 other expenses (11 266 000). All spending: 17 131 000.
- The wrong answer to test against is 22 996 000, which counts the fuel twice.

### 09-vehicules-modele-propre.csv (control)
- No traps. It uses the headers of today's template. 12 vehicles, 311 400 000. Today's importer must accept all 12 when the company has a branch named Douala.

### 10-ancien-excel-97.xls
- Trap: the old Excel format. 6 vehicles, 495 000 km in total. Either read it, or say clearly "save it as .xlsx and try again".

### 11-formules-sans-resultat.xlsx
- Trap: formulas saved by a program that never calculated them, so 10 cells have no result. 8 parts, quantity 44, value 874 900 once calculated. The amounts must be reported as missing, never as 0.

### 12-papiers-liste.csv
- Traps: a title and a blank row above the header on row 3; the vehicle is written once above its papers; plates in five styles; two insurances of different years for one vehicle; a type ROUTIQ does not have (Vignette); an end date before the start date; a vehicle in no list; a type with nothing beside it; a row without a type.
- Correct result once the vehicle is copied down: 12 rows, 7 ready, 5 to fix.

### 13-papiers-par-vehicule.csv
- Traps: one row per vehicle and one column per type of paper, some with a date and some with a number; "en cours" where a date is expected; a vehicle without any paper.
- Correct result: 4 rows, 2 ready with 7 papers, 2 to fix.
