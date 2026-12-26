export interface XmlHandler {
  open(name: string, attributes: string): void;
  close(name: string): void;
  text(text: string): void;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXml(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name] ?? whole;
    const code = name[1] === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export function attribute(attributes: string, name: string): string | undefined {
  const found = new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
  const value = found?.[1] ?? found?.[2];
  return value === undefined ? undefined : decodeXml(value);
}

/**
 * Walks the XML inside an Excel file. Names come without their prefix, and a
 * self-closing tag opens and closes. A document type is refused: Excel never
 * writes one, and it is how a hostile file makes a parser read or grow.
 */
export function walkXml(xml: string, handler: XmlHandler): void {
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf("<", at);
    if (open === -1) return;
    if (open > at) handler.text(decodeXml(xml.slice(at, open)));
    if (xml.startsWith("<![CDATA[", open)) {
      const end = endOf(xml, "]]>", open);
      handler.text(xml.slice(open + 9, end));
      at = end + 3;
    } else if (xml.startsWith("<!--", open)) {
      at = endOf(xml, "-->", open) + 3;
    } else if (xml[open + 1] === "?") {
      at = endOf(xml, "?>", open) + 2;
    } else if (xml[open + 1] === "!") {
      throw new Error("XML document type refused");
    } else {
      const end = tagEnd(xml, open + 1);
      const closing = xml[open + 1] === "/";
      const empty = xml[end - 1] === "/";
      const body = xml.slice(open + (closing ? 2 : 1), empty ? end - 1 : end);
      const space = body.search(/\s/);
      const name = localName(space === -1 ? body : body.slice(0, space));
      if (closing) handler.close(name);
      else {
        handler.open(name, space === -1 ? "" : body.slice(space));
        if (empty) handler.close(name);
      }
      at = end + 1;
    }
  }
}

function endOf(xml: string, mark: string, from: number): number {
  const end = xml.indexOf(mark, from);
  if (end === -1) throw new Error("XML ends too early");
  return end;
}

/** A `>` inside a quoted attribute does not end the tag. */
function tagEnd(xml: string, from: number): number {
  let quote = "";
  for (let at = from; at < xml.length; at += 1) {
    const char = xml[at];
    if (quote !== "") {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ">") return at;
  }
  throw new Error("XML ends too early");
}

function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon === -1 ? name : name.slice(colon + 1);
}
