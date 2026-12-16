/**
 * The appointment provider matrix (decision APT12): every provider the founders asked for, each
 * with a link adapter, a recipe (Google's appointment side excepted), its API adapter where one is
 * built, what an operator must do; and the doctor naming what is missing.
 */
import { describe, expect, it } from "vitest";
import { appointmentLinkDefinitions } from "@adapters/appointments/links/definition";
import { mindbodyDefinition } from "@adapters/appointments/mindbody/definition";
import { squareAppointmentsDefinition } from "@adapters/appointments/square/definition";
import { zocdocDefinition } from "@adapters/appointments/zocdoc/definition";
import {
  appointmentDoctor,
  appointmentProviders,
} from "@core/appointments/providers";
import { appointmentSite } from "@core/appointments/sites";

describe("the provider matrix", () => {
  const built = new Set([
    zocdocDefinition().id,
    mindbodyDefinition().id,
    squareAppointmentsDefinition().id,
    ...appointmentLinkDefinitions().map((definition) => definition.id),
  ]);

  it("covers every provider asked for, each with a link and, but for Google, a recipe", () => {
    expect(appointmentProviders.map((provider) => provider.id)).toEqual([
      "zocdoc",
      "hotdoc",
      "healthengine",
      "practo",
      "apollo247",
      "fresha",
      "booksy",
      "vagaro",
      "mindbody",
      "square-appointments",
      "timely",
      "urban-company",
      "airtasker",
      "hipages",
      "thumbtack",
      "taskrabbit",
      "angi",
      "reserve-with-google",
    ]);
    expect(
      appointmentProviders.filter((provider) => !built.has(provider.link))
    ).toEqual([]);
    expect(
      appointmentProviders
        .filter(
          (provider) =>
            provider.site === undefined ||
            appointmentSite(provider.site) === undefined
        )
        .map((provider) => provider.id)
    ).toEqual(["reserve-with-google"]);
    expect(
      appointmentProviders
        .filter((provider) => provider.api?.built === true)
        .map((provider) => [
          provider.id,
          built.has(provider.api?.adapterId ?? ""),
        ])
    ).toEqual([
      ["zocdoc", true],
      ["mindbody", true],
      ["square-appointments", true],
    ]);
    expect(
      appointmentProviders.filter(
        (provider) => provider.founders === "" || provider.terms === ""
      )
    ).toEqual([]);
  });

  it("has the doctor name what is missing, and the API as best once its keys are there", () => {
    const off = appointmentDoctor({});
    expect(off.find((one) => one.id === "zocdoc")).toMatchObject({
      best: "site",
      missing: ["ZOCDOC_ACCESS_TOKEN"],
    });
    expect(off.find((one) => one.id === "reserve-with-google")).toMatchObject({
      best: "link",
      missing: [],
    });
    const on = appointmentDoctor({ SQUARE_APPOINTMENTS_ACCESS_TOKEN: "set" });
    expect(on.find((one) => one.id === "square-appointments")).toEqual({
      id: "square-appointments",
      best: "api",
      missing: [],
      todo: undefined,
    });
  });
});
