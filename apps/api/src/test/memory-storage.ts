import type { ObjectStorage } from "../storage/types.js";

/** Files kept in memory, for tests about what happens to a file and not about the store. */
export function memoryStorage(): ObjectStorage & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    presignPut: async (key) => `memory:put:${key}`,
    presignGet: async (key) => `memory:get:${key}`,
    getObject: async (key) => {
      const body = files.get(key);
      return body === undefined ? null : { body };
    },
    putObject: async (key, body) => {
      files.set(key, body);
    },
  };
}
