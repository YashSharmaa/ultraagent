/**
 * Which addresses are somewhere on the public internet. The same reading the page reader makes,
 * kept here because an adapter shares nothing with another one: a browser that can reach the
 * network it runs in is how a page reads a metadata service or a database.
 */
import { isIP } from "node:net";

/** Ranges of the IPv4 space that are not somewhere on the public internet. */
const notGlobalV4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

/** Azure's wire server. Public by number, and a metadata service in practice. */
const providerInternalV4: ReadonlySet<string> = new Set(["168.63.129.16"]);

function v4Number(address: string) {
  const [a = 0, b = 0, c = 0, d = 0] = address.split(".").map(Number);
  return a * 2 ** 24 + b * 2 ** 16 + c * 2 ** 8 + d;
}

function v4IsGlobal(address: string) {
  if (providerInternalV4.has(address)) return false;
  const value = v4Number(address);
  return !notGlobalV4.some(([network, bits]) => {
    const start = v4Number(network);
    return value >= start && value < start + 2 ** (32 - bits);
  });
}

function v6Groups(address: string) {
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/u.exec(address);
  let written = address.toLowerCase();
  if (dotted) {
    const value = v4Number(dotted[2] ?? "");
    written = `${dotted[1] ?? ""}${Math.floor(value / 65_536).toString(16)}:${(value % 65_536).toString(16)}`;
  }
  const [head = "", tail] = written.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const missing = 8 - front.length - back.length;
  return [...front, ...Array.from({ length: missing }, () => "0"), ...back].map(
    (group) => Number.parseInt(group, 16)
  );
}

/** Only 2000::/3 is the public IPv6 internet. A mapped IPv4 address is judged as that address. */
function v6IsGlobal(address: string) {
  const groups = v6Groups(address);
  const [first = 0, second = 0] = groups;
  const isMapped =
    groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xff_ff;
  if (isMapped) {
    const [, , , , , , high = 0, low = 0] = groups;
    return v4IsGlobal([high >> 8, high & 255, low >> 8, low & 255].join("."));
  }
  if (first < 0x20_00 || first > 0x3f_ff) return false;
  if (first === 0x20_02) return false;
  return !(first === 0x20_01 && (second === 0 || second === 0x0d_b8));
}

/** Somewhere on the public internet. Anything this cannot read is not. */
export function isGlobalAddress(address: string) {
  const version = isIP(address);
  if (version === 4) return v4IsGlobal(address);
  if (version === 6) return v6IsGlobal(address);
  return false;
}

export function isAddressLiteral(host: string) {
  return isIP(host) !== 0;
}

/** A name only a private network answers: one label, or a suffix kept for inside networks. */
export function isPrivateName(host: string) {
  return (
    !host.includes(".") ||
    /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|corp|home|lan|arpa)$/u.test(
      host
    )
  );
}
