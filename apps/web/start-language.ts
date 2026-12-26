import type { Plugin } from "vite";
import { LANGUAGE_STORAGE_KEY } from "./src/i18n/language.js";

const MARKER = /^\s*<!-- start-language -->\n/m;
const LANGUAGES = ["fr", "en"] as const;

type Files = Record<(typeof LANGUAGES)[number], string>;

/**
 * Starts the download of this device's language while the app's own files are
 * still arriving; found only by running the app, it would cost one more round
 * trip. `i18n/catalogs.ts` and `tools/metrics/metrics.ts` read the attribute.
 * If a security policy ever forbids inline scripts, the app still opens: it
 * then fetches the language itself, later.
 */
export function startLanguageScript(files: Files): string {
  const run = `(function(s){var l;try{l=localStorage.getItem(${JSON.stringify(LANGUAGE_STORAGE_KEY)})}catch(e){}
var p=document.createElement("link");p.rel="modulepreload";p.crossOrigin="";
p.href=JSON.parse(s.dataset.startLanguages)[l==="en"?"en":"fr"];document.head.appendChild(p)})(document.currentScript)`;
  return `<script data-start-languages='${JSON.stringify(files)}'>${run}</script>`;
}

/** Puts that script where index.html marks its place: before the stylesheet, which an inline script after it would wait for. */
export function startLanguage(): Plugin {
  return {
    name: "routiq-start-language",
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle }) {
        if (!MARKER.test(html)) throw new Error("index.html has lost its <!-- start-language --> line");
        // The dev server has no built files to name.
        if (bundle === undefined) return html.replace(MARKER, "");

        const chunks = new Map(Object.values(bundle).flatMap((file) => (file.type === "chunk" ? [[file.fileName, file] as const] : [])));
        const firstLoad = new Set<string>();
        const visit = (name: string) => {
          if (firstLoad.has(name)) return;
          firstLoad.add(name);
          chunks.get(name)?.imports.forEach(visit);
        };
        for (const chunk of chunks.values()) if (chunk.isEntry) visit(chunk.fileName);

        const address = (language: keyof Files): string => {
          const chunk = [...chunks.values()].find(({ moduleIds }) => moduleIds.some((id) => id.endsWith(`/i18n/locales/${language}.json`)));
          if (chunk === undefined) throw new Error(`the build has no file for ${language}.json`);
          if (firstLoad.has(chunk.fileName)) throw new Error(`${language}.json is in the first load: something imports it statically (use i18n/catalogs.ts)`);
          const late = chunk.imports.filter((name) => !firstLoad.has(name));
          if (late.length > 0) throw new Error(`${chunk.fileName} waits for files the first load does not have: ${late.join(", ")}`);
          return `/${chunk.fileName}`;
        };
        return html.replace(MARKER, () => `    ${startLanguageScript({ fr: address("fr"), en: address("en") })}\n`);
      },
    },
  };
}
