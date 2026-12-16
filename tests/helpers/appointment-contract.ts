/**
 * The appointment-specific half of an appointment adapter's contract, beside the shared
 * `describeAdapterContract` each contract file also runs (AP-1, MKI1): its declaration parsed,
 * its availability naming each missing variable by name and never a value, and a search carrying
 * nothing of the person or the trace to the vendor.
 */
import { describe, expect, it } from "vitest";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  AppointmentAdapterDefinition,
  AppointmentsPort,
} from "@core/ports/booking/appointments";
import { wireSentinels } from "./adapter-contract";
import type { ExerciseResult } from "./adapter-contract";

export function describeAppointmentContract(
  name: string,
  definition: AppointmentAdapterDefinition,
  options: {
    readonly env: Readonly<Record<string, string>>;
    readonly respond: () => Response;
    readonly exercise: (
      port: AppointmentsPort,
      ctl: Ctl
    ) => Promise<void> | Promise<ExerciseResult>;
  }
) {
  describe(`${name}: appointment adapter contract`, () => {
    it("declares how it handles data, every claim checked", () => {
      expect(() => dataHandlingSchema.parse(definition.handling)).not.toThrow();
      expect(definition.handling.evidence.length).toBeGreaterThan(0);
      expect(definition.port).toBe("appointments");
    });

    it("is off without its keys, naming them and nothing else", () => {
      const off = definition.availability({});
      expect(off).toEqual(
        definition.requiredEnv.length === 0
          ? { available: true }
          : {
              available: false,
              reason: "missing_env",
              missingEnv: definition.requiredEnv,
            }
      );
      expect(definition.availability(options.env)).toEqual({ available: true });
    });

    it("sends nothing of the person or the trace", async () => {
      const wire: string[] = [];
      const deps: AdapterDeps = {
        env: options.env,
        fetch: async (input, init) => {
          const request = new Request(input, init);
          const headers = [...request.headers.entries()]
            .map(([key, value]) => `${key}:${value}`)
            .join("\n");
          wire.push(
            `${request.url}\n${headers}\n${request.method === "GET" ? "" : await request.text()}`
          );
          return options.respond();
        },
        now: () => 0,
        routeFor: () => ({ model: "unused" }),
      };
      const ctl: Ctl = {
        market: "us",
        signal: new AbortController().signal,
        correlationHash: wireSentinels.correlationHash,
      };
      await options
        .exercise(definition.create(deps), ctl)
        .catch(() => undefined);
      for (const sent of wire) {
        for (const sentinel of Object.values(wireSentinels))
          expect(sent).not.toContain(sentinel);
      }
    });
  });
}
