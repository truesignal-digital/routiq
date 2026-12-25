import { useState, type ReactNode } from "react";
import { Mail, Pencil, Phone } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SupplierListItem } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { FormDialogHeader, RecordSheet } from "@/components/command-form.js";
import { Fact } from "@/components/record-page.js";
import { StatusBadge } from "@/components/status-badge.js";
import { Button } from "@/components/ui/button";
import type { CommandClient } from "../commands/instance.js";
import { localizedLabel } from "../lib/format.js";
import { EditSupplierForm } from "./SupplierForms.js";

export function SupplierStatusBadge({ active }: { active: boolean }) {
  const { t } = useTranslation();
  return <StatusBadge tone={active ? "success" : "neutral"}>{t(active ? "suppliers.active" : "suppliers.inactive")}</StatusBadge>;
}

/** Digits and a leading +, as a phone dials it: "677 00 11 22" → 677001122. */
const dialled = (phone: string) => phone.replace(/(?!^\+)\D/g, "");

/** One supplier in the side panel: what it sells, who to ask for, where to find it. */
export function SupplierPanel({
  supplier,
  canEdit,
  client,
  onClose,
}: {
  supplier: SupplierListItem;
  /** role-config: Direction, Administrateur and Finance. */
  canEdit: boolean;
  client?: CommandClient | undefined;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const [editing, setEditing] = useState(false);
  const facts: { key: string; value: ReactNode; wide?: boolean }[] = [
    { key: "contactName", value: supplier.contactName },
    { key: "town", value: supplier.town },
    { key: "address", value: supplier.address, wide: true },
    { key: "locationNote", value: supplier.locationNote, wide: true },
  ];
  const known = facts.filter(({ value }) => value !== null);
  const reachable = supplier.phone !== null || supplier.email !== null;

  return (
    <RecordSheet onClose={onClose}>
      <FormDialogHeader title={supplier.displayName} />
      <div data-slot="supplier-panel" className="flex flex-col gap-5 p-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
          <SupplierStatusBadge active={supplier.active} />
          <span>{localizedLabel(supplier.type, i18n.language)}</span>
        </div>

        {reachable && (
          <div className="flex flex-col gap-2">
            {supplier.phone !== null && (
              <ContactLink
                href={`tel:${dialled(supplier.phone)}`}
                icon={<Phone className="size-4 shrink-0" aria-hidden />}
                action={t("suppliers.panel.call")}
                value={supplier.phone}
              />
            )}
            {supplier.email !== null && (
              <ContactLink
                href={`mailto:${supplier.email}`}
                icon={<Mail className="size-4 shrink-0" aria-hidden />}
                action={t("suppliers.panel.write")}
                value={supplier.email}
              />
            )}
          </div>
        )}

        {known.length > 0 && (
          <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
            {known.map(({ key, value, wide }) => (
              <Fact key={key} label={t(`suppliers.fields.${key}`)} value={value} wide={wide ?? false} />
            ))}
          </dl>
        )}

        {!reachable && known.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("suppliers.panel.noContact")}</p>
        )}

        {canEdit && (
          <Button type="button" variant="outline" className="self-start" onClick={() => setEditing(true)}>
            <Pencil className="size-4" aria-hidden />
            {label("update-supplier")}
          </Button>
        )}
      </div>
      {editing && <EditSupplierForm supplier={supplier} client={client} onDismiss={() => setEditing(false)} />}
    </RecordSheet>
  );
}

function ContactLink({ href, icon, action, value }: { href: string; icon: ReactNode; action: string; value: string }) {
  return (
    <a
      href={href}
      className="flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring"
    >
      {icon}
      <span className="font-medium">{action}</span>
      <span className="ml-auto min-w-0 text-right break-words text-muted-foreground tabular-nums">{value}</span>
    </a>
  );
}
