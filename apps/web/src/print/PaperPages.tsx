import type { ReactNode } from "react";
import type { Piece, PageSlice } from "./paginate.js";
import type { Paper, PaperBlock, PaperCell, PaperColumn, PaperFact, PaperSignature } from "./paper.js";

/** The words around a document, the same on all of them. */
export interface PaperFrame {
  company: string;
  /** Ready to draw; null when the company has none or it could not be read. */
  logo: { source: string; width: number; height: number; darkGround: boolean } | null;
  labels: { number: string; branch: string; responsible: string; name: string; date: string; signature: string };
  /** "Printed from ROUTIQ by Awa Ndiaye on 25 December 2026, 14:05". */
  printed: string;
  page: (page: number, pages: number) => string;
}

/** One unbreakable strip of a document, with what `paginate` needs to know about it. */
export interface DrawnPiece extends Omit<Piece, "height"> {
  node: ReactNode;
}

export interface DrawnPaper {
  pieces: DrawnPiece[];
  /** Each table's headings, drawn again where the table goes on over the page. */
  headings: ReactNode[];
}

const Line = () => <span className="paper-line" />;

const written = (value: string | null | undefined): value is string => typeof value === "string" && value.trim() !== "";

function FactValue({ fact }: { fact: PaperFact }) {
  if (fact.choices !== undefined) {
    return (
      <span className="paper-choices">
        {fact.choices.map((choice) => (
          <span key={choice} className="paper-choice">
            {choice}
          </span>
        ))}
      </span>
    );
  }
  if (!written(fact.value)) return <Line />;
  return fact.struck === true ? <span className="paper-struck">{fact.value}</span> : fact.value;
}

/** Two facts a line, on the same columns as every other document; a wide one has its own line. */
function factRows(facts: readonly PaperFact[]): PaperFact[][] {
  const rows: PaperFact[][] = [];
  for (const fact of facts) {
    const last = rows.at(-1);
    if (fact.wide !== true && last?.length === 1 && last[0]?.wide !== true) last.push(fact);
    else rows.push([fact]);
  }
  return rows;
}

const asCell = (cell: PaperCell | string | null): PaperCell => (typeof cell === "object" && cell !== null ? cell : { text: cell });

function Row({
  columns,
  cells,
  variant,
}: {
  columns: readonly PaperColumn[];
  cells: readonly (PaperCell | string | null)[];
  variant?: "head" | "blank" | undefined;
}) {
  return (
    <div className={variant === undefined ? "paper-row" : `paper-row paper-row-${variant}`}>
      {columns.map((column, index) => {
        const cell = asCell(cells[index] ?? null);
        return (
          <div
            key={index}
            className={column.numeric === true ? "paper-cell paper-numeric" : "paper-cell"}
            style={{ gridColumn: `span ${column.units}` }}
          >
            {cell.struck === true ? <span className="paper-struck">{cell.text}</span> : cell.text}
            {written(cell.under) && <span className="paper-under">{cell.under}</span>}
          </div>
        );
      })}
    </div>
  );
}

const Title = ({ children }: { children: string }) => <h2 className="paper-block-title">{children}</h2>;

/** Cuts a document into strips. A strip is never split between two pages. */
export function drawPaper(paper: Paper): DrawnPaper {
  const pieces: DrawnPiece[] = [];
  const headings: ReactNode[] = [];

  const draw = (block: PaperBlock) => {
    if (block.title !== undefined) pieces.push({ node: <Title>{block.title}</Title>, keepWithNext: true });
    if (block.kind === "facts") {
      for (const row of factRows(block.facts)) {
        pieces.push({
          node: (
            <div className="paper-facts">
              {row.flatMap((fact) => [
                <div key={`${fact.label}-label`} className="paper-fact-label">
                  {fact.label}
                </div>,
                <div key={fact.label} className={fact.wide === true ? "paper-fact-value paper-fact-wide" : "paper-fact-value"}>
                  <FactValue fact={fact} />
                </div>,
              ])}
            </div>
          ),
        });
      }
      return;
    }
    if (block.kind === "text") {
      if (written(block.text)) {
        for (const paragraph of block.text.split("\n")) {
          pieces.push({ node: <p className="paper-text">{paragraph === "" ? " " : paragraph}</p> });
        }
        return;
      }
      for (let line = 0; line < (block.lines ?? 1); line += 1) {
        pieces.push({ node: <div className="paper-lines"><Line /></div>, keepWithNext: line < (block.lines ?? 1) - 1 });
      }
      return;
    }

    const table = headings.length;
    const { columns, rows, blankRows = 0, byHand = false, totals = [], note } = block;
    const head = <Row columns={columns} cells={columns.map((column) => column.label)} variant="head" />;
    headings.push(head);
    pieces.push({ node: head, table, keepWithNext: true });
    const all = [
      ...rows.map((cells) => <Row columns={columns} cells={cells} variant={byHand ? "blank" : undefined} />),
      ...Array.from({ length: blankRows }, () => <Row columns={columns} cells={[]} variant="blank" />),
    ];
    const after = totals.length + (note === undefined ? 0 : 1);
    all.forEach((node, index) => {
      pieces.push({ node, table, keepWithNext: index === all.length - 1 && after > 0 });
    });
    totals.forEach((total, index) => {
      pieces.push({
        node: (
          <div className={total.strong === true ? "paper-total paper-total-strong" : "paper-total"}>
            <span className="paper-total-label">{total.label}</span>
            <span className="paper-total-value">
              {total.struck === true ? <span className="paper-struck">{total.value}</span> : total.value}
            </span>
          </div>
        ),
        keepWithNext: index < after - 1,
      });
    });
    if (note !== undefined) pieces.push({ node: <p className="paper-note">{note}</p> });
  };

  paper.blocks.forEach(draw);
  return { pieces, headings };
}

/** The same heading on every page: a loose sheet says whose it is and which document it belongs to. */
export function PaperHead({ paper, frame, first }: { paper: Paper; frame: PaperFrame; first: boolean }) {
  const { logo, labels } = frame;
  const picture = logo !== null && (
    <img className="paper-logo" src={logo.source} alt="" style={{ width: `${logo.width}mm`, height: `${logo.height}mm` }} />
  );
  return (
    <header className="paper-head">
      <div className="paper-identity">
        <div className="paper-company">
          {picture !== false && (logo?.darkGround === true ? <div className="paper-logo-dark">{picture}</div> : picture)}
          <div className="paper-company-name">{frame.company}</div>
        </div>
        <div className="paper-name">
          <h1 className="paper-title">{paper.title}</h1>
          {written(paper.number) ? (
            <div className="paper-number">{paper.number}</div>
          ) : (
            paper.number !== undefined && <LineLabel label={labels.number} />
          )}
        </div>
      </div>
      <div className="paper-strip">
        {(["date", "branch", "responsible"] as const).map((field) => (
          <div key={field} className="paper-strip-cell">
            <div>{labels[field]}</div>
            {written(paper[field]) ? <div className="paper-strip-value">{paper[field]}</div> : <Line />}
          </div>
        ))}
      </div>
      {paper.notice !== undefined && (
        <div className="paper-notice">
          <strong>{paper.notice.title}</strong>
          {first && paper.notice.detail}
        </div>
      )}
    </header>
  );
}

const LineLabel = ({ label }: { label: string }) => (
  <div className="paper-line-label">
    <span>{label}</span>
    <Line />
  </div>
);

function Signature({ signature, labels }: { signature: PaperSignature | null; labels: PaperFrame["labels"] }) {
  if (signature === null) return <div className="paper-signature paper-signature-empty" />;
  return (
    <div className="paper-signature">
      <div className="paper-signature-label">{signature.label}</div>
      {(["name", "date"] as const).map((field) => (
        <div key={field} className="paper-signature-field">
          <span>{labels[field]}</span>
          {written(signature[field]) ? <span className="paper-signature-value">{signature[field]}</span> : <Line />}
        </div>
      ))}
      <div className="paper-signature-field">{labels.signature}</div>
    </div>
  );
}

export function PaperPages({
  paper,
  frame,
  drawn,
  slices,
  bodyTop,
}: {
  paper: Paper;
  frame: PaperFrame;
  drawn: DrawnPaper;
  slices: readonly PageSlice[];
  /** Where the body starts, in CSS pixels from the top of the page. */
  bodyTop: { first: number; rest: number };
}) {
  return slices.map((slice, index) => (
    <section key={index} className="paper">
      <PaperHead paper={paper} frame={frame} first={index === 0} />
      <div className="paper-body" style={{ top: `${index === 0 ? bodyTop.first : bodyTop.rest}px` }}>
        {slice.continues !== undefined && drawn.headings[slice.continues]}
        {slice.pieces.map((piece) => (
          <div key={piece}>{drawn.pieces[piece]?.node}</div>
        ))}
      </div>
      {index === slices.length - 1 && <PaperSignatures paper={paper} frame={frame} />}
      <footer className="paper-foot">
        <span>{frame.printed}</span>
        <span>{frame.page(index + 1, slices.length)}</span>
      </footer>
    </section>
  ));
}

function PaperSignatures({ paper, frame }: { paper: Paper; frame: PaperFrame }) {
  return (
    <div className="paper-signatures">
      {paper.signatures.map((signature, index) => (
        <Signature key={index} signature={signature} labels={frame.labels} />
      ))}
    </div>
  );
}

/** Everything whose height decides the pages, laid out once at its real width. */
export function PaperMeasure({ paper, frame, drawn }: { paper: Paper; frame: PaperFrame; drawn: DrawnPaper }) {
  return (
    <section className="paper">
      <PaperHead paper={paper} frame={frame} first />
      <PaperHead paper={paper} frame={frame} first={false} />
      <div className="paper-body" data-measure="pieces">
        {drawn.pieces.map((piece, index) => (
          <div key={index}>{piece.node}</div>
        ))}
      </div>
      <div className="paper-body" data-measure="headings">
        {drawn.headings.map((heading, index) => (
          <div key={index}>{heading}</div>
        ))}
      </div>
      <PaperSignatures paper={paper} frame={frame} />
      <footer className="paper-foot">
        <span>{frame.printed}</span>
        <span>{frame.page(888, 888)}</span>
      </footer>
    </section>
  );
}
