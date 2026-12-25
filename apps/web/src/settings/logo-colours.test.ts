import { describe, expect, it } from "vitest";
import { coloursFrom, hueAndChroma } from "./logo-colours.js";

type Rgb = readonly [number, number, number, number?];
const picture = (...parts: readonly (readonly [Rgb, number])[]) =>
  new Uint8ClampedArray(parts.flatMap(([[r, g, b, a = 255], count]) => Array.from({ length: count }, () => [r, g, b, a]).flat()));

const GREEN: Rgb = [11, 110, 79];
const BLUE: Rgb = [30, 64, 200];
const PURPLE: Rgb = [120, 40, 160];
const RED: Rgb = [179, 38, 30];
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [16, 16, 16];

describe("the colours a logo offers", () => {
  it("reads hue and chroma as browsers do", () => {
    expect(hueAndChroma(255, 0, 0).hue).toBeCloseTo(29.23, 1);
    expect(hueAndChroma(0, 0, 255).hue).toBeCloseTo(264.05, 1);
    expect(hueAndChroma(128, 128, 128).chroma).toBeLessThan(0.001);
  });

  it("offers one colour in three shades when the logo has one", () => {
    const offered = coloursFrom(picture([GREEN, 40], [WHITE, 200], [BLACK, 30]));
    expect(offered.map(({ shade }) => shade)).toEqual(["STRONG", "DEEP", "SOFT"]);
    expect(new Set(offered.map(({ hue }) => hue)).size).toBe(1);
  });

  it("offers each colour of the logo, the largest first, and never more than three", () => {
    const offered = coloursFrom(picture([PURPLE, 20], [GREEN, 60], [BLUE, 40], [[200, 160, 20], 10]));
    expect(offered).toHaveLength(3);
    expect(offered.map(({ shade }) => shade)).toEqual(["STRONG", "STRONG", "STRONG"]);
    expect(offered[0]?.hue).toBe(Math.round(hueAndChroma(11, 110, 79).hue));
  });

  it("leaves out red, thin edges and see-through pixels", () => {
    const green = Math.round(hueAndChroma(11, 110, 79).hue);
    const offered = coloursFrom(picture([RED, 100], [GREEN, 50], [BLUE, 3], [[...PURPLE.slice(0, 3), 0] as unknown as Rgb, 90]));
    expect(new Set(offered.map(({ hue }) => hue))).toEqual(new Set([green]));
  });

  it.each([
    ["black and white", picture([BLACK, 50], [WHITE, 50])],
    ["red", picture([RED, 50], [WHITE, 50])],
    ["empty", picture()],
  ])("offers nothing for a logo in %s", (_, pixels) => expect(coloursFrom(pixels)).toEqual([]));
});
