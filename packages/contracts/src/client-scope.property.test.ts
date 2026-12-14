import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clientAuthorityKeyPaths, isClientAuthorityKey } from "./client-scope.js";

/**
 * The dispatcher refuses any request naming the caller's workspace, actor or
 * scope anywhere in its body. These properties plant such keys at random
 * depths and spellings inside random JSON and require that every one is found.
 */

const AUTHORITY = ["workspaceId", "tenantId", "actorId", "authorizedBranchIds", "organizationId", "sessionPrincipal", "currentRole"];

/** The same key as a client might spell it: other case, snake or kebab separators. */
const spelling = (key: string) =>
  fc.tuple(fc.constantFrom("camel", "upper", "lower"), fc.constantFrom("", "_", "-", " ")).map(([casing, separator]) => {
    const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").split(" ");
    const joined = separator === "" ? words.join("") : words.join(separator);
    return casing === "upper" ? joined.toUpperCase() : casing === "lower" ? joined.toLowerCase() : joined;
  });

/** Ordinary payload keys that must never be refused. */
const ordinaryKey = fc.constantFrom("entryId", "amountMinor", "note", "assetId", "economicDate", "postings", "label", "description", "categoryCode");

const { json } = fc.letrec<{ json: unknown }>((tie) => ({
  json: fc.oneof(
    { depthSize: "small" },
    fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null)),
    fc.array(tie("json"), { maxLength: 3 }),
    fc.dictionary(ordinaryKey, tie("json"), { maxKeys: 4 }),
  ),
}));

/** Puts `key` somewhere inside `value`, wrapping it where it is not an object, and returns the path it went to. */
function plant(value: unknown, key: string, steps: readonly number[]): { body: unknown; path: (string | number)[] } {
  const [step, ...rest] = steps;
  if (Array.isArray(value) && value.length > 0 && step !== undefined) {
    const at = step % value.length;
    const inner = plant(value[at], key, rest);
    const copy = [...value];
    copy[at] = inner.body;
    return { body: copy, path: [at, ...inner.path] };
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length > 0 && step !== undefined && step % 2 === 0) {
      const [childKey, child] = entries[step % entries.length] as [string, unknown];
      const inner = plant(child, key, rest);
      return { body: { ...value, [childKey]: inner.body }, path: [childKey, ...inner.path] };
    }
    return { body: { ...value, [key]: "00000000-0000-4000-8000-000000000000" }, path: [key] };
  }
  return { body: { value, [key]: "00000000-0000-4000-8000-000000000000" }, path: [key] };
}

describe("client authority keys", () => {
  it("are recognised in every casing and separator a client might use", () => {
    fc.assert(fc.property(fc.constantFrom(...AUTHORITY).chain(spelling), (key) => isClientAuthorityKey(key)));
  });

  it("are found at any depth of any body, at the path they were put", () => {
    fc.assert(
      fc.property(json, fc.constantFrom(...AUTHORITY).chain(spelling), fc.array(fc.nat(), { maxLength: 6 }), (value, key, steps) => {
        const { body, path } = plant(value, key, steps);
        expect(clientAuthorityKeyPaths(body)).toContainEqual(path);
      }),
    );
  });

  it("are never reported in a body made only of ordinary keys", () => {
    fc.assert(fc.property(json, (value) => clientAuthorityKeyPaths(value).length === 0));
  });

  it("are keys, not text: a value that says workspaceId is not refused", () => {
    fc.assert(fc.property(fc.constantFrom(...AUTHORITY).chain(spelling), (text) => clientAuthorityKeyPaths({ note: text, tags: [text] }).length === 0));
  });
});
