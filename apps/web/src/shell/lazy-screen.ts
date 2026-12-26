import { createElement, use, type ComponentType, type ReactElement, type ReactNode } from "react";
import { lazyFile } from "./lazy-file.js";

/**
 * A screen whose code is fetched on demand (#480, #488). Replaces TanStack's
 * `lazyRouteComponent`, which kept a failed import forever and reloaded the
 * page on the next render: offline, that reload left the browser's error page
 * in place of the app. `lazy-file.ts` holds how a failed file is fetched again
 * and when the page reloads; on top of it:
 * - A screen opened offline shows its error at once and opens when the
 *   connection returns.
 * - `preload()` (the background fetch, and the router's fetch before a
 *   navigation) never rejects; a failure only records the URL to retry.
 * - Rendering without the code suspends on a fetch. If it fails, the render
 *   throws a `ScreenLoadError` to the route's error boundary, which keeps the
 *   shell and offers Try again. The error stays until `retryFailedScreens()`
 *   (Try again, the next navigation, the connection coming back), so React's
 *   own re-render after an error does not loop on fetches.
 * - When only a new page can load the screen, the error says so
 *   (`needsReload`) and Try again reloads the page.
 */
export class ScreenLoadError extends Error {
  readonly needsReload: boolean;
  constructor(cause: unknown, needsReload = false) {
    super("A screen's code could not be loaded", { cause });
    this.name = "ScreenLoadError";
    this.needsReload = needsReload;
  }
}

export type LazyScreen<Props extends object = object> = ((props: Props) => ReactElement) & { preload: () => Promise<void> };

/** What a component takes; `object` for one that takes nothing. */
type PropsOf<C> = C extends (props: infer Props extends object) => unknown ? Props : object;

const failed = new Set<() => void>();

/** Clears every remembered load failure so the next render fetches again; true if there was one. */
export function retryFailedScreens(): boolean {
  const any = failed.size > 0;
  for (const clear of failed) clear();
  failed.clear();
  return any;
}

export function lazyScreen<M extends Record<K, (props: never) => ReactNode>, K extends keyof M & string>(
  importer: () => Promise<M>,
  exportName: K,
  /** Imports the screen's file under a new URL; tests replace it. */
  importAnew?: (url: string) => Promise<M>,
): LazyScreen<PropsOf<M[K]>> {
  type Props = PropsOf<M[K]>;
  const file = lazyFile(importer, { importAnew });
  const screen = () => file.loaded?.[exportName] as unknown as ComponentType<Props> | undefined;
  let renderFetch: Promise<void> | undefined;
  let error: ScreenLoadError | undefined;

  const preload = () =>
    file.load().then(
      () => undefined,
      () => undefined,
    );

  const fetchForRender = (): Promise<void> => {
    renderFetch ??= file
      .load()
      .then(
        () => undefined,
        async (cause: unknown) => {
          const { needsReload } = await file.explain();
          error = new ScreenLoadError(cause, needsReload);
          failed.add(() => {
            error = undefined;
          });
        },
      )
      .finally(() => {
        renderFetch = undefined;
      });
    return renderFetch;
  };

  function Lazy(props: Props): ReactElement {
    const ready = screen();
    if (ready !== undefined) return createElement(ready, props);
    if (error !== undefined) throw error;
    use(fetchForRender());
    // The fetch settled during this render: show the screen, or the error.
    const arrived = screen();
    if (arrived !== undefined) return createElement(arrived, props);
    throw error ?? new ScreenLoadError(undefined);
  }
  Lazy.preload = preload;
  return Lazy;
}
