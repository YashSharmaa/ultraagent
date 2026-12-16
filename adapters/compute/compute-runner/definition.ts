import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createRunnerPort } from "./port";

/**
 * A machine engine on the runner itself: the runner's Docker Engine, whose default runtime is
 * gVisor (decisions AD11, HX31 to HX33). Only the runner's own service makes one
 * (`compose/compute-service.ts`), and no market lists it: its engine's socket is root on that host,
 * so it never sits in an agent's process (SR12). The agents reach it through `compute-pod`.
 *
 * Each machine holds what a code job put there while it lives, and nothing of it outlives the
 * machine: its workspace, home and scratch are volumes removed with it, at its deadline at the
 * latest, and its output goes to whoever ran the command and is logged nowhere. It has no network.
 */
export const computeRunnerDefinition: AdapterFor<"compute"> = defineAdapter({
  requiredEnv: ["COMPUTE_ENGINE_HOST"],
  optionalEnv: ["COMPUTE_RUNNER_RUNTIME"],
  usableEnv: {
    // The engine's API is root on its host and plain HTTP has no login, so only its own socket or
    // a loopback port: an engine on another host is reached through that host's own service.
    COMPUTE_ENGINE_HOST: (value) =>
      /^unix:\/\/\/\S+$/u.test(value) ||
      /^(?:tcp|http):\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/?$/u.test(
        value
      ),
  },
  create: (deps) => createRunnerPort(deps),
  handling: {
    adapterId: "compute-runner",
    port: "compute",
    vendor: {
      kind: "first-party",
      name: "This deployment",
      legalEntity: "Operator",
      parentJurisdiction: "Cell",
    },
    processing: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    atRest: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
    metadata: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
    tlsTermination: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    humanAccess: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    training: { usesContentByDefault: false, disabledBy: "not-applicable" },
    // A machine's project outlives it as a sealed copy in the cell's bucket, 7 days after its last
    // use (`machineProjectSchema` in core/ports/compute.ts, HX24): content is kept, so no zero
    // retention is claimed (cold audit 169).
    retention: {
      defaultContentDays: 7,
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: 0,
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-10",
    },
    namedExceptions: [],
    features: {
      codeExecution: {
        note: "A code job's machine, under gVisor with no network, in the cell's own runner. What it holds goes when the machine does, at its deadline at the latest.",
      },
    },
    evidence: [],
    reviewBy: "2027-11-10",
  },
});
