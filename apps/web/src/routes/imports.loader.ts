import { importKindsQueryOptions, importQueryOptions, importsQueryOptions } from "../imports/useImports.js";
import { canManageCompanySettings } from "../settings/permissions.js";
import { ensure, scope, settle, type LoaderArgs } from "./scope.js";

/** The Import page: what can be imported, and what was. */
export async function imports(args: LoaderArgs): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (me === undefined || !canManageCompanySettings(me.role)) return;
  await settle(ensure(client, importKindsQueryOptions(slug)), ensure(client, importsQueryOptions(slug)));
}

/** One import, whichever of its steps opens. */
export async function oneImport(args: LoaderArgs & { params: { importId: string } }): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (me === undefined || !canManageCompanySettings(me.role)) return;
  await settle(ensure(client, importQueryOptions(slug, args.params.importId)));
}
