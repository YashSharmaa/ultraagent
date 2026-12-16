/**
 * `pnpm stress:limits`: what each service in compose.yaml may use on a host of this size
 * (decision ST1), and the lines for `.env` that set it. compose.yaml's own defaults are the 4 GB
 * host's. With `--docker-run <service>`, the same limits as `docker run` flags.
 *
 *   pnpm stress:limits                       the 4 GB, 2 CPU host compose.yaml defaults to
 *   pnpm stress:limits --memory 8g --cpus 4  the next size up
 *   pnpm stress:limits --memory 8g --cpus 4 --docker-run browser
 */
import {
  belowSoakWorkingSet,
  dockerRunFlags,
  envLines,
  heapLimitMb,
  heapMarginMb,
  heapShort,
  mediaShort,
  mediaWorkersMb,
  hostProfiles,
  memoryMbOf,
  outsideHeapMb,
  planLimits,
  replicas,
  semiSpaceMb,
  serviceNames,
  soakWorkingSetMb,
  storePageMb,
} from "./stress/limits.ts";
import type { ServiceName } from "./stress/limits.ts";

const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

const memory = option("memory");
const plan = planLimits({
  memoryMb: memory ? memoryMbOf(memory) : hostProfiles["4g"].memoryMb,
  cpus: Number(option("cpus") ?? hostProfiles["4g"].cpus),
});
const service = option("docker-run");
if (service !== undefined) {
  const name = serviceNames.find((one): one is ServiceName => one === service);
  if (!name) {
    console.error(`No service ${service}. One of: ${serviceNames.join(", ")}.`);
    process.exit(1);
  }
  console.log(dockerRunFlags(plan, name).join(" "));
  process.exit(0);
}
console.log(
  `A ${String(plan.host.memoryMb)} MB, ${String(plan.host.cpus)} CPU host: ${String(plan.reserveMb)} MB kept for the host, ${String(plan.totalMb)} MB in limits, no container over ${String(plan.services.agent.cpus)} CPUs.`
);
for (const name of serviceNames) {
  const limits = plan.services[name];
  console.log(
    `  ${name.padEnd(10)} ${String(limits.memoryMb).padStart(5)} MB${replicas[name] > 1 ? ` x ${String(replicas[name])}` : "    "}${limits.heapMb === undefined ? "" : `, heap ${String(limits.heapMb)} MB`}, ${String(limits.pidsLimit)} tasks`
  );
}
console.log(
  `  one browser up to ${String(plan.browserCapMb)} MB, then the supervisor kills it, ${String(plan.browsersAtOnce)} at once`
);
console.log(
  `  each heap's whole limit is its old space plus ${String(3 * semiSpaceMb)} MB of young space (semi-space pinned at ${String(semiSpaceMb)} MB); where the container holds that, ${String(outsideHeapMb.agent)} MB outside it and ${String(heapMarginMb)} MB to spare, the heap fails by itself before the kernel kills it (RLY40)`
);
const short = heapShort(plan);
if (short.length > 0) {
  console.log(
    `  too small for a heap that fails first: ${short.map((name) => `${name} ${String(heapLimitMb(plan.services[name].heapMb ?? 0))} + ${String(outsideHeapMb[name])} + ${String(heapMarginMb)} MB over its ${String(plan.services[name].memoryMb)}`).join(", ")}; the kernel can kill these without Node's own error`
  );
}
const mediaTight = mediaShort(plan);
if (mediaTight.length > 0) {
  console.log(
    `  not room for the media workers at their ceiling too (RLY56): ${mediaTight.map((name) => `${name} ${String(heapLimitMb(plan.services[name].heapMb ?? 0))} + ${String(outsideHeapMb[name])} + ${String(mediaWorkersMb)} MB over its ${String(plan.services[name].memoryMb)}`).join(", ")}; two large files decoded while its heap is full can have the kernel kill it`
  );
}
if (!plan.storePages) {
  console.log(
    `  too small for a real store page, which needs ${String(storePageMb)} MB a browser (decision RH9): browse real sites on 8 GB or more`
  );
}
const tooSmall = belowSoakWorkingSet(plan);
if (tooSmall.length > 0) {
  console.log(
    `  below what the beta gate's soak held (decision HS15): ${tooSmall.map((name) => `${name} ${String(plan.services[name].memoryMb)} MB of ${String(soakWorkingSetMb[name])}`).join(", ")}; at that load the kernel kills them for memory, so run testers on 16 GB`
  );
}
console.log("\nFor .env:");
for (const line of envLines(plan)) console.log(line);
