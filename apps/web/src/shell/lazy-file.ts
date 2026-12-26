/**
 * A code file fetched on demand: a screen (`lazy-screen.ts`) or the words of a
 * language (`i18n/catalogs.ts`).
 *
 * The browser keeps a failed module file failed for the life of the page (the
 * module map caches the failure; a second `import()` of the same URL never
 * reaches the network). So a file that failed is fetched again under a new URL
 * (`…/X.js?retry=…`), which the browser treats as a new module. Offline
 * nothing is fetched under the file's own URL, so nothing is spoiled; a file
 * whose address is known up front is tried even then, because the browser may
 * already hold it and a failure can be retried whatever the error says.
 */
export interface LazyFile<M> {
  /** The module, once it has arrived. */
  readonly loaded: M | undefined;
  /** Fetches it, or joins the fetch under way. Rejects when it does not arrive. */
  load: () => Promise<M>;
  /**
   * Why a `load` failed, asked of the server. When a deploy replaced the files,
   * reloads the page (once per new entry file) and never settles; `beforeReload`
   * runs first. `needsReload` means only a new page can load the file: under a
   * new URL it failed too while the server hands it out, so a file it imports
   * is the one left failed.
   */
  explain: (beforeReload?: () => void) => Promise<{ needsReload: boolean }>;
}

const RELOADED_FOR = "routiq-reloaded-for-entry";

/** Whether the server answers, and the entry script its index.html names when that differs from this page's. */
async function probeServer(): Promise<{ reachable: boolean; newerEntry?: string }> {
  const entry = (doc: Document) => doc.querySelector('script[type="module"][src]')?.getAttribute("src") ?? undefined;
  try {
    const response = await fetch("/", { cache: "no-store" });
    if (!response.ok) return { reachable: false };
    const current = entry(document);
    const deployed = entry(new DOMParser().parseFromString(await response.text(), "text/html"));
    return current !== undefined && deployed !== undefined && deployed !== current ? { reachable: true, newerEntry: deployed } : { reachable: true };
  } catch {
    return { reachable: false };
  }
}

/** Reloads once for this deployed entry; false when it already did, or storage is unavailable. */
function reloadOnceFor(entry: string, beforeReload: (() => void) | undefined): boolean {
  try {
    if (sessionStorage.getItem(RELOADED_FOR) === entry) return false;
    sessionStorage.setItem(RELOADED_FOR, entry);
  } catch {
    return false;
  }
  beforeReload?.();
  window.location.reload();
  return true;
}

/** Whether the server hands out this file now; if not, a new page would fail on it too. */
async function serves(file: string): Promise<boolean> {
  try {
    return (await fetch(file, { method: "HEAD", cache: "no-store" })).ok;
  } catch {
    return false;
  }
}

/** The file a failed `import()` names (Chrome and Firefox put it in the message). */
const failedFile = (error: unknown) => (error instanceof Error ? /\bhttps?:\/\/\S+?\.[cm]?[jt]sx?\b/.exec(error.message)?.[0] : undefined);

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

export function lazyFile<M>(
  importer: () => Promise<M>,
  {
    importAnew = (url) => import(/* @vite-ignore */ url) as Promise<M>,
    address,
  }: {
    /** Imports the file under a new URL; tests replace it. */
    importAnew?: ((url: string) => Promise<M>) | undefined;
    /** The file's URL when the page knows it. Safari's import error does not name the file. */
    address?: () => string | undefined;
  } = {},
): LazyFile<M> {
  let loaded: M | undefined;
  let fetching: Promise<M> | undefined;
  /** The file's own URL, once an import of it has failed. */
  let spoiled: string | undefined;
  /** A fetch under a new URL failed too: something the file imports is spoiled. */
  let retriedAndFailed = false;

  return {
    get loaded() {
      return loaded;
    },
    load() {
      if (loaded !== undefined) return Promise.resolve(loaded);
      if (fetching !== undefined) return fetching;
      if (offline() && address?.() === undefined) return Promise.reject(new TypeError("offline"));
      const retrying = spoiled !== undefined;
      const attempt = spoiled !== undefined ? importAnew(`${spoiled}?retry=${Date.now()}`) : importer();
      fetching = attempt
        .then((module) => {
          loaded = module;
          return module;
        })
        .catch((cause: unknown) => {
          spoiled ??= address?.() ?? failedFile(cause);
          if (retrying || spoiled === undefined) retriedAndFailed = true;
          throw cause;
        })
        .finally(() => {
          fetching = undefined;
        });
      return fetching;
    },
    async explain(beforeReload) {
      if (offline()) return { needsReload: false };
      const server = await probeServer();
      // Stay pending while the page reloads.
      if (server.newerEntry !== undefined && reloadOnceFor(server.newerEntry, beforeReload)) return new Promise(() => undefined);
      return { needsReload: server.reachable && retriedAndFailed && (spoiled === undefined || (await serves(spoiled))) };
    },
  };
}
