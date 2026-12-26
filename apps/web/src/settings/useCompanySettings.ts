import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CompanyCategoriesResponse, CompanySettingsResponse } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed } from "../lib/list-query.js";

async function read<T>(path: string, holds: (body: T) => boolean, token: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`COMPANY_SETTINGS_${response.status}`);
  const body = (await response.json()) as T;
  if (typeof body !== "object" || body === null || !holds(body)) throw new Error("COMPANY_SETTINGS_SHAPE");
  return body;
}

const settingsKey = (slug: string | undefined) => ["ws", slug, "company-settings"] as const;
const categoriesKey = (slug: string | undefined) => ["ws", slug, "company-categories"] as const;

/** What the company is called, its logo, and the version its next change needs. */
export function useCompanySettings() {
  const session = useActiveSession();
  return useQuery({
    queryKey: settingsKey(session?.workspaceSlug),
    enabled: session !== undefined,
    queryFn: authed((token, signal) =>
      read<CompanySettingsResponse>("/v1/company-settings", (body) => typeof body.version === "number", token, signal),
    ),
  });
}

/** Every category of the company, the inactive ones too. */
export function useCompanyCategories() {
  const session = useActiveSession();
  return useQuery({
    queryKey: categoriesKey(session?.workspaceSlug),
    enabled: session !== undefined,
    queryFn: authed((token, signal) =>
      read<CompanyCategoriesResponse>("/v1/company-settings/categories", (body) => Array.isArray(body.categories), token, signal),
    ),
  });
}

/** After the name, logo or theme changed: this page, and the member read the sidebar draws from. */
export function useRefreshCompanySettings() {
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: settingsKey(slug) }),
      queryClient.invalidateQueries({ queryKey: ["ws", slug, "me"] }),
    ]);
}

/** After a category changed: this list, and the choices every form offers. */
export function useRefreshCategories() {
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: categoriesKey(slug) }),
      queryClient.invalidateQueries({ queryKey: ["ws", slug, "categories"] }),
    ]);
}
