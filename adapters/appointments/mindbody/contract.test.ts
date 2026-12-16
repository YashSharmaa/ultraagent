import type { Ctl } from "@core/ports/common";
import type { AppointmentsPort } from "@core/ports/booking/appointments";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeAppointmentContract } from "@tests/helpers/appointment-contract";
import { mindbodyDefinition } from "./definition";

const definition = mindbodyDefinition();
const env = { MINDBODY_API_KEY: "test-key", MINDBODY_USER_TOKEN: "test-token" };
const respond = () => Response.json({ Availabilities: [] });
const exercise = (port: AppointmentsPort, ctl: Ctl) =>
  port.partner === undefined
    ? Promise.reject(new Error("no partner face"))
    : port.partner.availability(
        {
          locationId: "-99:1",
          from: "2026-12-03T09:00",
          to: "2026-12-03T18:00",
        },
        ctl
      );

describeAdapterContract("mindbody", { definition, env, respond, exercise });
describeAppointmentContract("mindbody", definition, { env, respond, exercise });
