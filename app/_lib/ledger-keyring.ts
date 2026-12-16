import { readAuditKeyring } from "@db/services/audit/keys";
import {
  isProductionEnvironment,
  readEnvironmentVariable,
} from "@shared/environment/env/control-plane";

/** The ledger's keys as this server holds them, for the rows the web app writes itself. */
export function ledgerKeyring() {
  return readAuditKeyring(readEnvironmentVariable, isProductionEnvironment())
    .keyring;
}
