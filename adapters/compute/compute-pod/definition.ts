import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { CallUsage } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createComputePodPort } from "./port";

/**
 * What a machine costs here, in millionths of a dollar per held second (decision HX36): a General
 * Purpose 8/32 runner at DigitalOcean's list price, half its slots busy, comes to $0.00089 a
 * minute for a 1 CPU, 2 GiB machine (read 2026-11-10), split
 * between CPU and memory in E2B's ratio. Reviewed each wave against the runner's measured cost.
 */
export const computePrice = {
  microsPerCpuSecond: 9.03,
  microsPerMemoryGbSecond: 2.9,
  readOn: "2026-11-10",
} as const;

export function computeCostMicros(usage: CallUsage) {
  if (
    usage.kind !== "compute" ||
    usage.cpuSeconds === undefined ||
    usage.memoryGbSeconds === undefined
  ) {
    return undefined;
  }
  return Math.round(
    usage.cpuSeconds * computePrice.microsPerCpuSecond +
      usage.memoryGbSeconds * computePrice.microsPerMemoryGbSecond
  );
}

/**
 * The machine runners this deployment runs in the cell, reached from each agent copy over the
 * private network with a shared secret (decision HX30), on the browser service's pattern. Each
 * machine runs under gVisor with no network, holds what a code job put there only while it lives,
 * and logs no command, path or output. A project kept past a machine is sealed to its own key
 * before it is stored (HX24), and the runner holds no key that opens one.
 */
export const computePodDefinition: AdapterFor<"compute"> = defineAdapter({
  probe: noFreeProbe.ownService,
  requiredEnv: ["COMPUTE_POD_URL", "COMPUTE_POD_SECRET"],
  usableEnv: {
    COMPUTE_POD_URL: (value) =>
      value
        .split(",")
        .map((url) => url.trim())
        .every((url) => /^https?:\/\/[^\s/]+\/?$/u.test(url)),
    COMPUTE_POD_SECRET: (value) => value.length >= 32,
  },
  create: (deps) => createComputePodPort(deps),
  pricing: computeCostMicros,
  handling: {
    adapterId: "compute-pod",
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
        note: "A code job's machine on a runner in the cell, under gVisor with no network. Nothing of it outlives the machine but a project sealed to its own key.",
      },
    },
    evidence: [],
    reviewBy: "2027-11-10",
  },
});
