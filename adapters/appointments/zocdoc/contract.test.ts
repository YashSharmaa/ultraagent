import type { Ctl } from "@core/ports/common";
import type { AppointmentsPort } from "@core/ports/booking/appointments";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeAppointmentContract } from "@tests/helpers/appointment-contract";
import { zocdocDefinition } from "./definition";

const definition = zocdocDefinition();
const env = { ZOCDOC_ACCESS_TOKEN: "test-token" };
const respond = () => Response.json({ data: [] });
const exercise = (port: AppointmentsPort, ctl: Ctl) =>
  port.partner === undefined
    ? Promise.reject(new Error("no partner face"))
    : port.partner.availability(
        {
          locationId: "pr_a|lo_b",
          from: "2026-12-03T09:00",
          to: "2026-12-03T18:00",
        },
        ctl
      );

describeAdapterContract("zocdoc", { definition, env, respond, exercise });
describeAppointmentContract("zocdoc", definition, { env, respond, exercise });
