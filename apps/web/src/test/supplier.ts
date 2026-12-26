import type { SupplierListItem, SupplierType } from "@routiq/contracts";

/** The types every company starts with, as `GET /v1/categories?kind=SUPPLIER_TYPE` answers them. */
export const SUPPLIER_TYPES: readonly SupplierType[] = [
  { code: "GARAGE", labelFr: "Garage", labelEn: "Garage" },
  { code: "FUEL_STATION", labelFr: "Station-service", labelEn: "Fuel station" },
  { code: "PARTS_SELLER", labelFr: "Vendeur de pièces", labelEn: "Parts seller" },
  { code: "OTHER", labelFr: "Autre", labelEn: "Other" },
];

export function supplierType(code: string): SupplierType {
  return SUPPLIER_TYPES.find((type) => type.code === code) ?? { code, labelFr: code, labelEn: code };
}

/** One row of `GET /v1/suppliers`: a garage with no contact details, but for what the test says. */
export function supplierRow(
  { kind = "GARAGE", ...row }: Partial<SupplierListItem> & Pick<SupplierListItem, "id" | "displayName">,
): SupplierListItem {
  return {
    kind,
    type: supplierType(kind),
    contactName: null,
    phone: null,
    email: null,
    address: null,
    town: null,
    locationNote: null,
    active: true,
    rowVersion: 1,
    ...row,
  };
}
