/**
 * The runner host's files (`deploy/sandbox-runner`, decisions HX15, HX23 and HX69), read as text
 * because no runner exists yet: gVisor as the default runtime with no container logs; the firewall's
 * never-list the same as the code's; the presets' hosts the same as the code's; the host's services
 * ahead of every machine; and a first boot that carries no secret.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { neverReachable, presetHosts } from "@core/compute/egress";

const folder = "deploy/sandbox-runner";
const read = (name: string) => readFileSync(`${folder}/${name}`, "utf8");

const daemonSchema = z.looseObject({
  "default-runtime": z.string(),
  runtimes: z.record(z.string(), z.looseObject({ path: z.string() })),
  "log-driver": z.string(),
  icc: z.boolean(),
  "userland-proxy": z.boolean(),
  "no-new-privileges": z.boolean(),
  "cgroup-parent": z.string(),
});

describe("the runner host", () => {
  it("runs every machine under gVisor, logs nothing of theirs, and keeps machines apart", () => {
    const daemon = daemonSchema.parse(JSON.parse(read("daemon.json")));
    expect(daemon["default-runtime"]).toBe("runsc");
    expect(daemon.runtimes.runsc?.path).toBe("/usr/local/bin/runsc");
    expect(daemon["log-driver"]).toBe("none");
    expect(daemon.icc).toBe(false);
    expect(daemon["userland-proxy"]).toBe(false);
    expect(daemon["no-new-privileges"]).toBe(true);
    expect(daemon["cgroup-parent"]).toBe("oi-machines.slice");
    expect(read("runsc.version").trim()).toMatch(/^release-\d{8}\.\d+$/u);
  });

  it("drops every range the code's never-list names, for the proxy, and lets it out on 443 only", () => {
    const rules = read("nftables.conf");
    for (const range of neverReachable) {
      expect(rules).toContain(`${range},`);
    }
    const proxy = rules.slice(rules.indexOf("chain proxy_out"));
    expect(proxy).toContain('meta skuid "smokescreen" tcp dport 443 accept');
    expect(proxy.trim().split("\n").at(-3)?.trim()).toBe(
      'meta skuid "smokescreen" drop'
    );
    expect(proxy.indexOf("@never_v4 drop")).toBeLessThan(
      proxy.indexOf("dport 443 accept")
    );
  });

  it("opens the git preset to GitHub's own hosts and nothing else", () => {
    const allowed = read("smokescreen-git.yaml")
      .split("\n")
      .flatMap((line) => /^ {4}- (\S+)$/u.exec(line)?.slice(1) ?? []);
    expect(allowed).toEqual(presetHosts("git", []));
    expect(read("smokescreen-packages.yaml")).not.toMatch(
      /pypi\.org|registry\.npmjs\.org/u
    );
  });

  it("keeps the host's own services ahead of every machine", () => {
    expect(read("oi-host.slice")).toMatch(/MemoryMin=\d+G/u);
    expect(read("oi-machines.slice")).toMatch(/MemoryMax=\d+%/u);
    for (const unit of ["docker", "containerd"]) {
      const dropin = read(`dropins/${unit}.conf`);
      expect(dropin).toContain("Slice=oi-host.slice");
      expect(dropin).toMatch(/OOMScoreAdjust=-\d+/u);
    }
  });

  it("boots with the same Docker config and gVisor pin, and no secret", () => {
    const boot = read("user-data.yaml");
    const daemonLine = boot
      .split("\n")
      .find((line) => line.trim().startsWith('{"default-runtime"'));
    expect(JSON.parse(daemonLine ?? "{}")).toEqual(
      JSON.parse(read("daemon.json"))
    );
    expect(boot).toContain(read("runsc.version").trim());
    // The release publishes only its archive (runsc alone is a 404), runsc needs the gvisor-bin
    // sidecars beside it, and Ubuntu's cloud image has no bzip2 to open it (decision HS3).
    expect(boot).toContain("sha512sum -c gvisor.tar.bz2.sha512");
    expect(boot).toContain("cp -r gvisor-bin /usr/local/bin/gvisor-bin");
    expect(boot).not.toContain('"$base/runsc"');
    expect(boot).toMatch(/^ {2}- bzip2$/mu);
    expect(boot).not.toMatch(
      /SECRET|TOKEN|PASSWORD|PRIVATE KEY|AGE-SECRET-KEY/u
    );
    expect(read("xfs-quota.sh")).toContain("pquota");
  });

  it("brings the founders' local runner up with the same gVisor pin, checked, as the default runtime", () => {
    const local = read("local-podman.sh");
    // The release comes from runsc.version, so a local runner and the droplet run the same gVisor.
    expect(local).toContain('"$here/runsc.version"');
    expect(local).toContain("sha512sum -c gvisor.tar.bz2.sha512");
    expect(local).toContain('runtime = \\"runsc\\"');
    expect(local).toContain("label = false");
    expect(local).toContain("--rootful");
    expect(local).not.toMatch(/SECRET|TOKEN|PASSWORD|PRIVATE KEY/u);
  });
});
