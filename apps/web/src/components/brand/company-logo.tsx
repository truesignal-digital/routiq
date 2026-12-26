import { queryOptions, useQuery } from "@tanstack/react-query";
import type { CompanyLogo } from "@routiq/contracts";
import { useActiveSession } from "@/auth/store.js";
import { authed } from "@/lib/list-query.js";
import { cn } from "@/lib/utils";

/** Bytes behind the bearer, so an `<img src>` cannot ask for them: read here, held as a data URL. */
async function fetchLogo(token: string, artifactId: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`/v1/company-logo/${artifactId}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`COMPANY_LOGO_${response.status}`);
  return dataUrl(await response.blob());
}

export function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("READ_FAILED"));
    reader.readAsDataURL(blob);
  });
}

/** A logo never changes under its id, and signing out empties the cache it is kept in. */
export function companyLogoQueryOptions(workspaceSlug: string | undefined, artifactId: string) {
  return queryOptions({
    queryKey: ["ws", workspaceSlug, "company-logo", artifactId],
    enabled: workspaceSlug !== undefined,
    staleTime: Infinity,
    gcTime: Infinity,
    queryFn: authed((token, signal) => fetchLogo(token, artifactId, signal)),
  });
}

function useLogoSource(artifactId: string) {
  const session = useActiveSession();
  return useQuery(companyLogoQueryOptions(session?.workspaceSlug, artifactId));
}

export interface LogoBox {
  width: number;
  height: number;
}

/** The picture's place inside `max`, known before it arrives and never larger than the file. */
export function logoBox(logo: Pick<CompanyLogo, "width" | "height">, max: LogoBox): LogoBox {
  const scale = Math.min(1, max.width / logo.width, max.height / logo.height);
  return { width: Math.round(logo.width * scale), height: Math.round(logo.height * scale) };
}

const PLATE: Readonly<Record<CompanyLogo["ground"], string>> = {
  ANY: "",
  LIGHT: "rounded-md p-1 dark:bg-(--foreground)",
  DARK: "rounded-md bg-(--foreground) p-1 dark:bg-transparent",
};
const PLATE_PADDING = 4;

/**
 * The company's logo at its own shape. Its box stands while the picture loads,
 * so nothing moves when it comes; a picture that cannot be read leaves the
 * company's initial, never a broken image.
 */
export function CompanyLogoImage({
  logo,
  name,
  max,
  named = true,
}: {
  logo: CompanyLogo;
  name: string;
  max: LogoBox;
  /** Off where the company's name is written beside it. */
  named?: boolean;
}) {
  const source = useLogoSource(logo.artifactId);
  if (source.isError) return <CompanyInitial name={name} size={Math.min(max.height, max.width)} named={named} />;
  const inset = logo.ground === "ANY" ? 0 : 2 * PLATE_PADDING;
  const box = logoBox(logo, { width: max.width - inset, height: max.height - inset });
  return (
    <span data-slot="company-logo" className={cn("inline-flex shrink-0", PLATE[logo.ground])}>
      {source.data === undefined ? (
        <span style={box} {...(named ? { role: "img", "aria-label": name } : { "aria-hidden": true })} />
      ) : (
        <img src={source.data} alt={named ? name : ""} width={box.width} height={box.height} style={box} />
      )}
    </span>
  );
}

/** The company's first letter, where its logo has no room or cannot be read. */
export function CompanyInitial({ name, size, named = true }: { name: string; size: number; named?: boolean }) {
  return (
    <span
      data-slot="company-initial"
      style={{ width: size, height: size }}
      className="inline-flex shrink-0 items-center justify-center rounded-md bg-sidebar-accent text-sm font-semibold text-sidebar-accent-foreground"
      {...(named ? { role: "img", "aria-label": name } : { "aria-hidden": true })}
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}
