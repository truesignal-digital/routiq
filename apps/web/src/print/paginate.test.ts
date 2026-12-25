import { describe, expect, it } from "vitest";
import { paginate, type Piece } from "./paginate.js";

const ROOM = { first: 100, rest: 120, signatures: 30 };
const rows = (count: number, height = 10): Piece[] => Array.from({ length: count }, () => ({ height, table: 0 }));
/** A table with its title and headings: both stay with the first row. */
const table = (count: number): Piece[] => [
  { height: 8, keepWithNext: true },
  { height: 6, keepWithNext: true, table: 0 },
  ...rows(count),
];

describe("paginate", () => {
  it("keeps a short document on one page with its signatures", () => {
    expect(paginate(table(3), [6], ROOM)).toEqual([{ pieces: [0, 1, 2, 3, 4] }]);
  });

  it("repeats the headings on every page a table reaches, and loses no row", () => {
    const pages = paginate(table(40), [6], ROOM);
    expect(pages.length).toBeGreaterThan(3);
    expect(pages[0]?.continues).toBeUndefined();
    for (const page of pages.slice(1)) expect(page.continues).toBe(0);
    expect(pages.flatMap((page) => page.pieces)).toEqual(Array.from({ length: 42 }, (_, index) => index));
  });

  it("never puts more on a page than fits, headings and signatures counted", () => {
    const pieces = table(40);
    const pages = paginate(pieces, [6], ROOM);
    pages.forEach((page, index) => {
      const used = page.pieces.reduce((sum, piece) => sum + (pieces[piece]?.height ?? 0), page.continues === undefined ? 0 : 6);
      const signed = index === pages.length - 1 ? ROOM.signatures : 0;
      expect(used + signed).toBeLessThanOrEqual(index === 0 ? ROOM.first : ROOM.rest);
    });
  });

  it("takes a section's title over the page with its first row", () => {
    const pages = paginate([{ height: 90 }, ...table(2)], [6], ROOM);
    expect(pages.map((page) => page.pieces)).toEqual([[0], [1, 2, 3, 4]]);
    expect(pages[1]?.continues).toBeUndefined();
  });

  it("never leaves totals or signatures alone on a page", () => {
    // Eight rows fill the first page; the last row goes over with the totals.
    const pieces: Piece[] = [...rows(9), { height: 10, keepWithNext: true, table: 0 }, { height: 8 }];
    const pages = paginate(pieces, [6], ROOM);
    expect(pages.at(-1)?.pieces.slice(-2)).toEqual([9, 10]);
    expect(pages.at(-1)?.continues).toBe(0);
  });

  it("takes the last rows over the page when only the signatures do not fit", () => {
    const pages = paginate(rows(8), [6], ROOM);
    expect(pages.map((page) => page.pieces.length)).toEqual([4, 4]);
    expect(pages[1]?.continues).toBe(0);
  });

  it("brings rows over from the page before instead of leaving one alone on the last", () => {
    const pages = paginate(rows(21, 5), [6], ROOM);
    expect(pages.map((page) => page.pieces.length)).toEqual([17, 4]);
    expect(pages.flatMap((page) => page.pieces)).toEqual(Array.from({ length: 21 }, (_, index) => index));
  });

  it("breaks a run that is taller than a page instead of dropping it", () => {
    const pieces = Array.from({ length: 20 }, (): Piece => ({ height: 10, keepWithNext: true }));
    const pages = paginate(pieces, [], ROOM);
    expect(pages.flatMap((page) => page.pieces)).toHaveLength(20);
  });
});
