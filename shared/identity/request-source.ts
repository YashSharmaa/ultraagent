import { isIPv6 } from "node:net";
import { subjectHash } from "./subject-hash";

/** How many of an IPv6 address's eight groups these fill: a dotted IPv4 tail fills two. */
function widthOf(groups: readonly string[]) {
  return groups.reduce((sum, group) => sum + (group.includes(".") ? 2 : 1), 0);
}

/**
 * The network an address stands for: an IPv6 address by its /64, the block one host is usually
 * given, so one host cannot count as many sources (cold check R4); anything else as it is.
 */
function networkOf(address: string) {
  const bare = address.split("%")[0] ?? address;
  if (!isIPv6(bare)) return address;
  // An IPv4 address carried in IPv6 is that IPv4 address.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(bare);
  if (mapped?.[1] !== undefined) return mapped[1];
  const [head = "", tail] = bare.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups =
    tail === undefined
      ? front
      : [
          ...front,
          ...Array.from(
            { length: 8 - widthOf(front) - widthOf(back) },
            () => "0"
          ),
          ...back,
        ];
  const prefix = groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16));
  return `${prefix.join(":")}::/64`;
}

/**
 * Where a request came from, as far as anyone can tell, and only ever as a keyed hash. It can
 * lie, so a limit never rests on it alone.
 */
export function sourceOf(request: Request, door: string) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0];
  const address = networkOf(
    forwarded?.trim() ?? request.headers.get("x-real-ip") ?? "unknown"
  );
  return subjectHash(door, address);
}
