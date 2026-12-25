import { presetVocabularyFor, type ActivityDetail, type MoneyReadScope } from "@routiq/contracts";
import { contributes } from "@/modules/manifest.js";
import { foldTripEntries } from "@/finance/EntryCancellation.js";
import { formatCount, formatDate, formatDateTime, formatMoney, localizedLabel, profitOrLoss } from "@/lib/format.js";
import { sentences, type Paper, type PaperBlock, type PaperColumn, type PaperContext, type PaperFact, type PaperTotal } from "@/print/paper.js";
import { anyCounted, postedNetMinor, WAITING_LABEL, waitingMinor } from "./detail/ActivityMoney.js";
import { postedTotals, tripReadings } from "./detail/TripPage.js";

/** The trip's money as the page that prints it shows it. */
export interface TripPaperMoney {
  /** Null when the reader sees no money on trips. */
  entries: NonNullable<ActivityDetail["financialEntries"]> | null;
  totals: boolean;
  scope: MoneyReadScope | undefined;
}

type Reading = NonNullable<ReturnType<typeof tripReadings>["start"]>;

/** The sheet the driver leaves with: what is known is printed, the rest is written on the road. */
export function tripPaper(trip: ActivityDetail, money: TripPaperMoney, context: PaperContext): Paper {
  const { t, locale } = context;
  const when = (value: string | null | undefined) => formatDateTime(value, locale, "short") || null;
  const { start, end } = tripReadings(trip);
  const km = (reading: Reading | undefined) =>
    reading === undefined
      ? null
      : t("activities.detail.readingValue", {
          value: reading.value,
          unit: t(`activities.detail.readings.units.${reading.readingType}`),
        });
  const trailers = trip.segments.filter((segment) => segment.role === "TRAILER").map((segment) => segment.assetCode);
  const vehicles = trip.segments.filter((segment) => segment.role !== "TRAILER").map((segment) => segment.assetCode);
  const driver =
    trip.crew.find((member) => member.role === "DRIVER")?.displayName ?? trip.plannedDriver?.displayName ?? null;
  const others = trip.crew
    .filter((member) => member.displayName !== driver)
    .map((member) => `${member.displayName} (${t(`activities.crewRoles.${member.role}`)})`);
  const leaves = trip.startedAt === null ? trip.plannedStartAt : trip.startedAt;
  const price = (label: string, minor: number | null | undefined): PaperFact[] =>
    minor == null ? [] : [{ label, value: formatMoney(minor, { currency: trip.priceCurrency ?? undefined, locale }) }];
  const planned = trip.status === "PLANNED";
  const running = planned || trip.status === "OPEN";

  return {
    title: t("activities.sheetTitle"),
    number: trip.activityNumber,
    date: { label: t("date"), value: formatDate(leaves, locale) || null },
    branch: context.branchName({ id: trip.branchId, code: trip.branchCode }),
    notice: tripNotice(trip, context),
    blocks: [
      {
        kind: "facts",
        title: t("activities.detail.sections.truckAndCrew"),
        facts: [
          { label: t("activities.detail.truck"), value: vehicles.join(", ") || trip.plannedAsset?.assetCode },
          { label: t("trip.trailer"), value: trailers.join(", ") },
          { label: t("trip.driver"), value: driver },
          { label: t("trip.crew"), value: others.join(", ") },
          ...(planned
            ? [
                { label: t("trip.plannedDeparture"), value: when(trip.plannedStartAt) },
                { label: t("trip.plannedArrival"), value: when(trip.plannedEndAt) },
              ]
            : []),
          { label: t("trip.departure"), value: when(trip.startedAt) },
          { label: t("trip.arrival"), value: when(trip.endedAt) },
          { label: t("activities.detail.startKm"), value: km(start) },
          { label: t("activities.detail.endKm"), value: km(end) },
          ...(trip.distanceKm == null
            ? []
            : [{ label: t("activities.detail.overview.distance"), value: t("activities.detail.km", { count: trip.distanceKm }) }]),
        ],
      },
      {
        kind: "facts",
        title: t("activities.detail.sections.job"),
        facts: [
          { label: t("activities.detail.type"), value: localizedLabel(trip.activityType, locale) },
          { label: t("activities.detail.customer"), value: trip.customerName },
          { label: t("activities.detail.clientReferenceLabel"), value: trip.clientReference },
          ...price(t("trip.agreedPrice"), trip.agreedPriceMinor),
          ...price(t("trip.toCollect"), trip.amountToCollectMinor),
          ...routeFact(trip, context),
        ],
      },
      legsBlock(trip, running, context),
      ...moneyBlock(trip, money, running, context),
      { kind: "text", title: t("trip.remarks"), text: trip.description, lines: 2 },
    ],
    signatures: tripSignatures(context, driver),
  };
}

function tripSignatures({ t }: PaperContext, driver: string | null): Paper["signatures"] {
  return [
    { label: t("trip.driver"), name: driver },
    { label: t("signatures.checkedDeparture") },
    { label: t("signatures.checkedReturn") },
  ];
}

function routeFact(trip: ActivityDetail, { t }: PaperContext): PaperFact[] {
  const from = trip.originName ?? trip.plannedOriginName;
  const to = trip.destinationName ?? trip.plannedDestinationName;
  if (from == null || to == null) return [];
  return [{ label: t("activities.detail.route"), value: t("activities.detail.routeValue", { from, to }), wide: true }];
}

const legColumns = (passengers: boolean, { t }: PaperContext): PaperColumn[] => [
  { label: t("line"), units: 1 },
  { label: t("activities.record.legs.originLabel"), units: 2 },
  { label: t("activities.record.legs.destinationLabel"), units: 2 },
  { label: t("activities.detail.legsTable.departed"), units: 2 },
  { label: t("activities.detail.legsTable.arrived"), units: 2 },
  passengers
    ? { label: t("activities.detail.legsTable.passengers"), units: 2, numeric: true }
    : { label: t("activities.detail.legsTable.load"), units: 2 },
  { label: t("trip.km"), units: 1, numeric: true },
];

function legsBlock(trip: ActivityDetail, running: boolean, context: PaperContext): PaperBlock {
  const { t, locale } = context;
  const when = (value: string | null) => formatDateTime(value, locale, "short") || null;
  const passengers = trip.templateCode === "PASSENGER_TRANSPORT";
  return {
    kind: "table",
    title: t("activities.detail.legs"),
    columns: legColumns(passengers, context),
    rows: trip.legs.map((leg) => [
      String(leg.legNo),
      leg.originName,
      leg.destinationName,
      when(leg.departedAt),
      when(leg.arrivedAt),
      passengers
        ? leg.passengerCount === null
          ? null
          : formatCount(leg.passengerCount)
        : leg.loadState === null
          ? null
          : t(`activities.record.legs.loadStates.${leg.loadState}`),
      leg.distanceKm === null ? null : formatCount(leg.distanceKm),
    ]),
    blankRows: trip.legs.length === 0 ? 3 : running ? 1 : 0,
  };
}

function moneyBlock(trip: ActivityDetail, money: TripPaperMoney, running: boolean, context: PaperContext): PaperBlock[] {
  const { t, locale, me } = context;
  const handWritten = running && contributes("fields", "trip.money", me.enabledModules) ? [expensesByHand(3, context)] : [];
  if (money.entries === null || money.entries.length === 0) return handWritten;
  const entries = money.entries;
  const amount = (minor: number) => formatMoney(minor, { locale });
  const posted = postedTotals(entries);
  const waiting = waitingMinor(entries);
  const result = profitOrLoss(postedNetMinor(entries), { locale });
  const totals: PaperTotal[] = !money.totals
    ? []
    : [
        ...(anyCounted(entries)
          ? [
              { label: t("activities.detail.moneyBox.revenue"), value: amount(posted.revenue) },
              { label: t("activities.detail.moneyBox.expenses"), value: amount(posted.expenses) },
              { label: result.label, value: result.amount, strong: true },
            ]
          : []),
        ...(["revenue", "expenses"] as const)
          .filter((side) => waiting[side] !== 0)
          .map((side) => ({ label: t(WAITING_LABEL[side]), value: amount(waiting[side]) })),
      ];
  const part =
    money.scope === "OWN_ENTRIES"
      ? t("activities.detail.moneySummary.ownOnly")
      : money.scope === "BRANCH_ENTRIES"
        ? t("activities.detail.moneySummary.branchOnly")
        : undefined;
  return [
    {
      kind: "table",
      title: t(money.scope === "OWN_ENTRIES" ? "activities.detail.moneyCosts" : "activities.detail.money"),
      columns: [
        { label: t("line"), units: 2 },
        { label: t("money.for"), units: 5 },
        { label: t("finance.entries.detail.kind"), units: 2 },
        { label: t("finance.entries.detail.amount"), units: 3, numeric: true },
      ],
      rows: foldTripEntries(entries).map((entry) => {
        const cancelled = entry.cancelledBy?.folded === true;
        const refused = entry.status === "REJECTED";
        return [
          entry.entryNumber,
          {
            text: localizedLabel({ labelFr: entry.categoryLabelFr, labelEn: entry.categoryLabelEn }, locale),
            under: refused
              ? t("work.costRejected")
              : cancelled
                ? t("work.costCancelled")
                : entry.status === "SUBMITTED"
                  ? t("work.costWaiting")
                  : undefined,
          },
          t(entry.direction === "REVENUE" ? "activities.record.entries.revenue" : "activities.record.entries.expense"),
          {
            text: formatMoney(entry.amountMinor, { locale, sign: { context: "ledger", direction: entry.direction } }),
            struck: cancelled || refused,
          },
        ];
      }),
      totals,
      note: part,
    },
    ...handWritten,
  ];
}

const expensesByHand = (rows: number, { t }: PaperContext): PaperBlock => ({
  kind: "table",
  title: t("trip.expenses"),
  columns: [
    { label: t("date"), units: 2 },
    { label: t("trip.whatFor"), units: 3 },
    { label: t("trip.paidTo"), units: 2 },
    { label: t("trip.receipt"), units: 2 },
    { label: t("finance.entries.detail.amount"), units: 3, numeric: true },
  ],
  rows: [],
  blankRows: rows,
});

function tripNotice(trip: ActivityDetail, { t, locale }: PaperContext): Paper["notice"] {
  if (trip.status !== "CANCELLED") return undefined;
  const { cancellation } = trip;
  return {
    title: t("notice.tripCancelled", { status: t("activities.status.CANCELLED") }),
    detail: sentences(
      cancellation?.at != null && `${t("onDate")} ${formatDate(cancellation.at, locale)}.`,
      cancellation?.note != null && t("reason", { reason: cancellation.note }),
    ),
  };
}

/** The same sheet with nothing filled in, for a vehicle that leaves before anyone has opened the app. */
export function blankTripPaper(context: PaperContext): Paper {
  const { t, me, currentBranch } = context;
  const passengers = presetVocabularyFor(me.enabledPresets) === "PASSENGER_TRANSPORT";
  return {
    title: t("activities.sheetTitle"),
    number: null,
    date: { label: t("date"), value: null },
    branch: currentBranch?.name ?? null,
    blocks: [
      {
        kind: "facts",
        title: t("activities.detail.sections.truckAndCrew"),
        facts: [
          { label: t("activities.detail.truck") },
          { label: t("trip.trailer") },
          { label: t("trip.driver") },
          { label: t("trip.crew") },
          { label: t("trip.departure") },
          { label: t("trip.arrival") },
          { label: t("activities.detail.startKm") },
          { label: t("activities.detail.endKm") },
        ],
      },
      {
        kind: "facts",
        title: t("activities.detail.sections.job"),
        facts: [
          { label: t("activities.detail.customer") },
          { label: t("activities.detail.clientReferenceLabel") },
          ...(passengers
            ? [
                { label: t("activities.record.journey.seatsAvailableLabel") },
                { label: t("activities.record.journey.seatsSoldLabel") },
              ]
            : [
                { label: t("activities.record.haulage.cargoDescriptionLabel") },
                { label: t("activities.record.haulage.cargoWeightLabel") },
              ]),
        ],
      },
      {
        kind: "table",
        title: t("activities.detail.legs"),
        columns: legColumns(passengers, context),
        rows: [],
        blankRows: 4,
      },
      ...(contributes("fields", "trip.money", me.enabledModules) ? [expensesByHand(5, context)] : []),
      { kind: "text", title: t("trip.remarks"), lines: 1 },
    ],
    signatures: tripSignatures(context, null),
  };
}
