/**
 * `pnpm apps:catalogue [--only a,b]`: an operator reads the apps catalogue's snapshot from the
 * connection service and writes it under `adapters/apps/composio/catalogue/` (the apps plan 3.2;
 * DCAT2): an index, one file per app, and the loaders. `--only` reads just those apps again and
 * keeps the rest as they are. It only reads toolkits and tools: it names no person, connects nothing
 * and runs nothing, and it stops after `appCatalogue.refreshCallCap` calls. The files change only by
 * a reviewed deploy. The key is read through the env module and never printed. The repository ships
 * the snapshot empty, so a deployment offers no app until its operator runs this with their own key.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { refreshAppCatalogue } from "@compose/apps-catalogue";
import { appCatalogue } from "@config/settings";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";

const { values } = parseArgs({ options: { only: { type: "string" } } });
const only = values.only
  ?.split(",")
  .map((app) => app.trim())
  .filter((app) => app !== "");

const apiKey = readEnvironmentVariable("COMPOSIO_API_KEY");
if (apiKey === undefined || apiKey.trim() === "") {
  console.error("COMPOSIO_API_KEY is not set.");
  process.exit(1);
}

let calls = 0;
const counted: typeof fetch = (input, init) => {
  if (calls >= appCatalogue.refreshCallCap) {
    return Promise.reject(
      new Error(
        `Stopped at ${String(appCatalogue.refreshCallCap)} calls to the service.`
      )
    );
  }
  calls += 1;
  return fetch(input, init);
};

const folder = fileURLToPath(
  new URL("../adapters/apps/composio/", import.meta.url)
);
const { catalogue, files } = await refreshAppCatalogue({
  apiKey,
  fetch: counted,
  readOn: new Date().toISOString().slice(0, 10),
  signal: AbortSignal.timeout(600_000),
  only,
});
mkdirSync(`${folder}catalogue`, { recursive: true });
const written = new Set(files.map((file) => file.path));
for (const name of readdirSync(`${folder}catalogue`)) {
  if (!written.has(`catalogue/${name}`)) rmSync(`${folder}catalogue/${name}`);
}
for (const file of files) writeFileSync(`${folder}${file.path}`, file.text);

for (const toolkit of catalogue.toolkits) {
  const why = Object.entries(
    Object.groupBy(toolkit.withheld, (entry) => entry.why)
  )
    .map(([reason, list]) => `${reason} ${String(list.length)}`)
    .join(", ");
  console.log(
    `${toolkit.app}: ${toolkit.connect.join("+")}; ${String(toolkit.actions.length)} offered; withheld ${why === "" ? "none" : why}.`
  );
}
console.log(
  `Wrote ${String(catalogue.toolkits.length)} apps in ${String(files.length)} files after ${String(calls)} calls${catalogue.absent.length > 0 ? `; not found: ${catalogue.absent.join(", ")}` : ""}.`
);
