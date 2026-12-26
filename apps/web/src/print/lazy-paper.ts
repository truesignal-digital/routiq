import { lazyFile } from "../shell/lazy-file.js";

const files: (() => Promise<unknown>)[] = [];

/**
 * The code of a paper, fetched when someone prints or in the background after
 * sign-in. One per file, in its module's `papers.ts`: the browser never fetches
 * a file again that failed once, and only `lazyFile` knows a way around that.
 */
export function lazyPaper<M>(importer: () => Promise<M>, importAnew?: (url: string) => Promise<M>): () => Promise<M> {
  const { load } = lazyFile(importer, { importAnew });
  files.push(load);
  return load;
}

/** Every paper known so far; a module's own are known once its screens are. */
export const paperFiles = (): readonly (() => Promise<unknown>)[] => files;
