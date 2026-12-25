import { isRedHue, type CompanyColour, type CompanyColourShade } from "@routiq/contracts";

const OFFERED = 3;
const SAMPLE_SIDE = 96;
const BIN = 10;
const BINS = 360 / BIN;
/** Two hues closer than this read as one colour. */
const APART = 40;
/** Under this share of the logo's coloured surface, a hue is an edge or a shadow. */
const LEAST_SHARE = 0.06;
const GREY_CHROMA = 0.04;

/** sRGB bytes to OKLCH's hue and chroma (Björn Ottosson's OKLab matrices). */
export function hueAndChroma(red: number, green: number, blue: number): { hue: number; chroma: number } {
  const linear = (byte: number) => {
    const value = byte / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = [linear(red), linear(green), linear(blue)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { hue: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360, chroma: Math.hypot(a, bb) };
}

const between = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** The logo's own hues, the one that covers most first; greys, black, white and see-through count for none. */
function mainHues(pixels: Uint8ClampedArray): number[] {
  const bins = Array.from({ length: BINS }, () => ({ weight: 0, x: 0, y: 0 }));
  let total = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    if ((pixels[at + 3] ?? 0) < 128) continue;
    const { hue, chroma } = hueAndChroma(pixels[at] ?? 0, pixels[at + 1] ?? 0, pixels[at + 2] ?? 0);
    const bin = bins[Math.floor(hue / BIN) % BINS];
    if (chroma < GREY_CHROMA || bin === undefined) continue;
    const angle = (hue * Math.PI) / 180;
    bin.weight += 1;
    bin.x += Math.cos(angle);
    bin.y += Math.sin(angle);
    total += 1;
  }
  const found: number[] = [];
  for (const { weight, x, y } of bins.toSorted((a, b) => b.weight - a.weight)) {
    if (weight === 0 || weight < total * LEAST_SHARE) break;
    const hue = Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360) % 360;
    if (found.every((other) => between(other, hue) >= APART)) found.push(hue);
  }
  return found;
}

/**
 * Three colours the app could wear, from the logo's pixels: its own hues, then
 * a deeper and a softer shade of the first. None for a logo in black, white or
 * red, because red is what deletes and warns.
 */
export function coloursFrom(pixels: Uint8ClampedArray): CompanyColour[] {
  const hues = mainHues(pixels).filter((hue) => !isRedHue(hue));
  const [first] = hues;
  if (first === undefined) return [];
  const others: CompanyColourShade[] = ["DEEP", "SOFT"];
  return [
    ...hues.map((hue): CompanyColour => ({ hue, shade: "STRONG" })),
    ...others.map((shade): CompanyColour => ({ hue: first, shade })),
  ].slice(0, OFFERED);
}

/** Reads the picture on this device; nothing about it is sent anywhere. */
export async function readLogoColours(source: string): Promise<CompanyColour[]> {
  const picture = new Image();
  picture.src = source;
  await picture.decode();
  const scale = Math.min(1, SAMPLE_SIDE / Math.max(picture.naturalWidth, picture.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (context === null) return [];
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return coloursFrom(context.getImageData(0, 0, canvas.width, canvas.height).data);
}
