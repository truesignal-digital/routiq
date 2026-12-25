import { useId, useRef, type ReactNode } from "react";
import { Banknote, ChevronRight, CircleCheck, Clock, Package, User, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SettlementPaidBy } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import type { CommandClient } from "@/commands/instance.js";
import { FieldFrame } from "@/components/form/field.js";
import { SearchControl } from "@/components/form/search-field.js";
import { MoneyInput } from "@/components/money-input.js";
import { formatMoney } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { SupplierPicker } from "@/suppliers/SupplierPicker.js";
import { canNamePayer } from "./permissions.js";
import { useSettlementPeople } from "./useOwed.js";
import { cashBalance, type WhoPaidDraft } from "./who-paid.js";

const TILES: readonly { answer: SettlementPaidBy; icon: LucideIcon }[] = [
  { answer: "CASH_DESK", icon: Banknote },
  { answer: "PERSON", icon: User },
  { answer: "NOT_PAID", icon: Clock },
];

const TILE =
  "relative flex min-h-24 cursor-pointer flex-col items-start justify-between gap-2 rounded-lg border bg-background p-3 text-left hover:bg-muted/50";

/** Not a person on the list: whoever is answering. */
const ME = "ME";

/**
 * "Who paid?" once for a repair (#891): four tiles, an icon and two or three
 * words each. Controlled, so the form that asks keeps the answer. `onStore`
 * shows the fourth tile, which leaves for the store's own way to take parts.
 */
export function WhoPaidQuestion({
  value,
  onChange,
  costMinor,
  asksPaidGarage = false,
  onStore,
  client,
}: {
  value: WhoPaidDraft;
  onChange: (value: WhoPaidDraft) => void;
  /** The sum the answer covers; 0 while no amount is typed. */
  costMinor: number;
  /** Also offers the garage that was already paid; a form with its own payee field leaves it out. */
  asksPaidGarage?: boolean | undefined;
  onStore?: (() => void) | undefined;
  client?: CommandClient | undefined;
}) {
  const { t } = useTranslation();
  const id = useId();
  const me = useMeContext();
  const namesPayer = canNamePayer(me?.role);
  const people = useSettlementPeople(namesPayer && value.answer === "PERSON").data;
  const pickerRef = useRef<HTMLButtonElement>(null);
  const payer = people?.people.find((person) => person.personId === value.personId);
  const balance = cashBalance(value, costMinor);
  const frame = (name: string) => ({
    name: `${id}-${name}`,
    id: `${id}-${name}`,
    helpId: `${id}-${name}-help`,
    errorId: `${id}-${name}-error`,
    required: false,
    error: undefined,
  });

  return (
    <section className="flex flex-col gap-3" data-slot="who-paid">
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm font-medium">
          {t("finance.whoPaid.question")}
          <span aria-hidden className="text-destructive">
            *
          </span>
        </legend>
        <div className="grid grid-cols-2 gap-2">
          {TILES.map(({ answer, icon }) => (
            <label
              key={answer}
              className={cn(
                TILE,
                "has-checked:border-foreground has-checked:bg-muted has-checked:ring-1 has-checked:ring-foreground",
                "has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
              )}
            >
              <input
                type="radio"
                className="sr-only"
                name={`${id}-answer`}
                value={answer}
                required
                checked={value.answer === answer}
                onChange={() => onChange({ ...value, answer })}
              />
              <TileWords icon={icon} answer={answer} />
              {value.answer === answer && (
                <CircleCheck className="absolute top-3 right-3 size-5" aria-hidden />
              )}
            </label>
          ))}
          {onStore !== undefined && (
            <button
              type="button"
              onClick={onStore}
              className={cn(TILE, "outline-none focus-visible:ring-3 focus-visible:ring-ring/50")}
            >
              <TileWords icon={Package} answer="STORE" />
              <ChevronRight className="absolute top-3 right-3 size-5 text-muted-foreground" aria-hidden />
            </button>
          )}
        </div>
      </fieldset>

      {value.answer === "CASH_DESK" && (
        <FieldFrame label={t("finance.whoPaid.cashGiven")} frame={frame("cash")}>
          <MoneyInput
            id={frame("cash").id}
            value={value.cashInput ?? ""}
            onValueChange={(cashInput) => onChange({ ...value, cashInput })}
            aria-describedby={`${id}-balance`}
          />
        </FieldFrame>
      )}
      {value.answer === "PERSON" && namesPayer && people !== undefined && people.people.length > 0 && (
        <FieldFrame label={t("finance.whoPaid.person")} frame={frame("person")}>
          <SearchControl
            id={frame("person").id}
            triggerRef={pickerRef}
            options={[
              { value: ME, label: t("finance.whoPaid.me", { name: people.me.name }) },
              ...people.people
                .filter((person) => person.personId !== people.me.personId)
                .map((person) => ({ value: person.personId, label: person.name })),
            ]}
            value={value.personId ?? ME}
            onChange={(next) => onChange({ ...value, personId: next === ME ? undefined : next })}
            onBlur={() => undefined}
            required={false}
            invalid={false}
            describedBy={`${id}-balance`}
          />
        </FieldFrame>
      )}
      <p id={`${id}-balance`} role="status" className="text-sm font-medium tabular-nums empty:hidden">
        {balanceLine()}
      </p>
      {(value.answer === "NOT_PAID" || (asksPaidGarage && value.answer !== undefined)) && (
        <FieldFrame
          label={t(value.answer === "NOT_PAID" ? "finance.whoPaid.payee" : "finance.whoPaid.paidGarage")}
          help={t("finance.whoPaid.payeeHelp")}
          frame={frame("payee")}
        >
          <SupplierPicker
            id={frame("payee").id}
            value={value.supplier?.id}
            onChange={(supplier) => onChange({ ...value, supplier })}
            defaultKind="GARAGE"
            describedBy={frame("payee").helpId}
            client={client}
          />
        </FieldFrame>
      )}
    </section>
  );

  function balanceLine(): ReactNode {
    if (value.answer === "CASH_DESK" && balance !== null) {
      return balance.kind === "EVEN"
        ? t("finance.whoPaid.even")
        : t(balance.kind === "GIVE_BACK" ? "finance.whoPaid.giveBack" : "finance.whoPaid.owedToYou", {
            amount: formatMoney(balance.amountMinor),
          });
    }
    if (value.answer === "PERSON" && costMinor > 0) {
      const amount = formatMoney(costMinor);
      return payer === undefined
        ? t("finance.whoPaid.owedToYou", { amount })
        : t("finance.whoPaid.owedTo", { amount, name: payer.name });
    }
    return null;
  }
}

function TileWords({ icon: Icon, answer }: { icon: LucideIcon; answer: SettlementPaidBy | "STORE" }) {
  const { t } = useTranslation();
  return (
    <>
      <Icon className="size-6" aria-hidden />
      <span className="flex flex-col gap-0.5">
        <span className="font-semibold leading-tight">{t(`finance.whoPaid.tiles.${answer}.label`)}</span>
        <span className="text-xs leading-tight text-muted-foreground">{t(`finance.whoPaid.tiles.${answer}.detail`)}</span>
      </span>
    </>
  );
}
