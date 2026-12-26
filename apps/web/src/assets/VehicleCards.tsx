import { VehicleCodeCard } from "./codes/VehicleCodeCard.js";
import { VehicleWarrantiesCard } from "./warranties/VehicleWarrantiesCard.js";

/** What Trucks adds under a vehicle's details. */
export function VehicleCards() {
  return (
    <>
      <VehicleWarrantiesCard />
      <VehicleCodeCard />
    </>
  );
}
