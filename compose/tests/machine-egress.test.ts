/**
 * The machine's way out as the composition hands it to the gated compute port (HX15): this
 * deployment's own addresses are never a grantable host, and the runner's proxy gets hosts on 443
 * only, with no proxy at all for `deny-all`.
 */
import { describe, expect, it } from "vitest";
import { machineEgressFor, machineProxyAllowList } from "../egress";

const base = {
  status: "internal",
  founder: true,
  phase: "fetch" as const,
  holdsTheirFiles: false,
  presets: [] as const,
  approvedHosts: [] as const,
};

describe("the composition", () => {
  it("refuses this deployment's own addresses, and gives the proxy hosts on 443 only", () => {
    const decided = machineEgressFor(
      {
        ...base,
        presets: ["packages"],
        approvedHosts: ["app.example.org", "pypi.example.net"],
      },
      { origins: ["https://app.example.org", "https://files.example.org"] }
    );
    expect(decided.egress).toEqual({
      presets: ["packages"],
      hosts: ["pypi.example.net"],
    });
    expect(decided.refused).toEqual(["host_not_allowed"]);
    const allow = machineProxyAllowList(decided.egress, [
      "pypi.mirror.cell.example",
    ]);
    expect(allow?.hosts).toEqual([
      "pypi.example.net",
      "pypi.mirror.cell.example",
    ]);
    expect(allow?.port).toBe(443);
    expect(machineProxyAllowList("deny-all", [])).toBeUndefined();
  });

  it("gives a closed-beta tester at internal no way out, a host they said yes to included (CBT2)", () => {
    const decided = machineEgressFor(
      {
        ...base,
        founder: false,
        presets: ["packages"],
        approvedHosts: ["pypi.example.net"],
      },
      { origins: ["https://app.example.org"] }
    );
    expect(decided.egress).toBe("deny-all");
    expect(decided.refused).toEqual(["not_founder"]);
  });
});
