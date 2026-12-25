import type { CompanyLogoGround } from "@routiq/contracts";
import sharp from "sharp";

/** Drawn at most 44 px high, so this stays sharp on a dense screen and small on a slow line. */
const MAX_WIDTH = 480;
const MAX_HEIGHT = 160;
/** A small file can still unpack into a picture that fills the server's memory. */
const MAX_INPUT_PIXELS = 40_000_000;

/** A picture's outline is judged by its share of pixels too close to the ground to see. */
const OUTLINE_SHARE = 0.15;
const DARK_BRIGHTNESS = 70;
const LIGHT_LUMA = 200;
const WHITE_EDGE_LUMA = 235;

export interface ProcessedLogo {
  body: Buffer;
  mimeType: "image/webp";
  width: number;
  height: number;
  ground: CompanyLogoGround;
}

/**
 * A logo as the app keeps it: upright, without its empty margins, no larger
 * than it is ever drawn, and re-encoded, so nothing else the file carried
 * survives. Throws when the bytes are not a picture sharp can read.
 */
export async function processCompanyLogo(bytes: Uint8Array): Promise<ProcessedLogo> {
  const upright = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().ensureAlpha().png().toBuffer();
  // Asked before trimming: a mark that fills its own box has no clear pixel left afterwards.
  const opaque = (await sharp(upright).stats()).isOpaque;
  const trimmed = await trimMargins(upright);
  const { data, info } = await sharp(trimmed)
    .resize({ width: MAX_WIDTH, height: MAX_HEIGHT, fit: "inside", withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const body = await sharp(data, { raw: { width, height, channels: 4 } }).webp({ quality: 90 }).toBuffer();
  return { body, mimeType: "image/webp", width, height, ground: groundFor(data, width, height, opaque) };
}

/** Only empty or white margins go: a coloured tile keeps the space around its mark. */
async function trimMargins(png: Buffer): Promise<Buffer> {
  const [r = 0, g = 0, b = 0, a = 0] = await sharp(png).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
  const empty = a < 16;
  if (!empty && luma(r, g, b) < WHITE_EDGE_LUMA) return png;
  try {
    return await sharp(png)
      .trim({ background: empty ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 255, g: 255, b: 255, alpha: 1 }, threshold: 12 })
      .toBuffer();
  } catch {
    // A picture that is all margin has nothing to trim to.
    return png;
  }
}

/** Counts how vivid a colour is as well as how light: a deep red still shows on a dark page, a navy does not. */
const brightness = (r: number, g: number, b: number) => Math.sqrt(0.299 * r * r + 0.587 * g * g + 0.114 * b * b);

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function groundFor(rgba: Buffer, width: number, height: number, opaque: boolean): CompanyLogoGround {
  const alphaAt = (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : (rgba[(y * width + x) * 4 + 3] ?? 0);
  let outline = 0;
  let dark = 0;
  let light = 0;
  let white = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (alphaAt(x, y) < 128) continue;
      const onEdge = [alphaAt(x - 2, y), alphaAt(x + 2, y), alphaAt(x, y - 2), alphaAt(x, y + 2)].some((next) => next < 32);
      if (!onEdge) continue;
      const at = (y * width + x) * 4;
      const colour = [rgba[at] ?? 0, rgba[at + 1] ?? 0, rgba[at + 2] ?? 0] as const;
      const value = luma(...colour);
      outline += 1;
      if (brightness(...colour) < DARK_BRIGHTNESS) dark += 1;
      if (value > LIGHT_LUMA) light += 1;
      if (value > WHITE_EDGE_LUMA) white += 1;
    }
  }
  if (outline === 0) return "ANY";
  // Its own white background reads as a white block in the dark theme; a plate makes it look meant.
  if (opaque) return white / outline > 0.5 ? "LIGHT" : "ANY";
  if (dark / outline > OUTLINE_SHARE && dark >= light) return "LIGHT";
  if (light / outline > OUTLINE_SHARE) return "DARK";
  return "ANY";
}
