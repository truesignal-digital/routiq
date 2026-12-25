/**
 * Where a paper's pages break. The browser is asked for exact pages instead of
 * being left to break the flow itself: only then can each page carry its
 * document's number and "Page 1 of 3", which no phone browser prints natively.
 */
export interface Piece {
  height: number;
  /** Never the last thing on a page: a section's title, a table's last row before its totals. */
  keepWithNext?: boolean | undefined;
  /** The table this row belongs to: its headings are repeated on every page it reaches. */
  table?: number | undefined;
}

export interface PageRoom {
  /** What fits under the heading of the first page, and of the others. */
  first: number;
  rest: number;
  /** The signature boxes at the foot of the last page. */
  signatures: number;
}

export interface PageSlice {
  /** Indexes of the pieces on this page. */
  pieces: number[];
  /** The table whose headings open this page, when it goes on from the page before. */
  continues?: number | undefined;
}

export function paginate(pieces: readonly Piece[], headings: readonly number[], room: PageRoom): PageSlice[] {
  const pages: PageSlice[] = [];
  let page: PageSlice = { pieces: [] };
  let used = 0;
  const limit = () => (pages.length === 0 ? room.first : room.rest);

  const turn = (nextPiece: number | undefined) => {
    pages.push(page);
    const table = nextPiece === undefined ? undefined : pieces[nextPiece]?.table;
    // A table's own headings are its first piece, so they are repeated only for a later one.
    const goesOn = table !== undefined && pieces.findIndex((piece) => piece.table === table) !== nextPiece;
    page = goesOn ? { pieces: [], continues: table } : { pieces: [] };
    used = goesOn ? (headings[table] ?? 0) : 0;
  };

  for (const group of groups(pieces)) {
    const height = group.reduce((sum, index) => sum + (pieces[index]?.height ?? 0), 0);
    if (used + height > limit() && page.pieces.length > 0) turn(group[0]);
    for (const index of group) {
      const piece = pieces[index]?.height ?? 0;
      // A group taller than a whole page still has to break somewhere.
      if (used + piece > limit() && page.pieces.length > 0) turn(index);
      page.pieces.push(index);
      used += piece;
    }
  }

  // Signatures never stand alone: the last group goes over the page with them.
  if (used + room.signatures > limit()) {
    const last = groups(pieces).at(-1) ?? [];
    const moves = last.filter((index) => page.pieces.includes(index));
    const height = moves.reduce((sum, index) => sum + (pieces[index]?.height ?? 0), 0);
    if (moves.length > 0 && moves.length < page.pieces.length && height + room.signatures <= room.rest) {
      page.pieces = page.pieces.filter((index) => !moves.includes(index));
      turn(moves[0]);
      page.pieces.push(...moves);
    } else {
      turn(undefined);
    }
  }
  pages.push(page);
  return pages;
}

/** Runs of pieces that must share a page. */
function groups(pieces: readonly Piece[]): number[][] {
  const result: number[][] = [];
  let run: number[] = [];
  pieces.forEach((piece, index) => {
    run.push(index);
    if (piece.keepWithNext === true) return;
    result.push(run);
    run = [];
  });
  if (run.length > 0) result.push(run);
  return result;
}
