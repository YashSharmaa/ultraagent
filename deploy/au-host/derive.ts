/**
 * What the tunnelled host states about itself in CONTROL_PLANE_OVERRIDES (decisions AH8, AH17), from
 * the release's own sources: `server.sh derive` mounts it at /app/deploy/au-host/derive.ts inside the
 * release's image (which holds no kit of its own) and runs
 *
 *   node_modules/.bin/tsx deploy/au-host/derive.ts
 *
 * and writes its one line of JSON into the env file. `tests/deploy/au-host.test.ts` runs it on this
 * checkout.
 *
 * - The markets at `internal`, as `pnpm dev:telegram` hands them to a local bot
 *   (`localOverrides`), less its `local-fs` file store, which production refuses, and less its
 *   `host` (the developer's own computer), which is not this host. Since CBA5 that is also every
 *   market the file opens to invited testers by a cap (`beta.inviteCap > 0`): `et` (ETP1) and
 *   the closed beta's market of places alone. A file change that gives another market a cap
 *   opens it on this host too, at `internal` with the cell's storage: read such a change with
 *   that in mind.
 * - The cell this host is, as the kit ships it for an example: `au-1`, its database and account
 *   data in Australia; set `auCell` below to the countries your own host and backups are in. A
 *   second home for its sealed nightly copies (`server.sh backup`) off the host, pulled by
 *   `host.sh backup-pull` on a machine of the operator's own and stated here as India: change
 *   `backups` to the country that machine is in. So `/trust`, the Mini App and the privacy page
 *   name the cell's country. It runs on a hosting company's machine and is reached through a
 *   network edge, which the record lists by role (LND12).
 * - The stack's own file store (`files`), attested as the s3-compatible adapter asks (AH27).
 * - The cell's own allowance (CBA9, CBA14): a market at `internal` whose data policy is still that of
 *   a place with no law read, and which the file reads as taking places there (the market of places
 *   alone, a market read as `own`, a capped market of the operators' own), keeps its listed people's
 *   data in this cell's places, so a place the operators give later, in a market not listed here, needs no
 *   edit of this env and no deploy. A refused, held or stricter market is never widened by it.
 * - So that the cell rule (`decideCell`) still serves those markets at `internal`, each of them
 *   allows Australia at rest and for account data, and India at rest for the sealed copies (the
 *   backup check, RBB3). An env entry may loosen what the file says, and the doctor names each as
 *   `overrides.env_loosens_policy`; the file itself is unchanged, and no market moves above
 *   `internal`, so nobody but the listed people is served from this host.
 */
import { z } from "zod";
import plane from "@config/control-plane";
import { localOverrides } from "../../scripts/telegram/local-run";

/** The cell this host is, as deploy/cells/au-1.conf names it. */
const auCell = {
  id: "au-1",
  atRest: "AU",
  metadata: "AU",
  backups: [{ id: "off-host", atRest: "country:IN" }],
  // A rented server, reached only through the tunnel, where TLS ends at the network's edge
  // (deploy/au-host/Caddyfile): the record lists both by role (LND12).
  infrastructure: ["host", "edge"],
  // A market at `internal` here whose data policy is still a place with no law read keeps its listed
  // people's data in this cell's own places, with no hand edit: an operator's place for one named
  // number, given by `pnpm ctl beta accept` in a market this script does not list, is served and
  // passes the release doctor's backup check (RBB3) with no deploy (decision CBA9).
  placesAtInternal: true,
};

const entries = z.record(z.string(), z.json());
const all = entries.parse(JSON.parse(localOverrides(plane)));
const out: z.infer<typeof entries> = {};
const served: string[] = [];
for (const [path, value] of Object.entries(all)) {
  if (path === "host" || path.endsWith(".overrides.blob")) continue;
  out[path] = value;
  const status = /^markets\.([^.]+)\.status$/u.exec(path);
  if (status?.[1] !== undefined && value === "internal") served.push(status[1]);
}
if (served.length === 0) {
  process.stderr.write("No market came out at internal: nothing was set.\n");
  process.exit(1);
}
const widened = (list: readonly string[], places: readonly string[]) => [
  ...new Set([...list, ...places]),
];
for (const id of served) {
  const market = plane.markets[id];
  if (market === undefined) continue;
  out[`markets.${id}.dataPolicy.allowAtRestIn`] = widened(
    market.dataPolicy.allowAtRestIn,
    [auCell.atRest, ...auCell.backups.map((target) => target.atRest)]
  );
  out[`markets.${id}.dataPolicy.allowMetadataIn`] = widened(
    market.dataPolicy.allowMetadataIn,
    [auCell.metadata]
  );
}
// The stack's own file store (compose.tunnel.yaml `files`, AH27): what the operator checked, as the
// s3-compatible adapter asks before a market that bars training may keep a file there.
out["attestations.blob-bucket-in-cell"] = {
  checked:
    "BLOB_S3_BUCKET agent-au-files: the stack's own rclone S3 server on this host's own disk, reached on the stack's network alone, its files removed 7 days after arrival each night, and no vendor's terms over it",
  value: "Yes",
  by: "the au-host kit (server.sh files-store)",
  at: new Date().toISOString().slice(0, 10),
};
out.cell = auCell;
process.stdout.write(`${JSON.stringify(out)}\n`);
