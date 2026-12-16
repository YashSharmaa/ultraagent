/**
 * The cells, read as text: each cell's facts in `deploy/cells/<cell>.conf` against its cluster
 * overlay, and the cell it declares against the control plane's own machinery and the doctor's
 * region check (decisions DK9 and DK12). Nothing here talks to DigitalOcean.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import { regionItems } from "../../scripts/ctl/observability-checks";

const cellsDir = "deploy/cells";

/** A cell file's facts: `NAME=value` lines, comments and blank lines left out. */
function factsOf(file: string) {
  const facts = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/u.exec(line);
    if (match?.[1] !== undefined) facts.set(match[1], match[2] ?? "");
  }
  return facts;
}

function fact(facts: ReadonlyMap<string, string>, name: string) {
  const value = facts.get(name);
  if (value === undefined) throw new Error(`No ${name}.`);
  return value;
}

const cells = readdirSync(cellsDir)
  .filter((name) => name.endsWith(".conf"))
  .map((name) => ({
    name: name.slice(0, -".conf".length),
    facts: factsOf(join(cellsDir, name)),
    overlay: readFileSync(
      `deploy/cluster/cells/${name.slice(0, -".conf".length)}/kustomization.yaml`,
      "utf8"
    ),
  }));

/** What the overlay hands the servers as CONTROL_PLANE_OVERRIDES. */
function overridesOf(overlay: string) {
  const raw = /'CONTROL_PLANE_OVERRIDES=(?<json>\{.*\})'/u.exec(overlay)?.groups
    ?.json;
  if (raw === undefined) throw new Error("The overlay sets no overrides.");
  return raw;
}

/** A metadata service that answers with this region. */
function answering(region: string): typeof fetch {
  return () => Promise.resolve(new Response(region, { status: 200 }));
}

const declarations = adapterRegistry.map((entry) => entry.handling);

function effectiveFor(overlay: string) {
  return buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [parseEnvOverrides(overridesOf(overlay))],
  });
}

/** An IPv4 range as its first and last address, as numbers. */
function rangeOf(cidr: string) {
  const [address = "", bits = ""] = cidr.split("/");
  const octets = address.split(".").map(Number);
  const start = octets.reduce((sum, octet) => sum * 256 + octet, 0) >>> 0;
  const size = 2 ** (32 - Number(bits));
  return { start, end: start + size - 1 };
}

describe("the cells", () => {
  it("are the three the markets need first: India, Australia and the US (N19)", () => {
    expect(cells.map((cell) => cell.name).toSorted()).toEqual([
      "au-1",
      "in-1",
      "us-1",
    ]);
    expect(
      cells.map((cell) => fact(cell.facts, "CELL_REGION")).toSorted()
    ).toEqual(["blr1", "nyc3", "syd1"]);
  });

  it("each name themselves as their file does", () => {
    for (const cell of cells) {
      expect(fact(cell.facts, "CELL_ID")).toBe(cell.name);
    }
  });

  it("share no address range with each other or with DOKS's own defaults", () => {
    const ranges = [
      "10.244.0.0/16",
      "10.245.0.0/16",
      ...cells.flatMap((cell) =>
        ["CELL_VPC_RANGE", "CELL_POD_SUBNET", "CELL_SERVICE_SUBNET"].map(
          (name) => fact(cell.facts, name)
        )
      ),
    ].map(rangeOf);
    for (const [index, range] of ranges.entries()) {
      for (const other of ranges.slice(index + 1)) {
        expect(range.end < other.start || other.end < range.start).toBe(true);
      }
    }
  });

  it("run a Kubernetes release deploy/cluster/validate.sh checks the manifests against", () => {
    const validate = readFileSync("deploy/cluster/validate.sh", "utf8");
    const versions =
      /KUBERNETES_VERSIONS:-(?<list>[0-9. ]+)\}/u.exec(validate)?.groups
        ?.list ?? "";
    for (const cell of cells) {
      const release = fact(cell.facts, "CELL_KUBERNETES_VERSION").replace(
        /-do\.\d+$/u,
        ""
      );
      expect(versions.split(" ")).toContain(release);
    }
  });
});

describe.each(cells)("cell $name", ({ name, facts, overlay }) => {
  it("declares where it keeps data, and the control plane takes it as the cell", () => {
    const effective = effectiveFor(overlay);
    expect(effective.rejected).toEqual([]);
    const declared = {
      id: name,
      atRest: fact(facts, "CELL_AT_REST"),
      metadata: fact(facts, "CELL_AT_REST"),
    };
    // A second home's country, once the cell's file declares one (RBB3); empty until then.
    const secondHome = fact(facts, "CELL_BACKUP_SFTP_AT_REST");
    expect(effective.plane.cell).toEqual(
      secondHome === ""
        ? declared
        : { ...declared, backups: [{ id: "sftp", atRest: secondHome }] }
    );
  });

  it("passes the doctor's region check in its own region, and stops in every other cell's", async () => {
    const { plane } = effectiveFor(overlay);
    expect(
      await regionItems({ plane, fetch: answering(fact(facts, "CELL_REGION")) })
    ).toEqual([]);
    const elsewhere = await Promise.all(
      cells
        .filter((cell) => cell.name !== name)
        .map((other) =>
          regionItems({
            plane,
            fetch: answering(fact(other.facts, "CELL_REGION")),
          })
        )
    );
    expect(elsewhere.map((items) => items[0]?.stops)).toEqual(
      elsewhere.map(() => true)
    );
  });

  it("says it moved the cell only where the file's cell is another (the doctor warns there)", () => {
    const { loosenedByEnv } = effectiveFor(overlay);
    expect(loosenedByEnv.includes("cell")).toBe(
      fact(facts, "CELL_ID") !== controlPlane.cell.id
    );
  });

  it("names its own load balancer, buckets and region's endpoint in its overlay", () => {
    const endpoint = fact(facts, "CELL_SPACES_ENDPOINT");
    expect(endpoint).toBe(
      `${fact(facts, "CELL_REGION")}.digitaloceanspaces.com`
    );
    expect(overlay).toContain(
      `service.beta.kubernetes.io/do-loadbalancer-name: agent-${name}`
    );
    expect(overlay).toContain(
      `value: spaces:${fact(facts, "CELL_BACKUP_BUCKET")}/postgres`
    );
    expect(overlay).toContain(`value: ${fact(facts, "CELL_LOGS_BUCKET")}`);
    expect(overlay.split(`value: ${endpoint}`)).toHaveLength(3);
    for (const bucket of [
      "CELL_FILES_BUCKET",
      "CELL_BACKUP_BUCKET",
      "CELL_LOGS_BUCKET",
    ]) {
      expect(fact(facts, bucket)).toContain(name);
    }
  });

  it("lets its servers reach its own network's code runner, and nothing where it has none", () => {
    const vpc = fact(facts, "CELL_VPC_RANGE");
    const hasRunner = fact(facts, "CELL_RUNNER_SIZE") !== "";
    expect(overlay.includes(`cidr: ${vpc}`)).toBe(hasRunner);
    expect(overlay.includes("name: code-runner")).toBe(hasRunner);
  });

  it("never runs code jobs on a Basic droplet (SR1)", () => {
    expect(fact(facts, "CELL_RUNNER_SIZE")).not.toMatch(/^s-/u);
  });
});
