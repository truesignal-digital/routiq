import { useId, useRef, useState, type FormEvent } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import type { AssetLookup } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { useActiveSession } from "@/auth/store.js";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authed } from "@/lib/list-query.js";
import { cn } from "@/lib/utils";
import { fetchAssetLookup } from "./api.js";

/**
 * Opens the vehicle whose code or plate is typed, for when its QR code does not
 * scan (#768). It asks the server for that exact vehicle in every branch the
 * member reaches, as a scan does, whatever the list below is filtered to.
 */
export function OpenByNumber({ className }: { className?: string }) {
  const { t } = useTranslation();
  const inputId = useId();
  const answerId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState<string>();
  const session = useActiveSession();
  const query = useQuery(assetLookupQueryOptions(session?.workspaceSlug, asked));
  const vehicles = query.data?.vehicles;
  const number = typed.trim();

  const open = (event: FormEvent) => {
    event.preventDefault();
    if (number === "") input.current?.focus();
    else if (number === asked) void query.refetch();
    else setAsked(number);
  };

  const [only, ...others] = vehicles ?? [];
  const notFound = vehicles?.length === 0 && !query.isFetching;
  if (only !== undefined && others.length === 0) {
    return <Navigate to="/assets/$assetId" params={{ assetId: only.id }} />;
  }

  return (
    <form onSubmit={open} className={cn("max-w-md space-y-2", className)}>
      <Label htmlFor={inputId}>{t("assets.lookup.label")}</Label>
      <div className="flex gap-2">
        <Input
          ref={input}
          id={inputId}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setAsked(undefined);
          }}
          placeholder={t("assets.lookup.example")}
          className="desktop:h-8"
          maxLength={40}
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          aria-describedby={answerId}
          aria-invalid={notFound || undefined}
        />
        <Button type="submit" variant="outline" size="desktop-sm">
          {t("assets.lookup.open")}
        </Button>
      </div>
      <div id={answerId} role="status" className="text-sm">
        {query.isFetching ? (
          <p className="text-muted-foreground">{t("assets.lookup.searching")}</p>
        ) : query.isError ? (
          <p className="text-destructive">{t("assets.lookup.error")}</p>
        ) : vehicles === undefined || asked === undefined ? null : notFound ? (
          <p className="text-destructive">{t("assets.lookup.notFound", { number: asked })}</p>
        ) : (
          <>
            <p>{t("assets.lookup.several", { number: asked })}</p>
            <ul className="mt-2 flex flex-wrap gap-2">
              {vehicles.map((vehicle) => (
                <li key={vehicle.id}>
                  <Link
                    to="/assets/$assetId"
                    params={{ assetId: vehicle.id }}
                    className={cn(buttonVariants({ variant: "outline" }))}
                  >
                    {[vehicle.assetCode, vehicle.registrationNumber].filter((name) => name !== null).join(" · ")}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </form>
  );
}

function assetLookupQueryOptions(workspaceSlug: string | undefined, number: string | undefined) {
  return queryOptions<AssetLookup>({
    queryKey: ["ws", workspaceSlug, "assets", "lookup", number],
    enabled: workspaceSlug !== undefined && number !== undefined,
    queryFn: authed((token, signal) => fetchAssetLookup(token, number ?? "", signal)),
  });
}
