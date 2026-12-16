import controlPlane from "@config/control-plane";
import { overridesWithLocalHelpers } from "@config/stacks";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import { db } from "@db";
import { listSignoffs } from "@db/services/compliance";
import { listControlPlaneOverrides } from "@db/services/control-plane";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { ledgerKeyring } from "./ledger-keyring";

/**
 * The plane as it stands right now, for a page on this server. The file, then the env, then the
 * database, in the one function everything uses, and read for each request, so a kill reaches
 * the page as it is set. A page has no adapters to check an entry against, and the server's own
 * doctor says when a row names one that does not exist. `unreadable` means an emergency kill
 * may be in force that nobody here can read, so anything that stores on this has to refuse.
 */
export async function readRunningPlane(now: number) {
  const [entries, signoffs] = await Promise.all([
    listControlPlaneOverrides(db),
    listSignoffs(db, ledgerKeyring()),
  ]);
  const envLayer = parseEnvOverrides(
    overridesWithLocalHelpers(
      readEnvironmentVariable("CONTROL_PLANE_OVERRIDES"),
      readEnvironmentVariable("LOCAL_HELPER_MODELS")
    )
  );
  const { plane, rejected } = buildEffectiveControlPlane({
    file: controlPlane,
    declarations: [],
    layers: [envLayer, { source: "db", entries }],
  });
  return {
    plane,
    now,
    signoffs,
    rejected,
    unreadable: envLayer.unreadable !== undefined,
  };
}
