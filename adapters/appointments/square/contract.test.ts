import type { Ctl } from "@core/ports/common";
import type { AppointmentsPort } from "@core/ports/booking/appointments";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeAppointmentContract } from "@tests/helpers/appointment-contract";
import { squareAppointmentsDefinition } from "./definition";

const definition = squareAppointmentsDefinition();
const env = { SQUARE_APPOINTMENTS_ACCESS_TOKEN: "test-token" };
const respond = () =>
  Response.json({
    location: { timezone: "America/New_York" },
    availabilities: [],
  });
const exercise = (port: AppointmentsPort, ctl: Ctl) =>
  port.partner === undefined
    ? Promise.reject(new Error("no partner face"))
    : port.partner.availability(
        { locationId: "L1", from: "2026-12-03T09:00", to: "2026-12-03T18:00" },
        ctl
      );

describeAdapterContract("square-appointments", {
  definition,
  env,
  respond,
  exercise,
});
describeAppointmentContract("square-appointments", definition, {
  env,
  respond,
  exercise,
});
