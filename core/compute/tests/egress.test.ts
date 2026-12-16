/**
 * A code job's machine's way out (decision HX15): none by default; the founders' presets only at
 * `internal`, only before their files enter (fetch, then seal); a host only by the person's yes,
 * and never one of ours, an address written out, or a name that only resolves inside; nothing at
 * all at beta or live; and the never-list on every grant.
 */
import { describe, expect, it } from "vitest";
import {
  decideMachineEgress,
  grantableHost,
  mayBringTheirFiles,
  neverReachable,
} from "../egress";

const base = {
  status: "internal",
  founder: true,
  phase: "fetch" as const,
  holdsTheirFiles: false,
  presets: [] as const,
  approvedHosts: [] as const,
  ours: ["app.example.org"],
};

describe("a machine's way out", () => {
  it("is none unless something is asked for", () => {
    expect(decideMachineEgress(base)).toEqual({
      egress: "deny-all",
      refused: [],
    });
  });

  it("opens a preset for a founder at internal before their files are in, and closes it once they are", () => {
    expect(decideMachineEgress({ ...base, presets: ["git"] }).egress).toEqual({
      presets: ["git"],
      hosts: [],
    });
    expect(
      decideMachineEgress({ ...base, presets: ["git"], holdsTheirFiles: true })
    ).toEqual({
      egress: "deny-all",
      refused: ["holds_their_files"],
    });
    expect(
      decideMachineEgress({ ...base, presets: ["packages"], phase: "sealed" })
    ).toEqual({
      egress: "deny-all",
      refused: ["sealed"],
    });
  });

  it("opens nothing for a tester, or anywhere past internal, whatever was asked or approved", () => {
    expect(
      decideMachineEgress({ ...base, presets: ["git"], founder: false }).refused
    ).toEqual(["not_founder"]);
    for (const status of ["beta", "live"]) {
      expect(
        decideMachineEgress({
          ...base,
          status,
          presets: ["packages"],
          approvedHosts: ["example.com"],
        })
      ).toEqual({ egress: "deny-all", refused: ["not_internal"] });
    }
  });

  it("takes a host only by name, public, and never one of ours", () => {
    expect(grantableHost("data.gov.in", [])).toBe(true);
    for (const host of [
      "169.254.169.254",
      "10.0.0.1",
      "[::1]",
      "localhost",
      "metadata.internal",
      "printer.local",
      "app.example.org",
      "files.app.example.org",
      "exa mple.com",
      "",
    ]) {
      expect(grantableHost(host, ["app.example.org"])).toBe(false);
    }
    expect(
      decideMachineEgress({
        ...base,
        approvedHosts: ["data.gov.in", "169.254.169.254"],
      })
    ).toEqual({
      egress: { presets: [], hosts: ["data.gov.in"] },
      refused: ["host_not_allowed"],
    });
  });

  it("lets their files in only once nothing fetched from the web is still open", () => {
    expect(mayBringTheirFiles("deny-all")).toBe(true);
    expect(mayBringTheirFiles({ presets: [], hosts: ["data.gov.in"] })).toBe(
      true
    );
    expect(mayBringTheirFiles({ presets: ["git"], hosts: [] })).toBe(false);
  });

  it("drops the metadata address, private ranges and the loopback on every grant", () => {
    for (const range of [
      "169.254.0.0/16",
      "10.0.0.0/8",
      "172.16.0.0/12",
      "192.168.0.0/16",
      "127.0.0.0/8",
      "100.64.0.0/10",
      "fe80::/10",
      "fc00::/7",
    ]) {
      expect(neverReachable).toContain(range);
    }
  });
});
