import { useId, useState } from "react";
import type { ConsoleChange, ConsoleWorkspace } from "@routiq/contracts/console";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { formatDate, formatTime } from "../lib/format";
import { lockText, type ConsoleModule } from "./labels";
import { Section } from "./parts";
import { workspaceKey } from "./queries";
import { Switch } from "./Switch";
import { SwitchDialog, type Ask } from "./SwitchDialog";

/** A switch the server accepted. The page says it is recorded only once it has read it back. */
type Accepted = Ask & { commandId: string };

export function ModuleSwitches({ company, changes }: { company: ConsoleWorkspace; changes: ConsoleChange[] }) {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<Ask & { turn: number }>();
  const [open, setOpen] = useState(false);
  const [accepted, setAccepted] = useState<Accepted>();
  return (
    <Section title={t("company.modules.title")} lead={t("company.modules.lead")}>
      <ul className="divide-y">
        {company.modules.map((module) => (
          <Module
            key={module.code}
            slug={company.slug}
            module={module}
            accepted={accepted?.code === module.code ? accepted : undefined}
            change={changes.find(({ commandId }) => commandId === accepted?.commandId)}
            onAsk={() => {
              setAsk((before) => ({ code: module.code, enabled: !module.enabled, turn: (before?.turn ?? 0) + 1 }));
              setOpen(true);
            }}
          />
        ))}
      </ul>
      {ask !== undefined && (
        <SwitchDialog
          key={ask.turn}
          company={company}
          ask={ask}
          open={open}
          onClose={() => setOpen(false)}
          onAccepted={(commandId) => {
            setAccepted({ code: ask.code, enabled: ask.enabled, commandId });
            setOpen(false);
          }}
        />
      )}
    </Section>
  );
}

function Module({
  slug,
  module,
  accepted,
  change,
  onAsk,
}: {
  slug: string;
  module: ConsoleModule;
  accepted: Accepted | undefined;
  change: ConsoleChange | undefined;
  onAsk: () => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [name, about] = [`${id}-name`, `${id}-about`];
  const alwaysOn = module.lock?.code === "MODULE_ALWAYS_ON";
  const readBack = accepted !== undefined && module.enabled === accepted.enabled ? change : undefined;
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <p id={name} className="font-medium">
            {t(`modules.${module.code}.name`)}
          </p>
          <div id={about} className="text-muted-foreground">
            <p>{t(`modules.${module.code}.about`)}</p>
            {module.lock !== null && !alwaysOn && (
              <p className="mt-1 flex items-start gap-1.5 text-foreground">
                <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                {lockText(t, module.lock, i18n.language)}
              </p>
            )}
          </div>
        </div>
        {module.lock !== null && alwaysOn ? (
          <p className="flex shrink-0 items-center gap-1.5">
            <Lock aria-hidden className="size-3.5" />
            {lockText(t, module.lock, i18n.language)}
          </p>
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            <span aria-hidden className="text-right">
              {module.enabled ? t("company.modules.on") : t("company.modules.off")}
            </span>
            <Switch
              on={module.enabled}
              held={module.lock !== null}
              labelledBy={name}
              describedBy={about}
              onAsk={onAsk}
            />
          </div>
        )}
      </div>
      <div role="status">
        {accepted !== undefined && (
          <p className="mt-2 rounded-lg bg-muted px-3 py-2">
            {readBack === undefined
              ? t("company.modules.notReadBack")
              : t(readBack.change.enabled ? "company.modules.recordedOn" : "company.modules.recordedOff", {
                  by: readBack.by ?? t("company.changes.commandLine"),
                  date: formatDate(readBack.occurredAt, i18n.language),
                  time: formatTime(readBack.occurredAt, i18n.language),
                })}
          </p>
        )}
      </div>
      {accepted !== undefined && readBack === undefined && <ReadAgain slug={slug} />}
    </li>
  );
}

function ReadAgain({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const reading = useIsFetching({ queryKey: workspaceKey(slug) }) > 0;
  return (
    <Button
      type="button"
      variant="outline"
      className="mt-2"
      disabled={reading}
      onClick={() => void client.refetchQueries({ queryKey: workspaceKey(slug) })}
    >
      {reading ? t("common.loading") : t("company.modules.readAgain")}
    </Button>
  );
}
