/** Linear sRGB, clipped to what a screen shows. */
export type Rgb = readonly [number, number, number];

export interface Colour {
  rgb: Rgb;
  alpha: number;
}

const clip = (value: number) => Math.min(1, Math.max(0, value));
const encode = (value: number) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const decode = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

function oklchToRgb(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    clip(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    clip(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    clip(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  ];
}

const OKLCH = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+)(%?))?\)$/;

/** Reads the one form styles.css writes its tokens in. */
export function parseOklch(value: string): Colour {
  const [, l, c, h, alpha, percent] = OKLCH.exec(value) ?? [];
  if (l === undefined || c === undefined || h === undefined) throw new Error(`not an oklch token: ${value}`);
  return {
    rgb: oklchToRgb(Number(l), Number(c), Number(h)),
    alpha: alpha === undefined ? 1 : Number(alpha) / (percent === "%" ? 100 : 1),
  };
}

/** What the eye sees of a see-through colour on a solid one, mixed as a browser does. */
export const over = (top: Rgb, alpha: number, under: Rgb): Rgb => {
  const mix = (i: 0 | 1 | 2) => decode(encode(top[i]) * alpha + encode(under[i]) * (1 - alpha));
  return [mix(0), mix(1), mix(2)];
};

const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** WCAG 2 contrast ratio. */
export function contrast(one: Rgb, two: Rgb): number {
  const a = luminance(one);
  const b = luminance(two);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export const toHex = (rgb: Rgb) =>
  `#${rgb.map((value) => Math.round(encode(value) * 255).toString(16).padStart(2, "0")).join("")}`;

/** Machado, Oliveira and Fernandes 2009, full severity, on linear sRGB. */
export const SIGHTS = {
  usual: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
} as const;

export type Sight = keyof typeof SIGHTS;

function labOf([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** How far apart two colours look, as OKLab distance times 100; about 2 is the least a person can tell. */
export function difference(one: Rgb, two: Rgb, sight: Sight = "usual"): number {
  const seen = ([r, g, b]: Rgb): Rgb => {
    const [x, y, z] = SIGHTS[sight];
    const row = (m: readonly [number, number, number]) => clip(m[0] * r + m[1] * g + m[2] * b);
    return labOf([row(x), row(y), row(z)]);
  };
  const a = seen(one);
  const b = seen(two);
  return 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
