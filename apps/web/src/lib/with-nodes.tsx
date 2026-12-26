import { Fragment, type ReactNode } from "react";

/**
 * Some messages carry a record that should be a link inside the sentence. The
 * translator places `{name}` where it goes; the sentence is rendered with a
 * sentinel in that slot and split around it, so the wording stays one message
 * in every language (no concatenated fragments).
 */
export function withNodes(
  render: (slots: Record<string, string>) => string,
  nodes: Record<string, ReactNode>,
): ReactNode {
  const slots = Object.fromEntries(Object.keys(nodes).map((name) => [name, `⁣${name}⁣`]));
  const text = render(slots);
  const parts = text.split(/⁣([a-zA-Z]+)⁣/);
  // A browser may break between plain text and an inline button, so "(" could
  // end one line and the link start the next (#435). Punctuation touching a
  // node joins it in one run that never breaks; the sentence stays as written.
  const out: ReactNode[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? "";
    if (index % 2 === 0) {
      out.push(part);
      continue;
    }
    const before = String(out.pop() ?? "");
    const after = parts[index + 1] ?? "";
    const lead = /\S*$/.exec(before)?.[0] ?? "";
    const trail = /^\S*/.exec(after)?.[0] ?? "";
    const node = nodes[part] ?? part;
    out.push(before.slice(0, before.length - lead.length));
    out.push(
      lead === "" && trail === "" ? (
        <Fragment key={index}>{node}</Fragment>
      ) : (
        <span key={index} className="whitespace-nowrap">
          {lead}
          {node}
          {trail}
        </span>
      ),
    );
    parts[index + 1] = after.slice(trail.length);
  }
  return out;
}
