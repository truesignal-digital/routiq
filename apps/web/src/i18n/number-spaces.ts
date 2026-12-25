import type { PostProcessorModule } from "i18next";
import { formatCount } from "../lib/format.js";

/**
 * Messages write their numbers in the reader's language, which in English
 * groups them with commas ("186,112 km") beside money grouped with spaces.
 * This gives a message's own numbers the spaces of `formatMoney`; other text in
 * it, such as a name, is left alone.
 */
export const numberSpaces: PostProcessorModule = {
  type: "postProcessor",
  name: "numberSpaces",
  process(message: string, _key: unknown, values: Record<string, unknown>) {
    return (
      Object.values(values)
        .filter((value): value is number => typeof value === "number" && Math.abs(value) >= 1000)
        // The longest first, so that 1,234 is not taken out of 1,234,567.
        .sort((a, b) => Math.abs(b) - Math.abs(a))
        .reduce((said, value) => {
          const spaced = formatCount(Math.trunc(Math.abs(value)));
          return said.replaceAll(spaced.replaceAll("\u00a0", ","), spaced);
        }, message)
    );
  },
};
