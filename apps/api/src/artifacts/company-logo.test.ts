import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { processCompanyLogo } from "./company-logo.js";

type Colour = { r: number; g: number; b: number; alpha: number };
const CLEAR: Colour = { r: 0, g: 0, b: 0, alpha: 0 };
const WHITE: Colour = { r: 255, g: 255, b: 255, alpha: 1 };
const BLACK: Colour = { r: 10, g: 10, b: 10, alpha: 1 };
const RED: Colour = { r: 200, g: 30, b: 40, alpha: 1 };

/** A coloured block on a ground, with an optional smaller block on top of it. */
async function picture(
  size: { width: number; height: number },
  ground: Colour,
  mark: Colour,
  opts: { margin?: number; inner?: Colour } = {},
) {
  const margin = opts.margin ?? 40;
  const block = (colour: Colour, inset: number) => ({
    input: {
      create: { width: size.width - inset * 2, height: size.height - inset * 2, channels: 4 as const, background: colour },
    },
    left: inset,
    top: inset,
  });
  return sharp({ create: { ...size, channels: 4, background: ground } })
    .composite([block(mark, margin), ...(opts.inner === undefined ? [] : [block(opts.inner, margin + 40)])])
    .png()
    .toBuffer();
}

describe("processCompanyLogo", () => {
  it("drops the empty margins, fits the picture in 480 × 160 and re-encodes it as WebP", async () => {
    const logo = await processCompanyLogo(await picture({ width: 1680, height: 480 }, CLEAR, RED));
    expect(logo).toMatchObject({ mimeType: "image/webp", width: 480, height: 120 });
    expect(await sharp(logo.body).metadata()).toMatchObject({ format: "webp", width: 480, height: 120 });
  });

  it("never enlarges a small logo", async () => {
    const logo = await processCompanyLogo(await picture({ width: 64, height: 64 }, RED, RED, { margin: 4 }));
    expect(logo).toMatchObject({ width: 64, height: 64 });
  });

  it.each([
    ["a dark logo with no background", CLEAR, BLACK, {}, "LIGHT"],
    ["a white logo with no background", CLEAR, WHITE, {}, "DARK"],
    ["a coloured logo with no background", CLEAR, RED, {}, "ANY"],
    ["a white mark inside a coloured shape", CLEAR, RED, { inner: WHITE }, "ANY"],
    ["a coloured tile", RED, WHITE, {}, "ANY"],
  ] as const)("reads what %s needs behind it", async (_case, ground, mark, opts, expected) => {
    expect((await processCompanyLogo(await picture({ width: 600, height: 300 }, ground, mark, opts))).ground).toBe(expected);
  });

  it("gives a logo on its own white background a light plate", async () => {
    const roundOnWhite = await sharp({ create: { width: 400, height: 400, channels: 4, background: WHITE } })
      .composite([{ input: Buffer.from('<svg width="400" height="400"><circle cx="200" cy="200" r="120" fill="#c81e28"/></svg>') }])
      .jpeg()
      .toBuffer();
    expect(await processCompanyLogo(roundOnWhite)).toMatchObject({ ground: "LIGHT", width: 160, height: 160 });
  });

  it("keeps a picture that is all margin instead of failing", async () => {
    expect(await processCompanyLogo(await picture({ width: 200, height: 100 }, WHITE, WHITE))).toMatchObject({
      width: 200,
      height: 100,
    });
  });

  it("refuses bytes that are not a picture", async () => {
    await expect(processCompanyLogo(Buffer.from("<svg onload='alert(1)'/>".repeat(3).slice(0, 20)))).rejects.toThrow();
  });
});
