/**
 * The compute client's contract, with a runner's service standing behind it: every request goes to
 * the service's internal path with the secret in its header, and no correlation hash, trace, turn
 * or other identity field crosses the wire. What a machine held comes back on each answer and goes
 * to the ledger as a priced `compute` row.
 */
import type { CallUsage } from "@core/ports/common";
import { defaultMachineLimits, machineSpecSchema } from "@core/ports/compute";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { computeCostMicros, computePodDefinition } from "./definition";
import { rpcRequestSchema, secretHeader } from "./wire";

const secret = "c".repeat(40);
const usage = {
  cpuSeconds: 60,
  memoryGbSeconds: 120,
  startedAt: 1,
  endedAt: 60_001,
};
const machine = {
  id: "abc",
  name: "e".repeat(32),
  state: "running",
  createdAt: 1,
  deadlineAt: 7_200_001,
  fresh: true,
  boundary: "gvisor",
  egress: "deny-all",
  limits: defaultMachineLimits,
  queuedMs: 0,
};
const accounted: CallUsage[] = [];

describeAdapterContract("compute-pod", {
  definition: computePodDefinition,
  env: { COMPUTE_POD_URL: "http://compute:3300", COMPUTE_POD_SECRET: secret },
  market: "in",
  expectedHost: "compute:3300",
  respond: (request) => {
    const parsed = rpcRequestSchema.safeParse(JSON.parse(request.body || "{}"));
    if (request.headers[secretHeader] !== secret || !parsed.success) {
      return new Response(null, { status: 404 });
    }
    const value =
      parsed.data.method === "ensure" || parsed.data.method === "find"
        ? machine
        : parsed.data.method === "templateExists"
          ? true
          : null;
    return Response.json({ ok: true, value, usage });
  },
  exercise: async (port, ctl) => {
    const metered = {
      ...ctl,
      account: (row: CallUsage) => {
        accounted.push(row);
      },
    };
    const made = await port.ensure(
      machineSpecSchema.parse({
        name: "e".repeat(32),
        template: `registry.example/sandbox@sha256:${"d".repeat(64)}`,
        limits: defaultMachineLimits,
      }),
      metered
    );
    await port.templateExists(
      `registry.example/sandbox@sha256:${"d".repeat(64)}`,
      ctl
    );
    await port.suspend(made.id, metered);
    await port.destroy(made.id, metered);
    // Each answer about a machine is on the ledger, priced: a minute of 1 CPU and 2 GiB.
    const priced = accounted.map((row) => computeCostMicros(row));
    if (
      !accounted.every((row) => row.kind === "compute") ||
      priced.join(",") !== "890,890,890"
    ) {
      throw new Error(
        `Each use was not a priced compute row: ${priced.join(",")}`
      );
    }
  },
});
