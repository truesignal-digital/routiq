import fc from "fast-check";

/**
 * fast-check arbitraries built from a command's JSON Schema (the same one
 * `contract-snapshots/` stores), so the fuzzers cover every command without a
 * hand-written generator each, and a new command is fuzzed the day it lands.
 *
 * `schemaValue` aims at values the schema accepts, so a fuzzed request gets
 * past validation into authorization, invariants and the handler. `hostile`
 * then breaks one spot of such a value, which is where parsers and handlers
 * tend to crack: a dropped required key, a wrong type, an edge number, a huge
 * or odd string.
 */
export type JsonSchema = { readonly [keyword: string]: unknown };

const MAX_DEPTH = 6;
const MAX_ITEMS = 4;

const isSchema = (value: unknown): value is JsonSchema => typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

const isoDate = fc
  .date({ min: new Date("2000-01-01T00:00:00Z"), max: new Date("2099-12-31T00:00:00Z"), noInvalidDate: true })
  .map((date) => date.toISOString());

/** Valid ISO dates at the edges of the calendar: Zod accepts them all, Postgres and date math may not. */
export const EDGE_DATES = ["0000-01-01", "0001-01-01", "0099-12-31", "1899-12-31", "9999-12-31"] as const;

/**
 * Timestamps at the same edges, with offsets: Zod accepts an offset that carries year 1 back into year 0, or
 * 9999 forward into 10000, and Postgres refuses the instant (review round 2, N1).
 */
export const EDGE_TIMES = [
  "0000-01-01T00:00:00Z",
  "0001-01-01T00:00:00Z",
  "0001-01-01T00:00:00+00:01",
  "0001-01-01T00:30:00+14:00",
  "9999-12-31T23:59:59.999Z",
  "9999-12-31T23:59:59-05:00",
  "9999-12-31T12:00:00-12:00",
  "2026-06-30T23:30:00+14:00",
] as const;

/**
 * What the database already holds (a seeded vehicle, branch, members, categories): ids for uuid fields and codes
 * for `...Code` fields, drawn half the time so generated requests reach past "not found" into handlers.
 */
export type Known = { readonly ids: readonly string[]; readonly codes: readonly string[] };
const NOTHING: Known = { ids: [], codes: [] };

function uuidFor(known: Known): fc.Arbitrary<string> {
  return known.ids.length === 0 ? fc.uuid({ version: 4 }) : fc.oneof(fc.constantFrom(...known.ids), fc.uuid({ version: 4 }));
}

function stringFor(schema: JsonSchema, known: Known = NOTHING): fc.Arbitrary<string> {
  switch (schema["format"]) {
    case "uuid":
      return uuidFor(known);
    case "date":
      return fc.oneof({ weight: 6, arbitrary: isoDate.map((iso) => iso.slice(0, 10)) }, { weight: 1, arbitrary: fc.constantFrom(...EDGE_DATES) });
    case "date-time":
      return fc.oneof(
        { weight: 6, arbitrary: isoDate },
        { weight: 1, arbitrary: fc.constantFrom(...EDGE_DATES).map((day) => `${day}T23:59:59.999Z`) },
        { weight: 1, arbitrary: fc.constantFrom(...EDGE_TIMES) },
      );
  }
  const minLength = num(schema["minLength"]) ?? 0;
  const maxLength = Math.min(num(schema["maxLength"]) ?? minLength + 24, minLength + 64);
  const pattern = schema["pattern"];
  if (typeof pattern === "string") {
    try {
      const regex = new RegExp(pattern);
      return fc.stringMatching(regex).filter((text) => text.length >= minLength && text.length <= Math.max(maxLength, minLength));
    } catch {
      // A pattern JavaScript cannot compile falls back to plain text of the right length.
    }
  }
  return fc.string({ minLength, maxLength, unit: "grapheme" }).filter((text) => text.length >= minLength);
}

function integerFor(schema: JsonSchema): fc.Arbitrary<number> {
  const exclusiveMin = num(schema["exclusiveMinimum"]);
  const exclusiveMax = num(schema["exclusiveMaximum"]);
  const min = Math.max(num(schema["minimum"]) ?? (exclusiveMin === undefined ? -1_000_000 : Math.floor(exclusiveMin) + 1), Number.MIN_SAFE_INTEGER);
  const max = Math.min(num(schema["maximum"]) ?? (exclusiveMax === undefined ? 1_000_000_000 : Math.ceil(exclusiveMax) - 1), Number.MAX_SAFE_INTEGER);
  // Bias toward small, realistic values, and keep the bounds themselves in play.
  const small = fc.integer({ min: Math.max(min, Math.min(max, 0)), max: Math.min(max, Math.max(min, 0) + 100_000) });
  return fc.oneof({ weight: 4, arbitrary: small }, { weight: 1, arbitrary: fc.integer({ min, max }) }, { weight: 1, arbitrary: fc.constantFrom(min, max) });
}

/** A value the schema accepts (or close to it, where a pattern or format is beyond this generator). */
export function schemaValue(schema: JsonSchema, known: Known = NOTHING, depth = 0): fc.Arbitrary<unknown> {
  if ("const" in schema) return fc.constant(schema["const"]);
  const enumValues = schema["enum"];
  if (Array.isArray(enumValues) && enumValues.length > 0) return fc.constantFrom(...(enumValues as unknown[]));
  const choices = (schema["anyOf"] ?? schema["oneOf"]) as unknown;
  if (Array.isArray(choices)) {
    const members = choices.filter(isSchema);
    if (members.length > 0) return fc.oneof(...members.map((member) => schemaValue(member, known, depth + 1)));
  }
  if (depth > MAX_DEPTH) return fc.constant(null);

  switch (schema["type"]) {
    case "null":
      return fc.constant(null);
    case "boolean":
      return fc.boolean();
    case "integer":
      return integerFor(schema);
    case "number":
      return fc.double({ min: num(schema["minimum"]) ?? -1e9, max: num(schema["maximum"]) ?? 1e9, noNaN: true, noDefaultInfinity: true });
    case "string":
      return stringFor(schema, known);
    case "array": {
      const items = isSchema(schema["items"]) ? schema["items"] : {};
      const minLength = num(schema["minItems"]) ?? 0;
      const maxLength = Math.max(minLength, Math.min(num(schema["maxItems"]) ?? MAX_ITEMS, MAX_ITEMS));
      return fc.array(schemaValue(items, known, depth + 1), { minLength, maxLength });
    }
    case "object":
      return objectFor(schema, known, depth);
  }
  return fc.jsonValue({ maxDepth: 2 });
}

function objectFor(schema: JsonSchema, known: Known, depth: number): fc.Arbitrary<unknown> {
  const properties = isSchema(schema["properties"]) ? schema["properties"] : {};
  const required = Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [];
  const keys = Object.keys(properties);
  if (keys.length === 0 && isSchema(schema["additionalProperties"])) {
    const keySchema = isSchema(schema["propertyNames"]) ? schema["propertyNames"] : { type: "string", minLength: 1, maxLength: 20 };
    return fc.dictionary(stringFor(keySchema), schemaValue(schema["additionalProperties"], known, depth + 1), { maxKeys: MAX_ITEMS });
  }
  const model: Record<string, fc.Arbitrary<unknown>> = {};
  for (const key of keys) {
    const property = properties[key];
    const value = schemaValue(isSchema(property) ? property : {}, known, depth + 1);
    const isCode = /Code$/.test(key) && isSchema(property) && property["type"] === "string" && known.codes.length > 0;
    model[key] = isCode ? fc.oneof(fc.constantFrom(...known.codes), value) : value;
  }
  return fc.record(model, { requiredKeys: required.filter((key) => key in model) });
}

/** Values that break parsers and handlers: wrong types, edge numbers, odd and huge strings. */
export const hostileLeaf: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom<unknown>(
    null,
    "",
    " ",
    0,
    -1,
    1.5,
    -0.000001,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 2,
    -Number.MAX_SAFE_INTEGER - 2,
    1e308,
    true,
    false,
    [],
    {},
    "00000000-0000-0000-0000-000000000000",
    "not-a-uuid",
    "2026-02-30",
    "9999-99-99T99:99:99Z",
    "'; drop table commands; --",
    "\u0000",
    "a\ud800b",
    "\udc00",
    "\ud83d",
    ...EDGE_DATES,
    ...EDGE_TIMES,
    "0000-01-01T00:00:00.000Z",
    "9999-12-31T23:59:59.999Z",
    "0000-01",
    "‮́😀",
    "../../../../etc/passwd",
    "__proto__",
    "x".repeat(10_000),
    JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}') as unknown,
    { workspaceId: "00000000-0000-0000-0000-000000000000" },
  ),
  fc.string({ maxLength: 40, unit: "binary" }),
  // Code units, so lone surrogates come up: graphemes and code points never produce them.
  fc.string({ maxLength: 12, unit: fc.integer({ min: 0, max: 0xffff }).map((unit) => String.fromCharCode(unit)) }),
  // Nesting far past anything the contracts describe.
  fc.integer({ min: 30, max: 3000 }).map((depth) => {
    let nested: unknown = "deep";
    for (let level = 0; level < depth; level++) nested = { n: nested };
    return nested;
  }),
  fc.integer(),
  fc.jsonValue({ maxDepth: 2 }),
);

type Path = readonly (string | number)[];

function paths(value: unknown, prefix: Path = [], out: Path[] = []): Path[] {
  out.push(prefix);
  if (Array.isArray(value)) value.forEach((item, index) => paths(item, [...prefix, index], out));
  else if (isSchema(value)) for (const key of Object.keys(value)) paths(value[key], [...prefix, key], out);
  return out;
}

function edit(value: unknown, path: Path, change: (parent: Record<string | number, unknown>, key: string | number) => void): unknown {
  const copy: unknown = structuredClone(value);
  if (path.length === 0) return copy;
  let parent = copy as Record<string | number, unknown>;
  for (const step of path.slice(0, -1)) parent = parent[step] as Record<string | number, unknown>;
  change(parent, path[path.length - 1] as string | number);
  return copy;
}

/** One hostile edit somewhere in `value`: replace a node, delete a key, or add an unknown key. */
export function hostile(value: unknown): fc.Arbitrary<unknown> {
  const all = paths(value);
  return fc.tuple(fc.nat({ max: all.length - 1 }), fc.constantFrom("replace", "delete", "add"), hostileLeaf, fc.string({ minLength: 1, maxLength: 12 })).map(([index, op, leaf, newKey]) => {
    const path = all[index] ?? [];
    if (path.length === 0) return op === "replace" ? leaf : value;
    return edit(value, path, (parent, key) => {
      if (op === "replace") parent[key] = leaf;
      else if (op === "delete" && !Array.isArray(parent)) Reflect.deleteProperty(parent, key);
      else if (!Array.isArray(parent)) Object.defineProperty(parent, `${newKey}`, { value: leaf, enumerable: true, writable: true, configurable: true });
    });
  });
}

/** A payload for `schema`: mostly valid, often with one hostile edit. */
export function fuzzedPayload(schema: JsonSchema, known: Known = NOTHING): fc.Arbitrary<unknown> {
  const valid = schemaValue(schema, known);
  return fc.oneof({ weight: 2, arbitrary: valid }, { weight: 3, arbitrary: valid.chain(hostile) });
}
