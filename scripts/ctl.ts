import { userInfo } from "node:os";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { connectDatabase } from "@db/connect";
import {
  isProductionEnvironment,
  readEnvironmentVariable,
} from "@shared/environment/env/control-plane";
import { envFileReport, readLayers } from "@shared/environment/layers";
import {
  namesFilledFromFiles,
  processEnvironment,
} from "@shared/environment/process";
import { runCtl } from "./ctl/commands";

const args = process.argv.slice(2);
const fileOnly = args.includes("--file-only");
const databaseUrl = fileOnly
  ? undefined
  : readEnvironmentVariable("DATABASE_URL");
const connection = databaseUrl ? connectDatabase(databaseUrl) : undefined;
const namedActor = readEnvironmentVariable("CTL_ACTOR");

try {
  process.exitCode = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: isProductionEnvironment(),
    actor: namedActor ?? userInfo().username,
    // With no CTL_ACTOR the login's own name, which a production container's is not: there a
    // command that records who ran it is refused until CTL_ACTOR names them (cold audit 347).
    actorFromLogin: namedActor === undefined,
    database: connection?.database,
    print: (line) => {
      process.stdout.write(`${line}\n`);
    },
    printError: (line) => {
      process.stderr.write(`${line}\n`);
    },
    now: Date.now,
    fetch,
    // The env files' shape and the shell's copies over them, by line and name only (GDB1, GDB2).
    envFiles: () =>
      envFileReport(
        readLayers(process.cwd()),
        processEnvironment(),
        namesFilledFromFiles()
      ),
  });
} finally {
  await connection?.close();
}
