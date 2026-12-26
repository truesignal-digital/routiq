import type { ImportResponse, QueueableCommandName } from "@routiq/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useActiveSession } from "../auth/store.js";
import type { CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { importQueryOptions, importsKey } from "./useImports.js";

/** Answers that mean this page shows an older version of the import than the server has. */
const OUT_OF_DATE: ReadonlySet<string> = new Set(["VERSION_CONFLICT", "IMPORT_CHANGED", "IMPORT_ALREADY_CONFIRMED", "IMPORT_ROW_SAVED"]);

export interface ImportWrite {
  /** The import as it is after the write; undefined when the server refused it. */
  submit: (name: QueueableCommandName, payload: { importId: string } & Record<string, unknown>) => Promise<ImportResponse | undefined>;
  busy: boolean;
  error: string | undefined;
  clearError: () => void;
}

/** Every write to one open import, and the reads that follow it. */
export function useImportWrite(client: CommandClient, record: ImportResponse): ImportWrite {
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;
  const intents = useRef(new Map<string, CommandIntent<unknown>>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  return {
    busy,
    error,
    clearError: () => setError(undefined),
    submit: async (name, payload) => {
      const intent = intents.current.get(name) ?? createCommandIntent<unknown>(client, name, 1);
      intents.current.set(name, intent);
      setBusy(true);
      setError(undefined);
      try {
        const result = await intent.submit(payload, { expectedVersion: record.rowVersion });
        if (!result.ok) setError(result.code);
        if (result.ok || OUT_OF_DATE.has(result.code)) {
          await queryClient.invalidateQueries({ queryKey: importsKey(slug) });
        }
        return result.ok ? (queryClient.getQueryData(importQueryOptions(slug, record.id).queryKey) ?? record) : undefined;
      } finally {
        setBusy(false);
      }
    },
  };
}
